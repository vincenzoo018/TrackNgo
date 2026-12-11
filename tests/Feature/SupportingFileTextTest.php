<?php

namespace Tests\Feature;

use App\Models\AuditTrail;
use App\Models\Department;
use App\Models\Document;
use App\Models\DocumentAttachment;
use App\Models\DocumentType;
use App\Models\Role;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Http\UploadedFile;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Facades\Storage;
use Tests\TestCase;

/**
 * Supporting files keep their own text, like the main document: read in the browser at filing and at resubmit,
 * or later with "Scan Text" in the viewer, so the viewer's OCR Text view, Find, Copy and Export work on them too.
 */
class SupportingFileTextTest extends TestCase
{
    use RefreshDatabase;

    private const SIGNATURE_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

    private User $sender;
    private User $engineer;
    private DocumentType $type;

    protected function setUp(): void
    {
        parent::setUp();
        Storage::fake('local');
        $this->withoutVite();
        $this->withoutDefer();

        $role = Role::firstOrCreate(['role_name' => 'Department Head'], ['position' => 'Department Head']);
        foreach (['sender' => ['Elena', 'City Health Office', 'CHO'], 'engineer' => ['Ricardo', "City Engineer's Office", 'CEO']] as $key => [$name, $office, $code]) {
            $department = Department::create(['department_name' => $office, 'code' => $code, 'is_active' => true]);
            $this->{$key} = User::forceCreate([
                'first_name' => $name, 'last_name' => 'Tester', 'email' => strtolower($name) . '@example.test', 'password' => Hash::make('password'),
                'role_id' => $role->role_id, 'department_id' => $department->department_id, 'is_active' => true, 'signature' => self::SIGNATURE_PNG,
            ]);
        }
        $this->type = DocumentType::create(['type_name' => 'Memorandum', 'arta_processing_days' => 5, 'is_active' => true]);
    }

    private function file(array $extra = []): Document
    {
        $this->actingAs($this->sender)->post('/documents', $extra + [
            'title'          => 'Budget Realignment Memo',
            'type_id'        => $this->type->type_id,
            'department_id'  => $this->sender->department_id,
            'file'           => UploadedFile::fake()->createWithContent('memo.pdf', '%PDF-1.4 memo'),
            'ocr_text'       => 'Budget realignment memo',
            'classification' => 'normal',
            'route'          => [['user_id' => $this->engineer->id, 'signs' => false]],
        ])->assertSessionHasNoErrors();

        return Document::latest('document_id')->firstOrFail();
    }

    private function attachment(Document $doc, string $name): DocumentAttachment
    {
        return DocumentAttachment::where('document_id', $doc->document_id)->where('file_name', $name)->firstOrFail();
    }

    public function test_supporting_files_keep_the_text_read_at_filing(): void
    {
        $doc = $this->file([
            'attachments'          => [
                UploadedFile::fake()->createWithContent('annex-a.pdf', '%PDF-1.4 annex a'),
                UploadedFile::fake()->createWithContent('receipt.pdf', '%PDF-1.4 receipt'),
            ],
            // A photo read by OCR arrives as a searchable PDF with its text; nothing read is stored as nothing
            'attachments_ocr_text' => ["  Annex A: Lot 12, Barangay Central  \n", ''],
        ]);

        $this->assertSame('Budget realignment memo', $doc->ocr_text);
        $this->assertSame('Annex A: Lot 12, Barangay Central', $this->attachment($doc, 'annex-a.pdf')->ocr_text);
        $this->assertNull($this->attachment($doc, 'receipt.pdf')->ocr_text);

        // The document page carries each file's text once (with the file list), not in the change check
        $props = $this->actingAs($this->engineer)->get("/department-head/documents/{$doc->document_id}")->assertOk()->viewData('page')['props'];
        $this->assertSame('Annex A: Lot 12, Barangay Central', collect($props['dbAttachments'])->firstWhere('file_name', 'annex-a.pdf')['ocr_text']);
        $this->assertArrayNotHasKey('ocr_text', collect($props['dbDocument']['attachments'] ?? [])->firstWhere('file_name', 'annex-a.pdf') ?? []);
        $sync = $this->getJson("/documents/{$doc->document_id}/timeline-sync")->assertOk()->json('attachments');
        $this->assertArrayNotHasKey('ocr_text', $sync[0]);
    }

    public function test_a_missing_supporting_document_is_attached_with_its_text(): void
    {
        $doc = $this->file();
        $this->actingAs($this->engineer)->post("/documents/{$doc->document_id}/accept")->assertSessionHasNoErrors();
        $this->post("/documents/{$doc->document_id}/return", ['reason' => 'Attach the signed annex', 'return_type' => 'supporting'])->assertSessionHasNoErrors();

        $this->actingAs($this->sender)->post("/documents/{$doc->document_id}/resubmit", [
            'files'          => [UploadedFile::fake()->createWithContent('signed-annex.pdf', '%PDF-1.4 signed annex')],
            'files_ocr_text' => ['Signed annex: approved by the City Budget Officer'],
        ])->assertSessionHasNoErrors();

        $this->assertSame('Signed annex: approved by the City Budget Officer', $this->attachment($doc, 'signed-annex.pdf')->ocr_text);
    }

    public function test_scan_text_on_a_supporting_file_saves_its_text(): void
    {
        $doc = $this->file(['attachments' => [UploadedFile::fake()->createWithContent('annex-a.pdf', '%PDF-1.4 annex a')]]);
        $annex = $this->attachment($doc, 'annex-a.pdf');
        $this->assertNull($annex->ocr_text);

        $this->actingAs($this->engineer)->postJson("/documents/{$doc->document_id}/ocr-text", ['ocr_text' => 'Annex A read later', 'attachment_id' => $annex->attachment_id])
            ->assertOk();
        $this->assertSame('Annex A read later', $annex->refresh()->ocr_text);
        // The main document's text is not touched
        $this->assertSame('Budget realignment memo', $doc->refresh()->ocr_text);
        $this->assertTrue(AuditTrail::where('document_id', $doc->document_id)->where('action', 'OCR Text Updated')
            ->where('description', 'like', 'Text read from the supporting file annex-a.pdf by OCR%')->exists());

        // Never another document's file
        $other = $this->file(['title' => 'Another Memo']);
        $this->postJson("/documents/{$other->document_id}/ocr-text", ['ocr_text' => 'Hijacked', 'attachment_id' => $annex->attachment_id])->assertNotFound();
        $this->assertSame('Annex A read later', $annex->refresh()->ocr_text);
    }
}
