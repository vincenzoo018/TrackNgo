<?php

namespace Tests;

use App\Models\ContactVerification;
use App\Models\Document;
use App\Models\DocumentComment;
use App\Models\User;
use App\Support\EmailAddress;
use App\Support\PhilippineMobile;
use Illuminate\Foundation\Testing\TestCase as BaseTestCase;
use Illuminate\Http\UploadedFile;
use Illuminate\Support\Facades\Hash;
use Laravel\Fortify\Features;

abstract class TestCase extends BaseTestCase
{
    protected function setUp(): void
    {
        parent::setUp();
        // The roles are cached for the whole PHP process; every test starts from its own database
        \App\Support\RoleCatalog::flush();
    }

    protected function skipUnlessFortifyHas(string $feature, ?string $message = null): void
    {
        if (! Features::enabled($feature)) {
            $this->markTestSkipped($message ?? "Fortify feature [{$feature}] is not enabled.");
        }
    }

    /**
     * A real Word (.docx) file. $padding bytes of other parts come before word/ (as customXml / docProps do in files
     * saved again by the browser): from about 8 KB, PHP's type detection no longer calls it Word
     * ("application/octet-stream"), which is how signed Word copies were once refused.
     */
    protected function wordFile(string $name, string $text = 'Request', int $padding = 0): UploadedFile
    {
        $path = tempnam(sys_get_temp_dir(), 'docx');
        $zip = new \ZipArchive();
        $zip->open($path, \ZipArchive::OVERWRITE);
        $zip->addFromString('[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>');
        $zip->addEmptyDir('_rels');
        $zip->addFromString('_rels/.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
        if ($padding > 0) {
            $zip->addEmptyDir('customXml');
            $zip->addFromString('customXml/item1.xml', random_bytes($padding));
        }
        $zip->addFromString('word/document.xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>' . htmlspecialchars($text) . '</w:t></w:r></w:p></w:body></w:document>');
        $zip->close();
        $this->beforeApplicationDestroyed(fn () => @unlink($path));

        return new UploadedFile($path, $name, 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', null, true);
    }

    /**
     * The account form $payload, as if $actor had confirmed its email and mobile number with the codes sent to them
     * (App\Services\User\ContactVerificationService), so it can be saved.
     */
    protected function withVerifiedContacts(User $actor, array $payload): array
    {
        $contacts = [
            ContactVerification::EMAIL => EmailAddress::normalize(EmailAddress::normalizeInput($payload['email'] ?? null)),
            ContactVerification::SMS   => PhilippineMobile::normalize(PhilippineMobile::normalizeInput($payload['mobile_number'] ?? null)),
        ];
        foreach ($contacts as $channel => $destination) {
            if ($destination) {
                ContactVerification::create([
                    'channel'      => $channel,
                    'destination'  => $destination,
                    'code_hash'    => Hash::make('000000'),
                    'requested_by' => $actor->id,
                    'expires_at'   => now()->addMinutes(10),
                    'last_sent_at' => now(),
                    'verified_at'  => now(),
                ]);
            }
        }

        return $payload;
    }

    /**
     * An open anchored comment by $user (default: the signed-in user) on the document's main file, or on one of its
     * supporting files ($attachmentId): returning a document for content correction needs one, and only the annotated
     * files go back to be changed (DocumentWorkflowService::returnDocument).
     */
    protected function annotate(Document|int $document, ?User $user = null, string $passage = 'Lot 12', ?int $attachmentId = null): DocumentComment
    {
        return DocumentComment::create([
            'document_id'   => $document instanceof Document ? $document->document_id : $document,
            'user_id'       => ($user ?? auth()->user())->id,
            'comment'       => 'Change this',
            'is_anchored'   => true,
            'quoted_text'   => $passage,
            'attachment_id' => $attachmentId,
        ]);
    }
}
