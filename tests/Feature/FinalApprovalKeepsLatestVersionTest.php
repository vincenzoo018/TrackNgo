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
 * A document returned and corrected several times builds up earlier versions. Its final approval keeps only the
 * approved files: earlier main versions (with their signed copies and signatures), earlier versions of edited
 * supporting files and unsent drafts are removed from storage and the database; the audit trail keeps the history.
 */
class FinalApprovalKeepsLatestVersionTest extends TestCase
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

    private function fileDocument(): Document
    {
        return app(DocumentService::class)->createDocument([
            'title' => 'Building Permit Application', 'type_id' => $this->permit->type_id, 'classification' => 'normal',
            'department_id' => $this->engineer->department_id, 'forward_to' => $this->engineer->department_id, 'forward_to_user' => $this->engineer->id,
            'signatories' => [$this->engineer->id, $this->mayor->id],
            'route' => [['user_id' => $this->engineer->id, 'signs' => true], ['user_id' => $this->mayor->id, 'signs' => true]],
            'attachments' => [UploadedFile::fake()->createWithContent('budget.pdf', '%PDF-1.4 budget')],
            'client' => [
                'client_type' => 'Citizen', 'first_name' => 'Ana', 'last_name' => 'Reyes', 'barangay' => 'Central',
                'city_municipality' => 'City of Mati', 'province' => 'Davao Oriental', 'contact_number' => '09175550123',
                'email' => 'ana.reyes@example.test', 'receipt_mode' => 'Walk-in', 'purpose' => 'Building permit',
            ],
        ], UploadedFile::fake()->createWithContent('permit.pdf', '%PDF-1.4 main permit'), $this->clerk);
    }

    private function approve(User $user, Document $doc, array $files = [])
    {
        $this->actingAs($user)->post("/documents/{$doc->document_id}/accept")->assertSessionHasNoErrors();
        $this->post("/documents/{$doc->document_id}/approve-next", ['stamp_attachments' => $files])->assertSessionHasNoErrors();
    }

    public function test_the_final_approval_keeps_only_the_latest_version_of_every_file(): void
    {
        Storage::fake('local');
        $doc = $this->fileDocument();
        $budget = DocumentAttachment::where('document_id', $doc->document_id)->sole();
        $this->approve($this->engineer, $doc, [$budget->attachment_id]);
        $doc->refresh()->update(['signed_file_path' => 'documents/signed/v1-signed.pdf', 'signed_copy_signatures' => 1]);
        Storage::disk('local')->put('documents/signed/v1-signed.pdf', '%PDF v1 signed');
        $versionOneSignature = DigitalSignature::sole();

        // The Mayor returns it; the clerk sends Version 2 of the main file
        $this->actingAs($this->mayor)->post("/documents/{$doc->document_id}/accept")->assertSessionHasNoErrors();
        $this->annotate($doc);
        $this->post("/documents/{$doc->document_id}/return", ['reason' => 'Wrong lot number', 'return_type' => 'content'])->assertSessionHasNoErrors();
        $this->actingAs($this->clerk)->post("/documents/{$doc->document_id}/resubmit", [
            'mode' => 'version', 'main_file' => UploadedFile::fake()->createWithContent('permit-v2.pdf', '%PDF-1.4 corrected'), 'note' => 'Corrected the lot number',
        ])->assertSessionHasNoErrors();
        $versionOne = DocumentRevision::where('document_id', $doc->document_id)->where('version_number', 1)->sole();
        $this->assertSame('documents/signed/v1-signed.pdf', $versionOne->signed_file_path);

        // An edited supporting file (its old version superseded), a comment on the old version and a leftover draft
        $budgetV2 = DocumentAttachment::create([
            'document_id' => $doc->document_id, 'user_id' => $this->clerk->id, 'file_name' => 'budget.pdf', 'file_path' => 'attachments/budget-v2.pdf',
            'file_size' => 10, 'file_type' => 'application/pdf', 'previous_attachment_id' => $budget->attachment_id, 'version_number' => 2,
        ]);
        Storage::disk('local')->put('attachments/budget-v2.pdf', '%PDF budget v2');
        $budget->update(['superseded_at' => now()]);
        $comment = DocumentComment::create([
            'document_id' => $doc->document_id, 'user_id' => $this->mayor->id, 'comment' => 'Fix the total', 'quoted_text' => 'Total',
            'is_anchored' => true, 'attachment_id' => $budget->attachment_id,
        ]);
        Storage::disk('local')->put('drafts/left.pdf', '%PDF draft');
        DocumentFileDraft::create([
            'document_id' => $doc->document_id, 'user_id' => $this->clerk->id, 'base_path' => $doc->refresh()->attachment_path,
            'file_path' => 'drafts/left.pdf', 'operations' => [], 'changes' => [],
        ]);

        // Both sign Version 2; the Mayor's approval is the final one
        $this->approve($this->engineer, $doc, [$budgetV2->attachment_id]);
        $this->approve($this->mayor, $doc, [$budgetV2->attachment_id]);
        $doc->refresh();
        $this->assertSame('approved', $doc->status);

        // Only Version 2 is left, still called Version 2, with both its signatures
        $this->assertSame([2], DocumentRevision::where('document_id', $doc->document_id)->pluck('version_number')->all());
        $this->assertSame(2, $doc->currentVersionNumber());
        Storage::disk('local')->assertMissing($versionOne->file_path);
        Storage::disk('local')->assertMissing('documents/signed/v1-signed.pdf');
        Storage::disk('local')->assertExists($doc->attachment_path);
        $this->assertNull(DigitalSignature::find($versionOneSignature->signature_id));
        $this->assertSame(2, $doc->signatories()->whereNotNull('signature_id')->count());
        $this->assertSame(2, DigitalSignature::where('document_id', $doc->document_id)->count());

        // The edited supporting file's old version is gone; its comment follows the file; the draft is gone
        $this->assertNull(DocumentAttachment::find($budget->attachment_id));
        Storage::disk('local')->assertMissing($budget->file_path);
        $this->assertNull($budgetV2->refresh()->previous_attachment_id);
        Storage::disk('local')->assertExists('attachments/budget-v2.pdf');
        $this->assertSame($budgetV2->attachment_id, (int) $comment->refresh()->attachment_id);
        $this->assertSame(0, DocumentFileDraft::where('document_id', $doc->document_id)->count());
        Storage::disk('local')->assertMissing('drafts/left.pdf');

        $this->assertStringContainsString(
            'Removed: Version 1 of the main document (with its signed copies and signatures), 1 earlier version of budget.pdf and 1 unsent edit draft.',
            AuditTrail::where('action', 'Earlier Versions Removed')->sole()->description
        );

        // The signed copies are still built for the kept version after the approval
        $this->actingAs($this->mayor)->postJson("/documents/{$doc->document_id}/signed-copy", [
            'file' => UploadedFile::fake()->createWithContent('signed.pdf', '%PDF signed 2'), 'signatures' => 2, 'version' => 2,
        ])->assertOk();
    }

    public function test_a_document_never_corrected_has_nothing_removed(): void
    {
        $doc = $this->fileDocument();
        $this->approve($this->engineer, $doc);
        $this->approve($this->mayor, $doc);

        $this->assertSame('approved', $doc->refresh()->status);
        $this->assertSame(0, AuditTrail::where('action', 'Earlier Versions Removed')->count());
        $this->assertSame(1, DocumentAttachment::where('document_id', $doc->document_id)->count());
    }
}
