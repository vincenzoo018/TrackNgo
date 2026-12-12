<?php

namespace Tests\Feature;

use App\Models\AuditTrail;
use App\Models\Department;
use App\Models\DigitalSignature;
use App\Models\Document;
use App\Models\DocumentAttachment;
use App\Models\DocumentRevision;
use App\Models\DocumentType;
use App\Models\Role;
use App\Models\User;
use App\Services\Document\DocumentService;
use App\Services\Document\DocumentWorkflowService;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Http\UploadedFile;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Facades\Storage;
use Tests\TestCase;

/**
 * Returned for content correction, only the files the returner annotated go back to the uploader to be changed
 * (edited in the system, or a corrected file uploaded in their place); the other files stay as approved, with their
 * signatures. Returned for a missing supporting document, no existing file changes: the new file is attached.
 */
class AnnotatedCorrectionTest extends TestCase
{
    use RefreshDatabase;

    private const SIGNATURE_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

    private User $clerk;
    private User $engineer;
    private User $mayor;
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

    /** The clerk files the permit (main) with a budget and a letter, routed to the engineer then the Mayor; both sign */
    private function fileDocument(): Document
    {
        return app(DocumentService::class)->createDocument([
            'title' => 'Building Permit Application', 'type_id' => $this->permit->type_id, 'classification' => 'normal',
            'department_id' => $this->engineer->department_id, 'forward_to' => $this->engineer->department_id, 'forward_to_user' => $this->engineer->id,
            'signatories' => [$this->engineer->id, $this->mayor->id],
            'route' => [['user_id' => $this->engineer->id, 'signs' => true], ['user_id' => $this->mayor->id, 'signs' => true]],
            'attachments' => [
                UploadedFile::fake()->createWithContent('budget.pdf', '%PDF-1.4 budget v1'),
                UploadedFile::fake()->createWithContent('letter.pdf', '%PDF-1.4 letter v1'),
            ],
            'client' => [
                'client_type' => 'Citizen', 'first_name' => 'Ana', 'last_name' => 'Reyes', 'barangay' => 'Central',
                'city_municipality' => 'City of Mati', 'province' => 'Davao Oriental', 'contact_number' => '09175550123',
                'email' => 'ana.reyes@example.test', 'receipt_mode' => 'Walk-in', 'purpose' => 'Building permit',
            ],
        ], UploadedFile::fake()->createWithContent('permit.pdf', '%PDF-1.4 main permit v1'), $this->clerk);
    }

    /** @return array<string, DocumentAttachment> current supporting files by name */
    private function files(Document $doc): array
    {
        return DocumentAttachment::where('document_id', $doc->document_id)->whereNull('superseded_at')->get()->keyBy('file_name')->all();
    }

    /** The engineer signs the main file and both supporting files, then the Mayor receives it */
    private function signedByTheEngineer(Document $doc): void
    {
        ['budget.pdf' => $budget, 'letter.pdf' => $letter] = $this->files($doc);
        $this->actingAs($this->engineer)->post("/documents/{$doc->document_id}/accept")->assertSessionHasNoErrors();
        $this->post("/documents/{$doc->document_id}/approve-next", ['stamp_attachments' => [$budget->attachment_id, $letter->attachment_id]])->assertSessionHasNoErrors();
        $this->actingAs($this->mayor)->post("/documents/{$doc->document_id}/accept")->assertSessionHasNoErrors();
    }

    private function pageDocument(User $user, string $prefix, Document $doc): array
    {
        return $this->actingAs($user)->get("/{$prefix}/documents/{$doc->document_id}")->assertOk()->viewData('page')['props']['dbDocument'];
    }

    private function resubmit(array $data)
    {
        return $this->actingAs($this->clerk)->post('/documents/' . Document::latest('document_id')->value('document_id') . '/resubmit', $data);
    }

    public function test_only_the_annotated_supporting_file_goes_back_and_can_be_changed(): void
    {
        $doc = $this->fileDocument();
        $this->signedByTheEngineer($doc);
        ['budget.pdf' => $budget, 'letter.pdf' => $letter] = $this->files($doc);

        // The Mayor annotates only the budget: only the budget goes back to be corrected
        $this->annotate($doc, $this->mayor, 'Total: 1,200,000', $budget->attachment_id);
        $this->actingAs($this->mayor)->post("/documents/{$doc->document_id}/return", ['reason' => 'The total is wrong', 'return_type' => 'content'])->assertSessionHasNoErrors();
        $doc->refresh();
        $this->assertSame(['Returned', [$budget->attachment_id]], [$doc->status, $doc->return_files]);
        $this->assertStringContainsString('Files to correct: budget.pdf.', AuditTrail::where('document_id', $doc->document_id)->where('action', 'Return')->sole()->description);

        // The uploader sees the budget as the only file to correct (and the only one to edit in the system)
        $page = $this->pageDocument($this->clerk, 'receiving', $doc);
        $this->assertSame([[(string) $budget->attachment_id, 'budget.pdf', true]], array_map(
            fn (array $f) => [$f['target'], $f['name'], $f['can_change']],
            $page['correction_files'],
        ));
        $this->assertSame([(string) $budget->attachment_id], array_column($page['edit_info']['files'], 'target'));
        $this->assertFalse($page['abilities']['create_revision']);
        // Everyone else sees which file went back, but cannot change it
        $this->assertSame([['budget.pdf', false]], array_map(fn (array $f) => [$f['name'], $f['can_change']], $this->pageDocument($this->mayor, 'mayor', $doc)['correction_files']));

        // The main document and the letter stay as they are: no edit, no new version, no replacement, no extra file
        $draft = fn (string $target) => $this->actingAs($this->clerk)->postJson("/documents/{$doc->document_id}/drafts", [
            'target' => $target, 'file' => UploadedFile::fake()->createWithContent('edited.pdf', '%PDF-1.4 edited'),
            'operations' => '[]', 'changes' => json_encode(['kind' => 'pdf', 'regions' => []]),
        ]);
        $draft('main')->assertForbidden()->assertJson(['message' => 'The main document was not annotated, so it stays as it is. Only the annotated files can be edited.']);
        $draft((string) $letter->attachment_id)->assertForbidden();
        $this->actingAs($this->clerk)->postJson("/documents/{$doc->document_id}/revisions", [
            'file' => UploadedFile::fake()->createWithContent('permit-v2.pdf', '%PDF-1.4 v2'), 'reason' => 'Corrected',
        ])->assertForbidden();
        $this->resubmit(['mode' => 'version', 'main_file' => UploadedFile::fake()->createWithContent('permit-v2.pdf', '%PDF-1.4 v2'), 'note' => 'Corrected'])->assertForbidden();
        $this->resubmit(['files' => [UploadedFile::fake()->createWithContent('extra.pdf', '%PDF-1.4 extra')]])->assertSessionHasErrors('files');
        $this->resubmit(['mode' => 'correct', 'note' => 'Corrected the letter', 'replacements' => [
            $letter->attachment_id => UploadedFile::fake()->createWithContent('letter-v2.pdf', '%PDF-1.4 letter v2'),
        ]])->assertSessionHasErrors(['replacements' => 'letter.pdf was not annotated, so it stays as it is. Correct only the annotated files.']);
        $this->resubmit(['mode' => 'correct', 'note' => 'Nothing yet'])->assertSessionHasErrors('files');
        $this->assertSame('Returned', $doc->refresh()->status);

        // The corrected budget replaces the earlier one (kept as its earlier version) and goes back for re-check
        $this->resubmit(['mode' => 'correct', 'note' => 'Corrected the total', 'replacements' => [
            $budget->attachment_id => UploadedFile::fake()->createWithContent('budget-corrected.pdf', '%PDF-1.4 budget v2'),
        ], 'replacements_ocr_text' => [$budget->attachment_id => 'Total: 1,100,000']])->assertSessionHasNoErrors();
        $doc->refresh();
        $this->assertSame(['Sent', $this->engineer->id, null, null], [$doc->status, $doc->current_holder_id, $doc->return_type, $doc->return_files]);
        $corrected = DocumentAttachment::where('previous_attachment_id', $budget->attachment_id)->sole();
        $this->assertSame(['budget-corrected.pdf', 2, 'Total: 1,100,000'], [$corrected->file_name, (int) $corrected->version_number, $corrected->ocr_text]);
        $this->assertNotNull($budget->refresh()->superseded_at);
        $this->assertSame('%PDF-1.4 budget v2', Storage::disk('local')->get($corrected->file_path));
        $this->assertStringContainsString('budget-corrected.pdf (corrected in place of budget.pdf, version 2)', AuditTrail::where('action', 'Resubmitted')->sole()->description);

        // The main document and the letter did not change: they keep the engineer's signature
        $this->assertSame(1, $doc->currentVersionNumber());
        $this->assertSame(1, $doc->signatories()->whereNotNull('signed_at')->count());
        $engineerSignature = DigitalSignature::where('signed_by_user_id', $this->engineer->id)->sole();
        $files = collect($this->actingAs($this->engineer)->get("/department-head/documents/{$doc->document_id}")->viewData('page')['props']['dbAttachments'])
            ->whereNull('superseded_at')->keyBy('file_name');
        $this->assertSame([$engineerSignature->signature_id], $files['letter.pdf']['signature_ids']);
        $this->assertSame([], $files['budget-corrected.pdf']['signature_ids']);
        $this->assertTrue($files['budget-corrected.pdf']['signed_before']);
    }

    public function test_the_main_document_goes_back_when_it_is_annotated_and_a_draft_and_an_upload_of_the_same_file_are_refused(): void
    {
        $doc = $this->fileDocument();
        $this->signedByTheEngineer($doc);
        ['budget.pdf' => $budget] = $this->files($doc);

        $this->annotate($doc, $this->mayor);
        $this->annotate($doc, $this->mayor, 'Total', $budget->attachment_id);
        // Someone else's note does not send a file back
        $this->annotate($doc, $this->engineer, 'Letter date', $this->files($doc)['letter.pdf']->attachment_id);
        $this->actingAs($this->mayor)->post("/documents/{$doc->document_id}/return", ['reason' => 'Fix the lot and the total', 'return_type' => 'content'])->assertSessionHasNoErrors();
        $this->assertSame(['main', $budget->attachment_id], $doc->refresh()->return_files);

        // Edited in the system and uploaded too: keep one
        $this->actingAs($this->clerk)->postJson("/documents/{$doc->document_id}/drafts", [
            'target' => (string) $budget->attachment_id, 'file' => UploadedFile::fake()->createWithContent('budget.pdf', '%PDF-1.4 edited'),
            'operations' => '[]', 'changes' => json_encode(['kind' => 'pdf', 'regions' => []]),
        ])->assertOk();
        $this->resubmit(['mode' => 'correct', 'note' => 'Corrected the total', 'replacements' => [
            $budget->attachment_id => UploadedFile::fake()->createWithContent('budget-v2.pdf', '%PDF-1.4 budget v2'),
        ]])->assertSessionHasErrors('replacements');

        // The corrected main file becomes Version 2 and the edited budget goes with it
        $this->resubmit(['mode' => 'correct', 'note' => 'Corrected the lot and the total',
            'main_file' => UploadedFile::fake()->createWithContent('permit-v2.pdf', '%PDF-1.4 main permit v2'), 'ocr_text' => 'Lot 12-B',
        ])->assertSessionHasNoErrors();
        $doc->refresh();
        $this->assertSame([2, 'Sent'], [$doc->currentVersionNumber(), $doc->status]);
        $this->assertNotNull($budget->refresh()->superseded_at);
        // The letter was not touched: still the original file, still signed
        $letter = $this->files($doc)['letter.pdf'];
        $this->assertNull($letter->previous_attachment_id);
        $this->assertSame(1, DigitalSignature::where('signed_by_user_id', $this->engineer->id)->sole()->attachments()->where('document_attachments.attachment_id', $letter->attachment_id)->count());
    }

    public function test_a_missing_supporting_document_return_takes_new_files_and_a_new_main_document_but_changes_no_supporting_file(): void
    {
        $doc = $this->fileDocument();
        $this->signedByTheEngineer($doc);
        ['budget.pdf' => $budget] = $this->files($doc);
        $this->actingAs($this->mayor)->post("/documents/{$doc->document_id}/return", ['reason' => 'Attach the site plan and the signed form', 'return_type' => 'supporting'])->assertSessionHasNoErrors();

        // The uploader may replace the main document (upload or edit it); the supporting files stay as they are
        $page = $this->pageDocument($this->clerk, 'receiving', $doc);
        $this->assertSame([null, true], [$page['correction_files'], $page['abilities']['create_revision']]);
        $this->assertSame(['main'], collect($page['edit_info']['files'])->pluck('target')->all());
        $this->resubmit(['mode' => 'correct', 'note' => 'Corrected the budget', 'replacements' => [
            $budget->attachment_id => UploadedFile::fake()->createWithContent('budget-v2.pdf', '%PDF-1.4 budget v2'),
        ]])->assertSessionHasErrors(['replacements' => 'budget.pdf stays as it is. Attach the missing file, or upload a new main document.']);
        $this->assertFalse(app(\App\Services\Document\DocumentEditService::class)->mayChangeAttachment($doc->refresh(), $budget, $this->clerk));

        // Nothing sent, or a new main document without its reason: refused
        $this->resubmit(['mode' => 'missing'])->assertSessionHasErrors(['files' => 'Attach the missing supporting document, or upload a new main document.']);
        $this->resubmit(['mode' => 'missing', 'main_file' => UploadedFile::fake()->createWithContent('permit-v2.pdf', '%PDF-1.4 permit v2')])
            ->assertSessionHasErrors(['note' => 'Give the reason for the new main document.']);
        $this->assertSame('Returned', $doc->refresh()->status);

        // Both at once: the missing file is attached and the main document becomes Version 2
        $this->resubmit([
            'mode' => 'missing', 'note' => 'Uploaded the signed application form',
            'files' => [UploadedFile::fake()->createWithContent('site-plan.pdf', '%PDF-1.4 site plan')],
            'main_file' => UploadedFile::fake()->createWithContent('permit-v2.pdf', '%PDF-1.4 permit v2'),
        ])->assertSessionHasNoErrors();
        $doc->refresh();
        $this->assertSame(['Sent', 2, null], [$doc->status, $doc->currentVersionNumber(), $doc->return_type]);
        $this->assertArrayHasKey('site-plan.pdf', $this->files($doc));
        $this->assertNull($budget->refresh()->superseded_at);
    }

    public function test_a_missing_supporting_document_return_can_be_answered_with_only_the_files_or_only_a_new_main_document(): void
    {
        $doc = $this->fileDocument();
        $this->signedByTheEngineer($doc);
        $this->actingAs($this->mayor)->post("/documents/{$doc->document_id}/return", ['reason' => 'Attach the site plan', 'return_type' => 'supporting'])->assertSessionHasNoErrors();
        $this->resubmit(['mode' => 'missing', 'files' => [UploadedFile::fake()->createWithContent('site-plan.pdf', '%PDF-1.4 site plan')]])->assertSessionHasNoErrors();
        $this->assertSame([1, 'Sent'], [$doc->refresh()->currentVersionNumber(), $doc->status]);

        // Returned again: this time only a new main document
        $this->actingAs($this->engineer)->post("/documents/{$doc->document_id}/accept")->assertSessionHasNoErrors();
        $this->post("/documents/{$doc->document_id}/return", ['reason' => 'The form is unsigned', 'return_type' => 'supporting'])->assertSessionHasNoErrors();
        $this->resubmit([
            'mode' => 'missing', 'note' => 'Signed application form',
            'main_file' => UploadedFile::fake()->createWithContent('permit-v2.pdf', '%PDF-1.4 permit v2'),
        ])->assertSessionHasNoErrors();
        $this->assertSame([2, 'Sent'], [$doc->refresh()->currentVersionNumber(), $doc->status]);
    }

    public function test_only_notes_on_the_files_as_they_are_now_count_and_one_on_the_digital_copy_counts_for_the_main_document(): void
    {
        $doc = $this->fileDocument();
        ['budget.pdf' => $budget, 'letter.pdf' => $letter] = $this->files($doc);
        $budgetV2 = DocumentAttachment::create([
            'document_id' => $doc->document_id, 'user_id' => $this->clerk->id, 'file_name' => 'budget.pdf', 'file_path' => 'attachments/budget-v2.pdf',
            'file_size' => 10, 'file_type' => 'application/pdf', 'previous_attachment_id' => $budget->attachment_id, 'version_number' => 2,
        ]);
        $budget->update(['superseded_at' => now()]);
        $digitalCopy = DocumentAttachment::create([
            'document_id' => $doc->document_id, 'user_id' => $this->clerk->id, 'file_name' => 'Digital copy.docx', 'file_path' => 'digital-copies/x.docx',
            'file_size' => 10, 'file_type' => 'docx', 'kind' => DocumentAttachment::KIND_DIGITAL_COPY,
        ]);

        // A note left on a file that has since been corrected is history: it sends nothing back
        $this->annotate($doc, $this->mayor, 'Total', $budget->attachment_id);
        $this->assertSame([], DocumentWorkflowService::annotatedFiles($doc, $this->mayor));

        // So is a note on an earlier version of the main document
        $this->annotate($doc, $this->mayor, 'Lot 12')->update(['version_number' => 1]);
        DocumentRevision::create([
            'document_id' => $doc->document_id, 'version_number' => 2, 'file_path' => 'documents/v2.pdf', 'file_name' => 'letter-v2.pdf', 'revision_reason' => 'Corrected',
            'created_by' => $this->clerk->id, 'created_by_name' => $this->clerk->name,
        ]);
        $this->assertSame([], DocumentWorkflowService::annotatedFiles($doc, $this->mayor));

        $this->annotate($doc, $this->mayor, 'Lot 12', $digitalCopy->attachment_id);
        $this->annotate($doc, $this->mayor, 'Dear Sir', $letter->attachment_id)->update(['fixed_at' => now()]);
        $this->assertSame(['main'], DocumentWorkflowService::annotatedFiles($doc, $this->mayor));
        $this->annotate($doc, $this->mayor, 'Total', $budgetV2->attachment_id);
        $this->assertSame(['main', $budgetV2->attachment_id], DocumentWorkflowService::annotatedFiles($doc, $this->mayor));
        $this->assertSame([], DocumentWorkflowService::annotatedFiles($doc, $this->engineer));
    }
}
