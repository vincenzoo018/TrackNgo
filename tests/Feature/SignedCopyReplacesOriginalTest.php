<?php

namespace Tests\Feature;

use App\Models\AuditTrail;
use App\Models\Department;
use App\Models\Document;
use App\Models\DocumentAttachment;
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
 * A finished document keeps each signed file once: when it is released (or completed), the signed copy that carries
 * every signature takes the place of the unsigned original, which is deleted. Until then both are kept, because the
 * signatures are stamped on the original and an approved document can still be returned.
 */
class SignedCopyReplacesOriginalTest extends TestCase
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

    private function approve(User $user, Document $doc, array $files = []): void
    {
        $this->actingAs($user)->post("/documents/{$doc->document_id}/accept")->assertSessionHasNoErrors();
        $this->post("/documents/{$doc->document_id}/approve-next", ['stamp_attachments' => $files])->assertSessionHasNoErrors();
    }

    public function test_releasing_keeps_the_signed_copies_in_place_of_the_originals(): void
    {
        $doc = app(DocumentService::class)->createDocument([
            'title' => 'Building Permit Application', 'type_id' => $this->permit->type_id, 'classification' => 'normal',
            'department_id' => $this->engineer->department_id, 'forward_to' => $this->engineer->department_id, 'forward_to_user' => $this->engineer->id,
            'signatories' => [$this->engineer->id, $this->mayor->id],
            'route' => [['user_id' => $this->engineer->id, 'signs' => true], ['user_id' => $this->mayor->id, 'signs' => true]],
            'attachments' => [
                UploadedFile::fake()->createWithContent('budget.pdf', '%PDF-1.4 budget'),
                UploadedFile::fake()->createWithContent('site-photo.jpg', "\xFF\xD8\xFF\xE0 photo"),
                UploadedFile::fake()->createWithContent('notes.pdf', '%PDF-1.4 notes'),
            ],
            'client' => [
                'client_type' => 'Citizen', 'first_name' => 'Ana', 'last_name' => 'Reyes', 'barangay' => 'Central',
                'city_municipality' => 'City of Mati', 'province' => 'Davao Oriental', 'contact_number' => '09175550123',
                'email' => 'ana.reyes@example.test', 'receipt_mode' => 'Walk-in', 'purpose' => 'Building permit',
            ],
        ], UploadedFile::fake()->createWithContent('permit.pdf', '%PDF-1.4 main permit'), $this->clerk);
        $budget = DocumentAttachment::where('document_id', $doc->document_id)->where('file_name', 'budget.pdf')->sole();
        $photo = DocumentAttachment::where('document_id', $doc->document_id)->where('file_name', 'site-photo.jpg')->sole();
        $notes = DocumentAttachment::where('document_id', $doc->document_id)->where('file_name', 'notes.pdf')->sole();

        // Both sign the budget and the photo; nobody signs the notes
        $this->approve($this->engineer, $doc, [$budget->attachment_id, $photo->attachment_id]);
        $this->approve($this->mayor, $doc, [$budget->attachment_id, $photo->attachment_id]);
        $doc->refresh();
        $this->assertSame('approved', $doc->status);
        $originalMain = $doc->attachment_path;

        // The browser attaches the copies with both signatures (a photo's copy is a PDF)
        $this->postJson("/documents/{$doc->document_id}/signed-copy", [
            'file' => UploadedFile::fake()->createWithContent('signed.pdf', '%PDF-1.4 permit signed'), 'signatures' => 2, 'version' => 1,
        ])->assertOk();
        foreach ([$budget, $photo] as $file) {
            $this->postJson("/documents/{$doc->document_id}/attachments/{$file->attachment_id}/signed-copy", [
                'file' => UploadedFile::fake()->createWithContent('signed.pdf', "%PDF-1.4 {$file->file_name} signed"), 'signatures' => 2, 'version' => 1,
            ])->assertOk();
        }

        // Approved, not released yet (it can still be returned): every original is still kept
        $doc->refresh();
        $this->assertNotSame($doc->signed_file_path, $doc->attachment_path);
        Storage::disk('local')->assertExists($originalMain);
        Storage::disk('local')->assertExists($budget->refresh()->file_path);
        $this->assertSame(0, AuditTrail::where('action', 'Signed Copies Kept')->count());

        $this->actingAs($this->clerk)->post("/documents/{$doc->document_id}/release")->assertSessionHasNoErrors();
        $doc->refresh();
        $this->assertTrue($doc->isClosed());

        // The main document is its signed copy now; the original is gone; the version record follows
        $this->assertSame($doc->signed_file_path, $doc->attachment_path);
        Storage::disk('local')->assertExists($doc->attachment_path);
        Storage::disk('local')->assertMissing($originalMain);
        $revision = DocumentRevision::where('document_id', $doc->document_id)->sole();
        $this->assertSame($doc->attachment_path, $revision->file_path);
        $this->assertSame(hash('sha256', '%PDF-1.4 permit signed'), $revision->file_hash);

        // The signed supporting files too; the photo is a PDF now; the unsigned notes stay as they are
        foreach ([$budget, $photo] as $file) {
            $before = $file->file_path;
            $file->refresh();
            $this->assertSame($file->signed_file_path, $file->file_path);
            Storage::disk('local')->assertExists($file->file_path);
            Storage::disk('local')->assertMissing($before);
        }
        $this->assertSame('site-photo.pdf', $photo->file_name);
        $this->assertSame('application/pdf', $photo->file_type);
        $this->assertSame('notes.pdf', $notes->refresh()->file_name);
        $this->assertNull($notes->signed_file_path);
        Storage::disk('local')->assertExists($notes->file_path);

        $this->assertSame(
            'The document is finished, so its signed copies are kept in place of the unsigned originals: the main document, budget.pdf and site-photo.jpg.',
            AuditTrail::where('action', 'Signed Copies Kept')->sole()->description
        );

        // Nothing is left to swap, and the files open as before
        $this->assertSame(0, app(\App\Services\Document\VersionCleanupService::class)->signedCopiesReplaceOriginals($doc));
        $this->get("/documents/{$doc->document_id}/files/main/permit.pdf")->assertOk();
    }

    public function test_a_final_copy_that_arrives_after_an_internal_document_is_completed_replaces_the_original(): void
    {
        $doc = app(DocumentService::class)->createDocument([
            'title' => 'Office Memorandum', 'type_id' => $this->permit->type_id, 'classification' => 'normal',
            'department_id' => $this->engineer->department_id, 'forward_to' => $this->mayor->department_id, 'forward_to_user' => $this->mayor->id,
            'signatories' => [$this->mayor->id],
            'route' => [['user_id' => $this->mayor->id, 'signs' => true]],
        ], UploadedFile::fake()->createWithContent('memo.pdf', '%PDF-1.4 memo'), $this->engineer);
        $this->assertTrue((bool) $doc->is_internal);

        // The Mayor's approval completes it; the final copy is attached a moment later
        $this->approve($this->mayor, $doc);
        $doc->refresh();
        $this->assertSame('completed', strtolower($doc->status));
        $original = $doc->attachment_path;
        Storage::disk('local')->assertExists($original);

        $this->actingAs($this->mayor)->postJson("/documents/{$doc->document_id}/signed-copy", [
            'file' => UploadedFile::fake()->createWithContent('signed.pdf', '%PDF-1.4 memo signed'), 'signatures' => 1, 'version' => 1,
        ])->assertOk();

        $doc->refresh();
        $this->assertSame($doc->signed_file_path, $doc->attachment_path);
        Storage::disk('local')->assertMissing($original);
        $this->assertSame(1, AuditTrail::where('action', 'Signed Copies Kept')->count());
    }
}
