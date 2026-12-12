<?php

namespace Tests\Feature;

use App\Models\AuditTrail;
use App\Models\Department;
use App\Models\DigitalSignature;
use App\Models\Document;
use App\Models\DocumentAttachment;
use App\Models\DocumentType;
use App\Models\Role;
use App\Models\User;
use App\Services\Document\DigitalCopyService;
use App\Services\Document\DocumentService;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Http\UploadedFile;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Facades\Storage;
use Tests\TestCase;

/**
 * "Sign & Approve" with supporting files: a person who signs on the route chooses which of the document's supporting
 * files also get their signature (the main document always does). Each choice is kept with the signature (with a
 * fingerprint of the file), the page shows it so the next signer starts from it, each signed supporting file gets
 * its own stamped copy (viewed and downloaded with the PIN like the other files). A new version of the main document
 * leaves them on the unchanged supporting files: only the main file is signed again.
 */
class SupportingFileSignaturesTest extends TestCase
{
    use RefreshDatabase;

    private const SIGNATURE_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

    private User $clerk;
    private User $engineer;
    private User $mayor;
    private User $outsider;
    private DocumentType $permit;

    protected function setUp(): void
    {
        parent::setUp();
        Storage::fake('local');
        $this->withoutVite();
        $this->withoutDefer();

        foreach ([
            'clerk'    => ['Receiving Clerk', 'Records Office'],
            'engineer' => ['Department Head', "City Engineer's Office"],
            'mayor'    => ['Mayor', 'Office of the City Mayor'],
            'outsider' => ['HR', 'Human Resource Office'],
        ] as $key => [$roleName, $office]) {
            $role = Role::firstOrCreate(['role_name' => $roleName], ['position' => $roleName]);
            $department = Department::create(['department_name' => $office, 'code' => strtoupper($key), 'is_active' => true]);
            $this->{$key} = User::forceCreate([
                'first_name' => ucfirst($key), 'last_name' => 'Staff', 'email' => "{$key}@example.test", 'password' => Hash::make('password'),
                'role_id' => $role->role_id, 'department_id' => $department->department_id, 'is_active' => true, 'signature' => self::SIGNATURE_PNG,
            ]);
        }
        $this->permit = DocumentType::create(['type_name' => 'Permit', 'arta_processing_days' => 5, 'is_active' => true]);
    }

    /**
     * The clerk files one document: the main file and supporting files, routed to [user, signs] pairs in order
     *
     * @param  array<int, array{0: User, 1: bool}>  $route
     */
    private function fileDocument(array $route, array $supporting = ['budget.pdf', 'site-photo.png', 'letter.pdf']): Document
    {
        $files = array_map(fn (string $name) => str_ends_with($name, '.png')
            ? UploadedFile::fake()->image($name, 40, 40)
            : UploadedFile::fake()->createWithContent($name, "%PDF-1.4 {$name}"), $supporting);

        return app(DocumentService::class)->createDocument([
            'title' => 'Building Permit Application', 'type_id' => $this->permit->type_id, 'classification' => 'normal',
            'department_id' => $route[0][0]->department_id, 'forward_to' => $route[0][0]->department_id, 'forward_to_user' => $route[0][0]->id,
            'signatories' => array_values(array_map(fn ($stop) => $stop[0]->id, array_filter($route, fn ($stop) => $stop[1]))),
            'route' => array_map(fn ($stop) => ['user_id' => $stop[0]->id, 'signs' => $stop[1]], $route),
            'attachments' => $files,
            'client' => [
                'client_type' => 'Citizen', 'first_name' => 'Ana', 'last_name' => 'Reyes', 'barangay' => 'Central',
                'city_municipality' => 'City of Mati', 'province' => 'Davao Oriental', 'contact_number' => '09175550123',
                'email' => 'ana.reyes@example.test', 'receipt_mode' => 'Walk-in', 'purpose' => 'Building permit',
            ],
        ], UploadedFile::fake()->createWithContent('permit.pdf', '%PDF-1.4 main permit'), $this->clerk);
    }

    /** file name => attachment */
    private function files(Document $doc): array
    {
        return DocumentAttachment::where('document_id', $doc->document_id)->get()->keyBy('file_name')->all();
    }

    private function signAndApprove(User $user, Document $doc, array $attachmentIds)
    {
        $this->actingAs($user)->post("/documents/{$doc->document_id}/accept")->assertSessionHasNoErrors();

        return $this->post("/documents/{$doc->document_id}/approve-next", ['stamp_attachments' => $attachmentIds]);
    }

    /** The supporting files as the document page receives them, keyed by file name */
    private function pageFiles(User $user, string $prefix, Document $doc): array
    {
        return collect($this->actingAs($user)->get("/{$prefix}/documents/{$doc->document_id}")->assertOk()->viewData('page')['props']['dbAttachments'])
            ->keyBy('file_name')->all();
    }

    private function uploadCopy(User $user, Document $doc, DocumentAttachment $file, int $signatures, int $version = 1)
    {
        return $this->actingAs($user)->postJson("/documents/{$doc->document_id}/attachments/{$file->attachment_id}/signed-copy", [
            'file' => UploadedFile::fake()->createWithContent('signed.pdf', "%PDF signed {$signatures}"), 'signatures' => $signatures, 'version' => $version,
        ]);
    }

    public function test_each_signer_chooses_the_supporting_files_and_the_next_signer_starts_from_those_choices(): void
    {
        $doc = $this->fileDocument([[$this->engineer, true], [$this->mayor, true]]);
        ['budget.pdf' => $budget, 'site-photo.png' => $photo, 'letter.pdf' => $letter] = $this->files($doc);

        // Nobody has chosen yet: every supporting file can be signed, none starts ticked
        $page = $this->pageFiles($this->engineer, 'department-head', $doc);
        $this->assertSame([true, true, true], [$page['budget.pdf']['stampable'], $page['site-photo.png']['stampable'], $page['letter.pdf']['stampable']]);
        $this->assertFalse($page['budget.pdf']['signed_before']);

        $this->signAndApprove($this->engineer, $doc, [$budget->attachment_id, $photo->attachment_id])->assertSessionHasNoErrors();
        $this->assertSame($this->mayor->id, $doc->refresh()->current_holder_id);

        // The main document is signed (as always) and the two chosen files with it, each with its fingerprint
        $engineerSignature = DigitalSignature::where('signed_by_user_id', $this->engineer->id)->sole();
        $this->assertEqualsCanonicalizing([$budget->attachment_id, $photo->attachment_id], $engineerSignature->attachments->pluck('attachment_id')->all());
        $this->assertSame(
            hash('sha256', Storage::disk('local')->get($budget->file_path)),
            $engineerSignature->attachments->firstWhere('attachment_id', $budget->attachment_id)->pivot->file_hash,
        );
        $this->assertStringContainsString(
            'stamped on the main document and 2 supporting files (budget.pdf, site-photo.png)',
            AuditTrail::where('document_id', $doc->document_id)->where('action', 'Digital Signature Stamped')->sole()->description,
        );

        // The Mayor's choice starts from the engineer's (signed_before) and may differ: only the budget
        $page = $this->pageFiles($this->mayor, 'mayor', $doc);
        $this->assertSame([true, true, false], [$page['budget.pdf']['signed_before'], $page['site-photo.png']['signed_before'], $page['letter.pdf']['signed_before']]);
        $this->assertSame([$engineerSignature->signature_id], $page['budget.pdf']['signature_ids']);

        $this->signAndApprove($this->mayor, $doc, [$budget->attachment_id])->assertSessionHasNoErrors();
        $mayorSignature = DigitalSignature::where('signed_by_user_id', $this->mayor->id)->sole();
        $page = $this->pageFiles($this->mayor, 'mayor', $doc);
        $this->assertSame([$engineerSignature->signature_id, $mayorSignature->signature_id], $page['budget.pdf']['signature_ids']);
        $this->assertSame([$engineerSignature->signature_id], $page['site-photo.png']['signature_ids']);
        $this->assertSame([], $page['letter.pdf']['signature_ids']);
        $this->assertStringContainsString('stamped on the main document and 1 supporting file (budget.pdf)', AuditTrail::where('action', 'Digital Signature Stamped')->latest('audit_id')->first()->description);
    }

    public function test_signing_only_the_main_document_still_works_and_reviewers_sign_nothing(): void
    {
        $doc = $this->fileDocument([[$this->engineer, false], [$this->mayor, true]]);
        ['budget.pdf' => $budget] = $this->files($doc);

        // The engineer only reviews: a choice sent anyway is ignored, nothing is signed
        $this->signAndApprove($this->engineer, $doc, [$budget->attachment_id])->assertSessionHasNoErrors();
        $this->assertSame(0, DigitalSignature::count());

        // The Mayor signs only the main document
        $this->signAndApprove($this->mayor, $doc, [])->assertSessionHasNoErrors();
        $this->assertSame(0, DigitalSignature::where('signed_by_user_id', $this->mayor->id)->sole()->attachments()->count());
        $this->assertStringContainsString('Mayor) stamped on the document', AuditTrail::where('action', 'Digital Signature Stamped')->sole()->description);
        $this->assertSame([], $this->pageFiles($this->mayor, 'mayor', $doc)['budget.pdf']['signature_ids']);
    }

    public function test_only_this_documents_own_stampable_files_can_be_chosen(): void
    {
        $doc = $this->fileDocument([[$this->engineer, true]]);
        $other = $this->fileDocument([[$this->mayor, true]]);
        $otherFile = DocumentAttachment::where('document_id', $other->document_id)->first();
        $notes = DocumentAttachment::create([
            'document_id' => $doc->document_id, 'user_id' => $this->engineer->id, 'file_name' => 'notes.txt',
            'file_path' => 'attachments/notes.txt', 'file_size' => 10, 'file_type' => 'text/plain',
        ]);

        foreach ([$otherFile->attachment_id, $notes->attachment_id, 999999] as $wrong) {
            $this->signAndApprove($this->engineer, $doc, [$wrong])->assertSessionHasErrors('stamp_attachments');
        }
        $this->signAndApprove($this->engineer, $doc, ['not-a-number'])->assertSessionHasErrors('stamp_attachments.0');

        // Nothing was signed and the document did not move
        $this->assertSame(0, DigitalSignature::count());
        $this->assertSame($this->engineer->id, $doc->refresh()->current_holder_id);
        $this->assertFalse($this->pageFiles($this->engineer, 'department-head', $doc)['notes.txt']['stampable']);
    }

    public function test_the_digital_copy_can_be_signed_is_then_locked_and_its_signed_copy_is_kept_at_the_end(): void
    {
        $doc = $this->fileDocument([[$this->engineer, true], [$this->mayor, true]], ['budget.pdf']);
        app(DigitalCopyService::class)->savePage($doc, 1, 'Lot 12 is approved for construction.', $this->engineer);
        $copy = DocumentAttachment::where('document_id', $doc->document_id)->where('kind', DocumentAttachment::KIND_DIGITAL_COPY)->sole();
        $page = fn (User $user, string $prefix) => $this->actingAs($user)->get("/{$prefix}/documents/{$doc->document_id}")->assertOk()->viewData('page')['props'];

        // A signer may choose it like a supporting file
        $props = $page($this->engineer, 'department-head');
        $this->assertTrue(collect($props['dbAttachments'])->firstWhere('attachment_id', $copy->attachment_id)['stampable']);
        $this->assertSame([false, true], [$props['dbDocument']['digital_copy']['signed'], $props['dbDocument']['can_save_digital_copy']]);

        $this->signAndApprove($this->engineer, $doc, [$copy->attachment_id])->assertSessionHasNoErrors();
        $this->assertSame([$copy->attachment_id], DigitalSignature::where('signed_by_user_id', $this->engineer->id)->sole()->attachments->pluck('attachment_id')->all());
        $this->assertStringContainsString(
            'stamped on the main document and 1 file (Digital copy (Word))',
            AuditTrail::where('document_id', $doc->document_id)->where('action', 'Digital Signature Stamped')->sole()->description,
        );

        // Signed: locked, so the signature stays on the text that was signed
        $locked = ['digital_copy' => 'The digital copy has been signed, so it can no longer be changed.'];
        $this->actingAs($this->engineer)->postJson("/documents/{$doc->document_id}/digital-copy", ['page' => 2, 'text' => 'More text'])
            ->assertStatus(422)->assertJsonValidationErrors($locked);
        $this->postJson("/documents/{$doc->document_id}/digital-copy", ['page' => 1, 'text' => 'Changed', 'mode' => 'replace'])->assertStatus(422);
        $this->postJson("/documents/{$doc->document_id}/digital-copy/pages/1/move", ['direction' => 'down'])->assertStatus(422)->assertJsonValidationErrors($locked);
        $this->deleteJson("/documents/{$doc->document_id}/digital-copy/pages/1")->assertStatus(422)->assertJsonValidationErrors($locked);
        $this->assertSame(1, \App\Models\DocumentDigitalCopyPage::where('document_id', $doc->document_id)->count());
        $this->assertSame($copy->file_path, $copy->refresh()->file_path);

        // The next signer sees it signed (locked) and pre-ticked
        $props = $page($this->mayor, 'mayor');
        $this->assertTrue($props['dbDocument']['digital_copy']['signed']);
        $this->assertTrue($props['dbDocument']['digital_copies'][0]['signed']);
        $this->assertTrue(collect($props['dbAttachments'])->firstWhere('attachment_id', $copy->attachment_id)['signed_before']);

        // Its stamped copy (Word, with a "Signatures" table)
        $this->actingAs($this->mayor)->postJson("/documents/{$doc->document_id}/attachments/{$copy->attachment_id}/signed-copy", [
            'file' => $this->wordFile('signed.docx', 'Lot 12 is approved for construction. Signatures'), 'signatures' => 1, 'version' => 1,
        ])->assertOk();
        $this->assertStringEndsWith('.docx', $copy->refresh()->signed_file_path);
        $this->assertSame(1, AuditTrail::where('description', 'like', 'Signed copy of the digital copy (Word) with 1 signature stamped%')->count());

        // Finished: the signed copy is kept in place of the unsigned Word file
        $doc->forceFill(['status' => 'completed'])->save();
        $unsigned = $copy->file_path;
        $this->assertSame(1, app(\App\Services\Document\VersionCleanupService::class)->signedCopiesReplaceOriginals($doc->refresh()));
        $copy->refresh();
        $this->assertSame($copy->signed_file_path, $copy->file_path);
        $this->assertSame("{$doc->reference_number} - Digital copy.docx", $copy->file_name);
        Storage::disk('local')->assertMissing($unsigned);
        $this->assertStringEndsWith(
            'in place of the unsigned originals: the digital copy (Word).',
            AuditTrail::where('action', 'Signed Copies Kept')->sole()->description,
        );
    }

    public function test_a_signed_supporting_file_gets_its_own_stamped_copy_opened_and_downloaded_like_the_others(): void
    {
        $doc = $this->fileDocument([[$this->engineer, true], [$this->mayor, true]]);
        ['budget.pdf' => $budget, 'letter.pdf' => $letter] = $this->files($doc);
        $this->signAndApprove($this->engineer, $doc, [$budget->attachment_id])->assertSessionHasNoErrors();

        // Unsigned file, too many signatures, or someone who cannot open the document: refused
        $this->uploadCopy($this->mayor, $doc, $letter, 1)->assertStatus(422)->assertJsonValidationErrors('file');
        $this->uploadCopy($this->mayor, $doc, $budget, 2)->assertStatus(422);
        $this->uploadCopy($this->outsider, $doc, $budget, 1)->assertStatus(422);

        $this->uploadCopy($this->mayor, $doc, $budget, 1)->assertOk()->assertJson(['signed_copy_signatures' => 1]);
        $firstCopy = $budget->refresh()->signed_file_path;
        $this->assertNotNull($firstCopy);
        $this->assertSame(1, AuditTrail::where('document_id', $doc->document_id)->where('description', 'like', '%supporting file budget.pdf with 1 signature stamped%')->count());

        // The Mayor signs it too: the copy with 2 signatures replaces the first; an older copy never comes back
        $this->signAndApprove($this->mayor, $doc, [$budget->attachment_id])->assertSessionHasNoErrors();
        $this->uploadCopy($this->mayor, $doc, $budget, 2)->assertOk();
        $this->uploadCopy($this->mayor, $doc, $budget, 1)->assertOk()->assertJson(['signed_copy_signatures' => 2]);
        Storage::disk('local')->assertMissing($firstCopy);
        $budget->refresh();

        // Opened in the viewer by the people handling it, never by others
        $name = basename($budget->signed_file_path);
        $this->actingAs($this->engineer)->get("/documents/{$doc->document_id}/files/attachment-signed/{$budget->attachment_id}/{$name}")->assertOk();
        $this->actingAs($this->outsider)->get("/documents/{$doc->document_id}/files/attachment-signed/{$budget->attachment_id}/{$name}")->assertForbidden();

        // Downloaded with the document PIN: the signed copy, or the untouched original
        $this->engineer->forceFill(['document_pin' => Hash::make('135790')])->save();
        $export = fn (array $extra) => $this->actingAs($this->engineer)->post("/documents/{$doc->document_id}/export", ['pin' => '135790', 'attachment_id' => $budget->attachment_id] + $extra);
        $this->assertStringContainsString('Signed_budget.pdf', $export(['variant' => 'signed'])->assertOk()->headers->get('content-disposition'));
        $this->assertStringContainsString('budget.pdf', $export([])->assertOk()->headers->get('content-disposition'));
        $this->assertSame(1, AuditTrail::where('description', 'like', 'Signed copy of the attached file budget.pdf%')->count());
    }

    public function test_a_new_main_version_keeps_the_signatures_of_the_unchanged_supporting_files(): void
    {
        $doc = $this->fileDocument([[$this->engineer, true], [$this->mayor, true]]);
        ['budget.pdf' => $budget] = $this->files($doc);
        $this->signAndApprove($this->engineer, $doc, [$budget->attachment_id])->assertSessionHasNoErrors();
        $this->uploadCopy($this->mayor, $doc, $budget, 1)->assertOk();
        $signedCopy = $budget->refresh()->signed_file_path;
        $engineerV1 = DigitalSignature::where('signed_by_user_id', $this->engineer->id)->sole();

        // The Mayor annotates only the main document: only it goes back, and the clerk corrects it as Version 2
        $this->actingAs($this->mayor)->post("/documents/{$doc->document_id}/accept")->assertSessionHasNoErrors();
        $this->annotate($doc);
        $this->post("/documents/{$doc->document_id}/return", ['reason' => 'Wrong lot number', 'return_type' => 'content'])->assertSessionHasNoErrors();
        $this->assertSame(['main'], $doc->refresh()->return_files);
        $this->actingAs($this->clerk)->post("/documents/{$doc->document_id}/resubmit", [
            'mode' => 'correct', 'main_file' => UploadedFile::fake()->createWithContent('permit-v2.pdf', '%PDF-1.4 corrected'), 'note' => 'Corrected the lot number',
        ])->assertSessionHasNoErrors();

        // The budget did not change: it keeps the engineer's signature and its stamped copy
        $budget->refresh();
        $this->assertSame([$signedCopy, 1], [$budget->signed_file_path, $budget->signed_copy_signatures]);
        Storage::disk('local')->assertExists($signedCopy);
        $this->assertStringContainsString('1 signed supporting file(s) did not change and keep their signatures', AuditTrail::where('action', 'Revision Created')->sole()->description);
        $page = $this->pageFiles($this->engineer, 'department-head', $doc);
        $this->assertSame([$engineerV1->signature_id], $page['budget.pdf']['signature_ids']);
        $this->assertSame([$this->engineer->id], $page['budget.pdf']['signed_by']);
        // ...shown with the signature it was stamped with, which no signatory holds now
        $kept = $page['budget.pdf']['earlier_signers'];
        $this->assertSame([[$engineerV1->signature_id, 'Engineer Staff', self::SIGNATURE_PNG]], array_map(
            fn (array $s) => [$s['signature_id'], $s['user']['name'], $s['signature']['signature_image']],
            $kept,
        ));
        // Its copy is still complete: nothing to stamp again
        $this->uploadCopy($this->engineer, $doc, $budget, 1, 2)->assertOk()->assertJson(['signed_copy_signatures' => 1]);
        $this->assertSame($signedCopy, $budget->refresh()->signed_file_path);

        // The engineer re-checks and signs Version 2; ticking the budget again does not sign it twice
        $this->signAndApprove($this->engineer, $doc, [$budget->attachment_id])->assertSessionHasNoErrors();
        $this->assertSame(2, DigitalSignature::where('signed_by_user_id', $this->engineer->id)->count());
        $this->assertSame([$engineerV1->signature_id], $this->pageFiles($this->mayor, 'mayor', $doc)['budget.pdf']['signature_ids']);
        $this->assertStringContainsString(
            'stamped on the document (Version 2)',
            AuditTrail::where('action', 'Digital Signature Stamped')->orderByDesc('audit_id')->first()->description,
        );

        // The Mayor signs last: the earlier version goes, but the signature the budget carries stays
        $this->signAndApprove($this->mayor, $doc, [$budget->attachment_id])->assertSessionHasNoErrors();
        $this->assertSame(1, \App\Models\DocumentRevision::where('document_id', $doc->document_id)->count());
        $this->assertTrue(DigitalSignature::whereKey($engineerV1->signature_id)->exists());
        $mayorSignature = DigitalSignature::where('signed_by_user_id', $this->mayor->id)->sole();
        $this->assertSame([$engineerV1->signature_id, $mayorSignature->signature_id], $this->pageFiles($this->mayor, 'mayor', $doc)['budget.pdf']['signature_ids']);
    }

    public function test_a_signer_re_checking_a_correction_signs_the_supporting_file_attached_with_it(): void
    {
        $doc = $this->fileDocument([[$this->engineer, true], [$this->mayor, true]]);
        ['budget.pdf' => $budget] = $this->files($doc);
        $this->signAndApprove($this->engineer, $doc, [$budget->attachment_id])->assertSessionHasNoErrors();
        $engineerSignature = DigitalSignature::where('signed_by_user_id', $this->engineer->id)->sole();

        // The Mayor returns it for a missing file; the clerk attaches it without changing the main document
        $this->actingAs($this->mayor)->post("/documents/{$doc->document_id}/accept")->assertSessionHasNoErrors();
        $this->post("/documents/{$doc->document_id}/return", ['reason' => 'Attach the site plan', 'return_type' => 'supporting'])->assertSessionHasNoErrors();
        $this->actingAs($this->clerk)->post("/documents/{$doc->document_id}/resubmit", [
            'files' => [UploadedFile::fake()->createWithContent('site-plan.pdf', '%PDF-1.4 site plan')],
        ])->assertSessionHasNoErrors();
        $plan = $this->files($doc)['site-plan.pdf'];

        // The engineer's signature is still on Version 1; re-checking, they tick the new file (and the budget again)
        $this->signAndApprove($this->engineer, $doc, [$plan->attachment_id, $budget->attachment_id])->assertSessionHasNoErrors();
        $this->assertSame(1, DigitalSignature::where('signed_by_user_id', $this->engineer->id)->count());
        $this->assertSame([$engineerSignature->signature_id], $this->pageFiles($this->mayor, 'mayor', $doc)['site-plan.pdf']['signature_ids']);
        $this->assertSame([$engineerSignature->signature_id], $this->pageFiles($this->mayor, 'mayor', $doc)['budget.pdf']['signature_ids']);
        $this->assertStringContainsString(
            'already on the main document, stamped on 1 more supporting file (site-plan.pdf)',
            AuditTrail::where('action', 'Digital Signature Stamped')->orderByDesc('audit_id')->first()->description
        );
        // Its stamped copy can now be stored with that signature
        $this->uploadCopy($this->engineer, $doc, $plan, 1)->assertOk();

        // The Mayor signs it too: the new file carries both signatures
        $this->signAndApprove($this->mayor, $doc, [$plan->attachment_id])->assertSessionHasNoErrors();
        $this->assertCount(2, $this->pageFiles($this->mayor, 'mayor', $doc)['site-plan.pdf']['signature_ids']);
    }
}
