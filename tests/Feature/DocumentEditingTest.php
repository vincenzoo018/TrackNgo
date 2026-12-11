<?php

namespace Tests\Feature;

use App\Models\AuditTrail;
use App\Models\Department;
use App\Models\DigitalSignature;
use App\Models\Document;
use App\Models\DocumentAttachment;
use App\Models\DocumentComment;
use App\Models\DocumentFileDraft;
use App\Models\DocumentRevision;
use App\Models\DocumentType;
use App\Models\Role;
use App\Models\User;
use App\Services\Document\DocumentService;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Http\UploadedFile;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Facades\Storage;
use Tests\TestCase;

/**
 * Editing a returned document in the system: only the person who uploaded a file edits it, only while the document is
 * returned to them; edits are private drafts until they resubmit, which makes them the new versions (the main document
 * a new version, a supporting file a new version that replaces the old one in the list), with where it changed kept
 * for the highlights. Anchored comments remember their file and page; the uploader marks them Fixed and the author
 * can reopen them.
 */
class DocumentEditingTest extends TestCase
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

    /** The clerk files an external document (main PDF + a supporting PDF) routed to the engineer, then the Mayor; both sign */
    private function fileDocument(): Document
    {
        return app(DocumentService::class)->createDocument([
            'title' => 'Building Permit Application', 'type_id' => $this->permit->type_id, 'classification' => 'normal',
            'department_id' => $this->engineer->department_id, 'forward_to' => $this->engineer->department_id, 'forward_to_user' => $this->engineer->id,
            'signatories' => [$this->engineer->id, $this->mayor->id],
            'route' => [['user_id' => $this->engineer->id, 'signs' => true], ['user_id' => $this->mayor->id, 'signs' => true]],
            'attachments' => [UploadedFile::fake()->createWithContent('budget.pdf', '%PDF-1.4 budget v1')],
            'client' => [
                'client_type' => 'Citizen', 'first_name' => 'Ana', 'last_name' => 'Reyes', 'barangay' => 'Central',
                'city_municipality' => 'City of Mati', 'province' => 'Davao Oriental', 'contact_number' => '09175550123',
                'email' => 'ana.reyes@example.test', 'receipt_mode' => 'Walk-in', 'purpose' => 'Building permit',
            ],
        ], UploadedFile::fake()->createWithContent('permit.pdf', '%PDF-1.4 main permit v1'), $this->clerk);
    }

    /**
     * The engineer signs and approves, the Mayor annotates the main file and the budget and returns it: it is back
     * with the clerk, who uploaded it (only annotated files can be edited)
     */
    private function returnToUploader(Document $doc): void
    {
        $this->actingAs($this->engineer)->post("/documents/{$doc->document_id}/accept")->assertSessionHasNoErrors();
        $this->post("/documents/{$doc->document_id}/approve-next")->assertSessionHasNoErrors();
        $this->actingAs($this->mayor)->post("/documents/{$doc->document_id}/accept")->assertSessionHasNoErrors();
        $this->annotate($doc);
        $this->annotate($doc, null, 'Total', $this->budget($doc)->attachment_id);
        $this->post("/documents/{$doc->document_id}/return", ['reason' => 'The lot number is wrong', 'return_type' => 'content'])->assertSessionHasNoErrors();
        $this->assertSame(['Returned', $this->clerk->id], [$doc->refresh()->status, $doc->current_holder_id]);
    }

    private function budget(Document $doc): DocumentAttachment
    {
        return DocumentAttachment::where('document_id', $doc->document_id)->whereNull('superseded_at')->where('file_name', 'budget.pdf')->firstOrFail();
    }

    private function saveDraft(User $user, Document $doc, string $target, string $content = '%PDF-1.4 edited', string $name = 'edited.pdf', array $changes = ['kind' => 'pdf', 'regions' => [['page' => 1, 'x' => 0.1, 'y' => 0.2, 'w' => 0.3, 'h' => 0.05]]])
    {
        return $this->actingAs($user)->postJson("/documents/{$doc->document_id}/drafts", [
            'target'     => $target,
            'file'       => UploadedFile::fake()->createWithContent($name, $content),
            'operations' => json_encode([['type' => 'replace', 'page' => 1, 'text' => 'Lot 12-B']]),
            'changes'    => json_encode($changes),
        ]);
    }

    private function pageProps(User $user, string $prefix, Document $doc): array
    {
        return $this->actingAs($user)->get("/{$prefix}/documents/{$doc->document_id}")->assertOk()->viewData('page')['props'];
    }

    public function test_only_the_uploader_edits_their_own_files_and_only_while_the_document_is_returned_to_them(): void
    {
        $doc = $this->fileDocument();
        $budget = $this->budget($doc);

        // Not returned yet: nothing to edit, even for the uploader
        $this->assertSame([], $this->pageProps($this->clerk, 'receiving', $doc)['dbDocument']['edit_info']['files']);
        $this->saveDraft($this->clerk, $doc, 'main')->assertForbidden();

        $this->returnToUploader($doc);
        // A supporting file someone else added cannot be edited by the uploader of the document
        $theirs = DocumentAttachment::create([
            'document_id' => $doc->document_id, 'user_id' => $this->engineer->id, 'file_name' => 'engineer-notes.pdf',
            'file_path' => 'attachments/notes.pdf', 'file_size' => 10, 'file_type' => 'application/pdf',
        ]);

        $files = collect($this->pageProps($this->clerk, 'receiving', $doc)['dbDocument']['edit_info']['files']);
        $this->assertSame(['main', (string) $budget->attachment_id], $files->pluck('target')->all());
        $this->assertSame(['permit.pdf', 'budget.pdf'], $files->pluck('name')->all());

        $this->saveDraft($this->clerk, $doc, (string) $theirs->attachment_id)->assertForbidden();
        // Nobody else edits: not the returner, not the signer, not an outsider
        $this->saveDraft($this->mayor, $doc, 'main')->assertForbidden();
        $this->saveDraft($this->engineer, $doc, 'main')->assertForbidden();
        $this->saveDraft($this->outsider, $doc, (string) $budget->attachment_id)->assertForbidden();
        $this->assertSame([], $this->pageProps($this->mayor, 'mayor', $doc)['dbDocument']['edit_info']['files']);
        $this->assertSame(0, DocumentFileDraft::count());
    }

    public function test_a_draft_is_private_can_be_saved_again_or_discarded_and_keeps_the_file_type(): void
    {
        $doc = $this->fileDocument();
        $this->returnToUploader($doc);

        $first = $this->saveDraft($this->clerk, $doc, 'main')->assertOk()->json('draft_id');
        $firstPath = DocumentFileDraft::findOrFail($first)->file_path;
        $this->assertStringEndsWith('.pdf', $firstPath);

        // Only its author opens it
        $url = "/documents/{$doc->document_id}/files/draft/{$first}/" . basename($firstPath);
        $this->actingAs($this->clerk)->get($url)->assertOk();
        $this->actingAs($this->mayor)->get($url)->assertForbidden();

        // Saved again: the same draft, the earlier file is removed
        $this->assertSame($first, $this->saveDraft($this->clerk, $doc, 'main', '%PDF-1.4 edited again')->assertOk()->json('draft_id'));
        Storage::disk('local')->assertMissing($firstPath);
        $this->assertSame(1, DocumentFileDraft::count());
        $draft = $this->pageProps($this->clerk, 'receiving', $doc)['dbDocument']['edit_info']['drafts'][0];
        $this->assertSame(['main', 'Lot 12-B'], [$draft['target'], $draft['operations'][0]['text']]);
        $this->assertSame([], $this->pageProps($this->mayor, 'mayor', $doc)['dbDocument']['edit_info']['drafts']);

        // A PDF stays a PDF (by name and by content)
        $this->saveDraft($this->clerk, $doc, 'main', "PK\x03\x04 word", 'edited.docx')->assertStatus(422)->assertJsonValidationErrors('file');
        $this->saveDraft($this->clerk, $doc, 'main', 'not a pdf', 'edited.pdf')->assertStatus(422);

        // Discarded: gone, the document is untouched
        $path = DocumentFileDraft::sole()->file_path;
        $this->actingAs($this->mayor)->deleteJson("/documents/{$doc->document_id}/drafts/main")->assertNotFound();
        $this->actingAs($this->clerk)->deleteJson("/documents/{$doc->document_id}/drafts/main")->assertOk();
        $this->assertSame(0, DocumentFileDraft::count());
        Storage::disk('local')->assertMissing($path);
        $this->assertSame(1, $doc->refresh()->currentVersionNumber());
    }

    public function test_resubmitting_makes_the_drafts_the_new_versions_and_keeps_where_they_changed(): void
    {
        $doc = $this->fileDocument();
        $this->returnToUploader($doc);
        $budget = $this->budget($doc);
        $this->assertSame(1, DigitalSignature::count()); // the engineer signed Version 1

        $this->saveDraft($this->clerk, $doc, 'main', '%PDF-1.4 main permit v2')->assertOk();
        $docxChanges = ['kind' => 'docx', 'paragraphs' => [['index' => 3, 'before' => 'Lot 12-A', 'after' => 'Lot 12-B']]];
        $this->saveDraft($this->clerk, $doc, (string) $budget->attachment_id, '%PDF-1.4 budget v2', 'budget.pdf', $docxChanges)->assertOk();
        $draftPaths = DocumentFileDraft::pluck('file_path')->all();

        // A reason is required, then it goes back along its route (the engineer re-checks first)
        $this->actingAs($this->clerk)->post("/documents/{$doc->document_id}/resubmit", ['mode' => 'edits'])->assertSessionHasErrors('note');
        $this->post("/documents/{$doc->document_id}/resubmit", ['mode' => 'edits', 'note' => 'Corrected the lot number'])->assertSessionHasNoErrors();
        $doc->refresh();
        $this->assertSame(['Sent', $this->engineer->id], [$doc->status, $doc->current_holder_id]);

        // Main document: Version 2, the original name, edited content, where it changed; signatures given again
        $v2 = DocumentRevision::where('document_id', $doc->document_id)->where('version_number', 2)->sole();
        $this->assertSame(['permit.pdf', 'Corrected the lot number'], [$v2->file_name, $v2->revision_reason]);
        $this->assertSame('%PDF-1.4 main permit v2', Storage::disk('local')->get($doc->attachment_path));
        $this->assertSame(0.3, $v2->changes['regions'][0]['w']);
        $this->assertSame(0, $doc->signatories()->whereNotNull('signed_at')->count());

        // Supporting file: a new version replaces it in the list, the original is kept as its earlier version
        $budget->refresh();
        $edited = DocumentAttachment::where('previous_attachment_id', $budget->attachment_id)->sole();
        $this->assertNotNull($budget->superseded_at);
        $this->assertSame(['budget.pdf', 2, '%PDF-1.4 budget v2'], [$edited->file_name, $edited->version_number, Storage::disk('local')->get($edited->file_path)]);
        $this->assertSame('%PDF-1.4 budget v1', Storage::disk('local')->get($budget->file_path));
        $this->assertSame('Lot 12-B', $edited->changes['paragraphs'][0]['after']);

        // The drafts are used up; the page shows the changes with each version
        $this->assertSame(0, DocumentFileDraft::count());
        foreach ($draftPaths as $path) {
            Storage::disk('local')->assertMissing($path);
        }
        $props = $this->pageProps($this->engineer, 'department-head', $doc);
        $current = collect($props['dbDocument']['revision_info']['versions'])->firstWhere('is_current', true);
        $this->assertSame('pdf', $current['changes']['kind']);
        $listed = collect($props['dbAttachments'])->keyBy('attachment_id');
        $this->assertNotNull($listed[$budget->attachment_id]['superseded_at']);
        $this->assertNull($listed[$edited->attachment_id]['superseded_at']);
        // The earlier version can no longer be signed; the new one can
        $this->assertFalse($listed[$budget->attachment_id]['stampable']);
        $this->assertTrue($listed[$edited->attachment_id]['stampable']);

        $this->assertStringContainsString('edited in the system', AuditTrail::where('action', 'Resubmitted')->latest('audit_id')->value('description'));
        $this->assertStringContainsString('Version 2 edited in the system by Clerk Staff', AuditTrail::where('action', 'Revision Created')->sole()->description);
    }

    public function test_resubmit_needs_a_correction_and_refuses_two_main_files_or_an_outdated_draft(): void
    {
        $doc = $this->fileDocument();
        $this->returnToUploader($doc);

        // Nothing edited or attached
        $this->actingAs($this->clerk)->post("/documents/{$doc->document_id}/resubmit", ['mode' => 'edits', 'note' => 'Corrected it'])->assertSessionHasErrors('files');

        // Edited in the system AND a corrected main file uploaded: keep one
        $this->saveDraft($this->clerk, $doc, 'main')->assertOk();
        $this->post("/documents/{$doc->document_id}/resubmit", [
            'mode' => 'version', 'note' => 'Corrected it', 'main_file' => UploadedFile::fake()->createWithContent('fixed.pdf', '%PDF-1.4 fixed'),
        ])->assertSessionHasErrors('main_file');

        // The main document changed after the draft was made: the draft is refused, nothing moves
        $this->postJson("/documents/{$doc->document_id}/revisions", [
            'file' => UploadedFile::fake()->createWithContent('newer.pdf', '%PDF-1.4 newer'), 'reason' => 'Uploaded a newer scan',
        ])->assertOk();
        $this->post("/documents/{$doc->document_id}/resubmit", ['mode' => 'edits', 'note' => 'Corrected it'])->assertSessionHasErrors('drafts');
        $this->assertSame('Returned', $doc->refresh()->status);
        $this->assertSame(1, DocumentFileDraft::count());
    }

    public function test_anchored_comments_keep_their_file_and_page_and_the_uploader_marks_them_fixed(): void
    {
        $doc = $this->fileDocument();
        $budget = $this->budget($doc);
        $other = $this->fileDocument();

        $this->actingAs($this->engineer)->post("/documents/{$doc->document_id}/comments", [
            'comment' => 'Wrong amount', 'quoted_text' => 'Total: 15,000', 'attachment_id' => $budget->attachment_id, 'page_number' => 2,
        ])->assertSessionHasNoErrors();
        $this->post("/documents/{$doc->document_id}/comments", ['comment' => 'Wrong lot', 'quoted_text' => 'Lot 12-A', 'page_number' => 1])->assertSessionHasNoErrors();
        $this->post("/documents/{$doc->document_id}/comments", [
            'comment' => 'Elsewhere', 'quoted_text' => 'x', 'attachment_id' => $this->budget($other)->attachment_id,
        ])->assertSessionHasErrors('attachment_id');
        $this->post("/documents/{$doc->document_id}/comments", ['comment' => 'Just a note'])->assertSessionHasNoErrors();

        [$onBudget, $onMain, $plain] = DocumentComment::where('document_id', $doc->document_id)->orderBy('id')->get()->all();
        $this->assertSame([$budget->attachment_id, 1, 2], [$onBudget->attachment_id, $onBudget->version_number, $onBudget->page_number]);
        $this->assertSame([null, 1, 1], [$onMain->attachment_id, $onMain->version_number, $onMain->page_number]);

        $fixed = fn (User $user, DocumentComment $comment) => $this->actingAs($user)->postJson("/documents/{$doc->document_id}/comments/{$comment->id}/fixed");
        $reopen = fn (User $user, DocumentComment $comment) => $this->actingAs($user)->deleteJson("/documents/{$doc->document_id}/comments/{$comment->id}/fixed");

        // Only the uploader marks it Fixed; a plain note has nothing to fix
        $fixed($this->engineer, $onMain)->assertForbidden();
        $fixed($this->clerk, $plain)->assertNotFound();
        $fixed($this->clerk, $onMain)->assertOk();
        $this->assertNotNull($onMain->refresh()->fixed_at);
        $this->assertSame($this->clerk->id, (int) $onMain->fixed_by);
        $comments = collect($this->pageProps($this->engineer, 'department-head', $doc)['dbComments'])->keyBy('id');
        $this->assertSame('Clerk Staff', $comments[$onMain->id]->fixed_by_name ?? $comments[$onMain->id]['fixed_by_name']);

        // Its author reopens it (not really fixed); nobody else
        $reopen($this->mayor, $onMain)->assertForbidden();
        $reopen($this->engineer, $onMain)->assertOk();
        $this->assertNull($onMain->refresh()->fixed_at);

        $this->assertSame(1, AuditTrail::where('action', 'Comment Fixed')->count());
        $this->assertSame(1, AuditTrail::where('action', 'Comment Reopened')->count());
    }
}
