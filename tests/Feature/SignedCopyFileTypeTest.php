<?php

namespace Tests\Feature;

use App\Models\Department;
use App\Models\Document;
use App\Models\DocumentAttachment;
use App\Models\DocumentRevision;
use App\Models\DocumentType;
use App\Models\Role;
use App\Models\User;
use App\Services\Document\DocumentService;
use App\Support\SignedCopyFile;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Http\UploadedFile;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Facades\Storage;
use Tests\TestCase;

/**
 * A signed copy is accepted for what it really is (a PDF, or a Word file), read from its content. A Word file the
 * browser saved again with the signature table added was refused as "must be a file of type: pdf, docx": PHP's type
 * detection calls such a file "application/octet-stream" once other parts come before word/.
 */
class SignedCopyFileTypeTest extends TestCase
{
    use RefreshDatabase;

    private const SIGNATURE_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

    private User $engineer;
    private User $mayor;

    protected function setUp(): void
    {
        parent::setUp();
        Storage::fake('local');
        $this->withoutVite();
        $this->withoutDefer();

        foreach ([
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
    }

    /** An internal Word memo with a Word supporting file, approved and signed (main and supporting) by the Mayor */
    private function signedWordMemo(): array
    {
        $type = DocumentType::create(['type_name' => 'Memorandum', 'arta_processing_days' => 5, 'is_active' => true]);
        $doc = app(DocumentService::class)->createDocument([
            'title' => 'Research Title Proposal', 'type_id' => $type->type_id, 'classification' => 'normal',
            'department_id' => $this->engineer->department_id, 'forward_to' => $this->mayor->department_id, 'forward_to_user' => $this->mayor->id,
            'signatories' => [$this->mayor->id],
            'route' => [['user_id' => $this->mayor->id, 'signs' => true]],
            'attachments' => [$this->wordFile('Research-Title-Proposal-Form.docx.docx', 'Proposal form')],
        ], $this->wordFile('memo.docx', 'Memo'), $this->engineer);
        $form = DocumentAttachment::where('document_id', $doc->document_id)->sole();

        $this->actingAs($this->mayor)->post("/documents/{$doc->document_id}/accept")->assertSessionHasNoErrors();
        $this->post("/documents/{$doc->document_id}/approve-next", ['stamp_attachments' => [$form->attachment_id]])->assertSessionHasNoErrors();

        return [$doc->refresh(), $form->refresh()];
    }

    public function test_word_copies_that_php_does_not_recognise_are_accepted_and_kept_as_word_files(): void
    {
        [$doc, $form] = $this->signedWordMemo();
        $this->assertSame('completed', strtolower($doc->status));
        $originalMain = $doc->attachment_path;
        $originalForm = $form->file_path;

        $signedMain = $this->wordFile('Signed_memo.docx', 'Memo signed', 20000);
        $signedForm = $this->wordFile('Signed_Research-Title-Proposal-Form.docx', 'Proposal form signed', 20000);
        // The situation from the report: PHP's own detection does not call these Word files
        $this->assertNotSame(SignedCopyFile::MIME['docx'], (new \finfo(FILEINFO_MIME_TYPE))->file($signedForm->getRealPath()));

        $this->postJson("/documents/{$doc->document_id}/attachments/{$form->attachment_id}/signed-copy", [
            'file' => $signedForm, 'signatures' => 1, 'version' => 1,
        ])->assertOk();
        $this->postJson("/documents/{$doc->document_id}/signed-copy", [
            'file' => $signedMain, 'signatures' => 1, 'version' => 1,
        ])->assertOk();

        // Stored as Word files (not .bin), and as the document is finished they took the originals' place
        $doc->refresh();
        $form->refresh();
        $this->assertStringEndsWith('.docx', $doc->attachment_path);
        $this->assertSame($doc->signed_file_path, $doc->attachment_path);
        $this->assertStringEndsWith('.docx', $form->file_path);
        $this->assertSame($form->signed_file_path, $form->file_path);
        Storage::disk('local')->assertMissing($originalMain);
        Storage::disk('local')->assertMissing($originalForm);

        // Their records still say Word
        $revision = DocumentRevision::where('document_id', $doc->document_id)->sole();
        $this->assertSame(SignedCopyFile::MIME['docx'], $revision->mime_type);
        $this->assertSame('Research-Title-Proposal-Form.docx.docx', $form->file_name);
        $this->assertSame(SignedCopyFile::MIME['docx'], $form->file_type);
        $this->get("/documents/{$doc->document_id}/files/main/memo.docx")->assertOk();
    }

    public function test_a_signed_copy_that_is_neither_a_pdf_nor_a_word_file_is_refused(): void
    {
        [$doc, $form] = $this->signedWordMemo();

        // A photo, a zip that is not a Word document, and an empty "Word" file
        $notWord = tempnam(sys_get_temp_dir(), 'zip');
        $zip = new \ZipArchive();
        $zip->open($notWord, \ZipArchive::OVERWRITE);
        $zip->addFromString('readme.txt', 'not a document');
        $zip->close();

        foreach ([
            UploadedFile::fake()->createWithContent('signed.pdf', "\x89PNG\r\n\x1a\n photo"),
            new UploadedFile($notWord, 'signed.docx', null, null, true),
            UploadedFile::fake()->create('signed.docx', 20, SignedCopyFile::MIME['docx']),
        ] as $file) {
            $this->postJson("/documents/{$doc->document_id}/attachments/{$form->attachment_id}/signed-copy", [
                'file' => $file, 'signatures' => 1, 'version' => 1,
            ])->assertStatus(422)->assertJsonValidationErrors(['file' => SignedCopyFile::INVALID]);
        }
        @unlink($notWord);

        $this->assertNull($form->refresh()->signed_file_path);
        $this->assertSame([], Storage::disk('local')->files('attachments/signed'));
    }
}
