<?php

namespace App\Contracts;

use App\Models\DigitalSignature;
use App\Models\Document;
use App\Models\DocumentAttachment;
use App\Models\User;
use Illuminate\Http\UploadedFile;

interface SignatureServiceInterface
{
    /**
     * Stamp the actor's HR-registered signature if they are a signatory who has not signed yet
     * (called when they forward / approve the document). Returns null when nothing was due.
     * The main document is always signed; $attachmentIds are the supporting files the signer chose to sign too.
     */
    public function stampIfDue(Document $document, User $actor, ?string $ipAddress = null, array $attachmentIds = []): ?DigitalSignature;

    /**
     * Store a supporting file's copy with the signatures chosen for it stamped (built in the browser); same rules
     * as storeSignedCopy.
     */
    public function storeAttachmentSignedCopy(int $documentId, int $attachmentId, UploadedFile $file, User $actor, ?string $ipAddress = null, ?int $signatureCount = null, ?int $version = null): DocumentAttachment;

    /** Signing details of each supporting file for the document page */
    public function presentAttachments(Document $document, $attachments);

    /** A new version clears every signature: the supporting files' stamped copies are cleared too */
    public function clearSupportingSignedCopies(Document $document): int;

    /**
     * Store the copy with the signatures stamped so far (built in the browser after each signature); a copy
     * carrying more signatures replaces the previous one. $signatureCount defaults to the signatures recorded;
     * $version is the version of the file it was built from (it must still be the current one).
     */
    public function storeSignedCopy(int $documentId, UploadedFile $file, User $actor, ?string $ipAddress = null, ?int $signatureCount = null, ?int $version = null): Document;
}
