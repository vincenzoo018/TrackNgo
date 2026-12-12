<?php

namespace App\Services\Signature;

use App\Contracts\AuditTrailServiceInterface;
use App\Contracts\SignatureServiceInterface;
use App\Models\DigitalSignature;
use App\Models\Document;
use App\Models\DocumentAttachment;
use App\Models\User;
use App\Services\Document\VersionCleanupService;
use App\Services\Oic\OicService;
use App\Support\SignedCopyFile;
use Illuminate\Http\UploadedFile;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Storage;
use Illuminate\Support\Str;
use Illuminate\Validation\ValidationException;

class SignatureService implements SignatureServiceInterface
{
    public function __construct(
        protected AuditTrailServiceInterface $auditTrailService
    ) {}

    /**
     * Signatures are never drawn on the spot: the image HR registered for the account is stamped,
     * snapshotted with the document so later profile changes do not alter a signed record.
     *
     * The main document is always signed. $attachmentIds are the supporting files the signer chose to sign as well
     * ("Sign & Approve" file choice); each is kept with the signature together with a fingerprint of the file.
     */
    public function stampIfDue(Document $document, User $actor, ?string $ipAddress = null, array $attachmentIds = []): ?DigitalSignature
    {
        if (!$document->requires_signature) {
            return null;
        }

        $signatory = $document->signatories()->where('user_id', $actor->id)->whereNull('signed_at')->first();
        // An Officer-in-Charge signs in the absent official's place with their own registered signature (LGC Sec. 46)
        $capacity = null;
        $signingFor = null;
        if (!$signatory && ($designation = app(OicService::class)->designationFor($document, $actor))) {
            $signatory = $document->signatories()->where('user_id', $designation->designating_user_id)->whereNull('signed_at')->first();
            $capacity = $designation->reference();
            $signingFor = $designation->official;
        }
        if (!$signatory) {
            // Already signed this version (a re-check after a correction that kept the main file): the files they
            // tick now, such as a supporting file attached with the correction, get that same signature
            return $this->extendSignatureToFiles($document, $actor, $ipAddress, $attachmentIds);
        }

        if (empty($actor->signature)) {
            throw ValidationException::withMessages([
                'signature' => 'Your account has no registered signature, so it cannot be stamped on this document. Ask HR to add your signature, then try again.',
            ]);
        }

        // A file that kept their signature from before a new version of the main document is not signed twice
        $alreadySigned = $this->filesSignedBy($document, [(int) $actor->id, (int) $signingFor?->id]);
        $supportingFiles = $this->signableAttachments($document, $attachmentIds)
            ->reject(fn (DocumentAttachment $file) => in_array((int) $file->attachment_id, $alreadySigned, true))
            ->values();

        $signedAt = now();
        $fileHash = $document->attachment_path && Storage::disk(Document::FILE_DISK)->exists($document->attachment_path)
            ? hash_file('sha256', Storage::disk(Document::FILE_DISK)->path($document->attachment_path))
            : '';
        // Binds who signed, which file, when and with which image; any later change breaks the hash
        $hash = hash('sha256', implode('|', [
            $document->document_id, $document->reference_number, $actor->id, $fileHash, $signedAt->toIso8601String(), hash('sha256', $actor->signature),
        ]));

        // The signature belongs to the version of the file that is current now (a later version is signed again)
        $revision = $document->currentRevision()->first();

        return DB::transaction(function () use ($document, $signatory, $actor, $signedAt, $hash, $ipAddress, $revision, $capacity, $signingFor, $supportingFiles) {
            $signature = DigitalSignature::create([
                'document_id'       => $document->document_id,
                'revision_id'       => $revision?->revision_id,
                'signed_by_user_id' => $actor->id,
                'signature_image'   => $actor->signature,
                'signature_hash'    => $hash,
                'action_type'       => 'approved',
                'capacity'          => $capacity,
                'ip_address'        => $ipAddress ?: (request()->ip() ?: '127.0.0.1'),
                'signed_at'         => $signedAt,
            ]);

            $signatory->update(['signature_id' => $signature->signature_id, 'signed_at' => $signedAt]);

            // The supporting files signed with it, each with a fingerprint of the file as it was signed
            $disk = Storage::disk(Document::FILE_DISK);
            foreach ($supportingFiles as $file) {
                $signature->attachments()->attach($file->attachment_id, [
                    'file_hash' => $disk->exists($file->file_path) ? hash_file('sha256', $disk->path($file->file_path)) : null,
                ]);
            }

            $total = $document->signatories()->count();
            $signed = $document->signatories()->whereNotNull('signed_at')->count();
            $role = $actor->role?->role_name;
            $count = $supportingFiles->count();

            $this->auditTrailService->logDocumentAction(
                document: $document,
                action: 'Digital Signature Stamped',
                description: "Registered signature of {$actor->name}" . ($role ? " ({$role})" : '')
                    . ($signingFor ? " signing for {$signingFor->name}" : '')
                    . ($count > 0 ? ' stamped on the main document and ' . self::filesPhrase($supportingFiles) : ' stamped on the document')
                    . ($revision && $revision->version_number > 1 ? " (Version {$revision->version_number})" : '')
                    . " — signature {$signed} of {$total}.",
                actor: $actor,
                ipAddress: $ipAddress
            );

            if ($signed === $total) {
                $this->auditTrailService->logDocumentAction(
                    document: $document,
                    action: 'All Signatures Complete',
                    description: "All {$total} required signatures have been stamped. The final signed copy is being generated.",
                    actor: $actor,
                    ipAddress: $ipAddress
                );
            }

            return $signature;
        });
    }

    /**
     * Store a signed copy under the extension of what it really is (read from its content: store() would guess
     * from libmagic, which calls a re-saved Word file "application/octet-stream" and names it .bin)
     */
    private static function storeCopy(UploadedFile $file, string $directory): string
    {
        $kind = SignedCopyFile::kind($file);
        if ($kind === null) {
            throw ValidationException::withMessages(['file' => SignedCopyFile::INVALID]);
        }

        return $file->storeAs($directory, Str::random(40) . '.' . $kind, Document::FILE_DISK);
    }

    public function storeSignedCopy(int $documentId, UploadedFile $file, User $actor, ?string $ipAddress = null, ?int $signatureCount = null, ?int $version = null): Document
    {
        $document = Document::findOrFail($documentId);

        if (!$document->requires_signature) {
            throw ValidationException::withMessages(['file' => 'This document does not require signatures.']);
        }
        $total = $document->signatories()->count();
        $signed = $document->signatories()->whereNotNull('signed_at')->count();
        if ($signed === 0) {
            throw ValidationException::withMessages(['file' => 'Nobody has signed this document yet.']);
        }
        $signatureCount ??= $signed;
        if ($signatureCount < 1 || $signatureCount > $signed) {
            throw ValidationException::withMessages(['file' => 'The signed copy does not match the signatures on record. Reload the page and try again.']);
        }
        if (!$document->contentsVisibleTo($actor)) {
            throw ValidationException::withMessages(['file' => 'Only people who can open this document can generate its signed copy.']);
        }

        $path = self::storeCopy($file, 'documents/signed');
        $final = $signatureCount >= $total;

        try {
            // The copy carrying the most signatures is kept: several open browsers may build the same copy at
            // the same moment, and an older copy never replaces a newer one
            $replaced = DB::transaction(function () use ($document, $path, $actor, $ipAddress, $signatureCount, $total, $final, $version) {
                $locked = Document::whereKey($document->document_id)->lockForUpdate()->first();
                // Checked under the same lock a new version takes: the copy must be built from the current
                // version and carry only signatures made on it (a new version clears them)
                // (a page that does not say which version it stamped can only have had Version 1)
                if (($version ?? 1) !== $locked->currentVersionNumber()) {
                    throw ValidationException::withMessages(['file' => 'A newer version of this document was uploaded. Reload the page to stamp the signatures on it.']);
                }
                if ($signatureCount > $locked->signatories()->whereNotNull('signed_at')->count()) {
                    throw ValidationException::withMessages(['file' => 'The signed copy does not match the signatures on record. Reload the page and try again.']);
                }
                if ($locked->signed_file_path && Storage::disk(Document::FILE_DISK)->exists($locked->signed_file_path)
                    && $locked->signed_copy_signatures >= $signatureCount) {
                    return false;
                }

                $previous = $locked->signed_file_path;
                // (a finished document's signed copy can be its file itself: that one is never deleted)
                $previous = $previous === $locked->attachment_path ? null : $previous;
                $locked->update(['signed_file_path' => $path, 'signed_copy_signatures' => $signatureCount]);

                $this->auditTrailService->logDocumentAction(
                    document: $locked,
                    action: $final ? 'Final Signed Copy Generated' : 'Signed Copy Updated',
                    description: ($final
                        ? "Final copy with all {$total} signatures stamped was attached to the document."
                        : "Copy with {$signatureCount} of {$total} signatures stamped was attached to the document."),
                    actor: $actor,
                    ipAddress: $ipAddress
                );

                return ['previous' => $previous];
            });
        } catch (\Throwable $e) {
            Storage::disk(Document::FILE_DISK)->delete($path);
            throw $e;
        }

        if ($replaced === false) {
            Storage::disk(Document::FILE_DISK)->delete($path);
        } elseif ($replaced['previous'] && $replaced['previous'] !== $path) {
            // The newer copy carries every earlier signature too
            Storage::disk(Document::FILE_DISK)->delete($replaced['previous']);
        }
        // The final copy of a document that is already closed takes the place of the unsigned original
        if ($replaced !== false && $final) {
            app(VersionCleanupService::class)->signedCopiesReplaceOriginals($document, $actor, $ipAddress);
        }

        return $document->refresh();
    }

    /**
     * Store a supporting file's copy with the signatures stamped on it so far (built in the browser after each
     * signature that chose the file). Same rules as the main document's signed copy: a copy carrying more signatures
     * replaces the previous one, and it must be built while the current version of the document is the one signed.
     */
    public function storeAttachmentSignedCopy(int $documentId, int $attachmentId, UploadedFile $file, User $actor, ?string $ipAddress = null, ?int $signatureCount = null, ?int $version = null): DocumentAttachment
    {
        $document = Document::findOrFail($documentId);
        if (!$document->contentsVisibleTo($actor)) {
            throw ValidationException::withMessages(['file' => 'Only people who can open this document can generate its signed copies.']);
        }
        $attachment = DocumentAttachment::where('document_id', $document->document_id)->findOrFail($attachmentId);

        $signed = count($this->signatureIdsByFile($document)[$attachment->attachment_id] ?? []);
        if ($signed === 0) {
            throw ValidationException::withMessages(['file' => 'Nobody has signed this file yet.']);
        }
        $signatureCount ??= $signed;
        if ($signatureCount < 1 || $signatureCount > $signed) {
            throw ValidationException::withMessages(['file' => 'The signed copy does not match the signatures on record. Reload the page and try again.']);
        }

        $path = self::storeCopy($file, 'attachments/signed');

        try {
            $replaced = DB::transaction(function () use ($document, $attachment, $path, $actor, $ipAddress, $signatureCount, $version) {
                $locked = Document::whereKey($document->document_id)->lockForUpdate()->first();
                if (($version ?? 1) !== $locked->currentVersionNumber()) {
                    throw ValidationException::withMessages(['file' => 'A newer version of this document was uploaded. Reload the page to stamp the signatures again.']);
                }
                $lockedFile = DocumentAttachment::whereKey($attachment->attachment_id)->lockForUpdate()->first();
                if ($signatureCount > count($this->signatureIdsByFile($locked)[$lockedFile->attachment_id] ?? [])) {
                    throw ValidationException::withMessages(['file' => 'The signed copy does not match the signatures on record. Reload the page and try again.']);
                }
                if ($lockedFile->signed_file_path && Storage::disk(Document::FILE_DISK)->exists($lockedFile->signed_file_path)
                    && $lockedFile->signed_copy_signatures >= $signatureCount) {
                    return false;
                }

                $previous = $lockedFile->signed_file_path;
                $previous = $previous === $lockedFile->file_path ? null : $previous;
                $lockedFile->update(['signed_file_path' => $path, 'signed_copy_signatures' => $signatureCount]);

                $this->auditTrailService->logDocumentAction(
                    document: $locked,
                    action: 'Signed Copy Updated',
                    description: ($lockedFile->isDigitalCopy()
                        ? 'Signed copy of the digital copy ' . ($lockedFile->source_attachment_id ? $lockedFile->file_name : '(Word)')
                        : "Copy of the supporting file {$lockedFile->file_name}")
                        . " with {$signatureCount} signature"
                        . ($signatureCount === 1 ? '' : 's') . ' stamped was attached to the document.',
                    actor: $actor,
                    ipAddress: $ipAddress
                );

                return ['previous' => $previous];
            });
        } catch (\Throwable $e) {
            Storage::disk(Document::FILE_DISK)->delete($path);
            throw $e;
        }

        if ($replaced === false) {
            Storage::disk(Document::FILE_DISK)->delete($path);
        } elseif ($replaced['previous'] && $replaced['previous'] !== $path) {
            Storage::disk(Document::FILE_DISK)->delete($replaced['previous']);
        }
        if ($replaced !== false) {
            app(VersionCleanupService::class)->signedCopiesReplaceOriginals($document, $actor, $ipAddress);
        }

        return $attachment->refresh();
    }

    /**
     * For the document page: whether each supporting file can be signed, the signatures on it (kept while the file is
     * unchanged, also across a new version of the main document) and whether anyone ever chose to sign it (the
     * "Sign & Approve" choice starts with those ticked).
     *
     * @param  \Illuminate\Support\Collection<int, DocumentAttachment>  $attachments
     */
    public function presentAttachments(Document $document, $attachments)
    {
        $current = $this->signatureIdsByFile($document);
        // Signatures a file kept from before the main document's newer version (no signatory holds them now): sent
        // with the file, in the signatories' shape, so its stamped copy and the signing panel still show them
        $held = $document->signatories()->whereNotNull('signature_id')->pluck('signature_id')->map(fn ($id) => (int) $id)->all();
        $signatures = DigitalSignature::with(['signer.role', 'signer.department'])
            ->whereIn('signature_id', collect($current)->flatten()->unique()->all())
            ->get()
            ->keyBy('signature_id');
        $earlier = fn (DigitalSignature $signature): array => [
            'signatory_id' => 'file-' . $signature->signature_id,
            'user_id'      => (int) $signature->signed_by_user_id,
            'signature_id' => (int) $signature->signature_id,
            'signed_at'    => $signature->signed_at?->toIso8601String(),
            'signature'    => [
                'signature_id'      => (int) $signature->signature_id,
                'signature_image'   => $signature->signature_image,
                'capacity'          => $signature->capacity,
                'signed_by_user_id' => (int) $signature->signed_by_user_id,
                'signer'            => ['name' => $signature->signer?->name],
            ],
            'user'         => [
                'id'         => (int) $signature->signed_by_user_id,
                'name'       => $signature->signer?->name,
                'role'       => ['role_name' => $signature->signer?->role?->role_name],
                'department' => ['department_name' => $signature->signer?->department?->department_name],
            ],
        ];
        // An edited supporting file counts as chosen before when any earlier version of it was
        $previous = DocumentAttachment::where('document_id', $document->document_id)->pluck('previous_attachment_id', 'attachment_id')->all();
        $signedBefore = DB::table('document_attachment_signatures')
            ->whereIn('attachment_id', array_keys($previous))
            ->distinct()
            ->pluck('attachment_id')
            ->map(fn ($id) => (int) $id)
            ->all();
        $chosenBefore = function (int $id) use ($previous, $signedBefore): bool {
            for ($guard = 0; $id && $guard < 50; $guard++) {
                if (in_array($id, $signedBefore, true)) {
                    return true;
                }
                $id = (int) ($previous[$id] ?? 0);
            }

            return false;
        };

        return $attachments->each(function (DocumentAttachment $attachment) use ($current, $chosenBefore, $held, $signatures, $earlier) {
            $ids = $current[$attachment->attachment_id] ?? [];
            $attachment->setAttribute('stampable', $attachment->isStampable());
            $attachment->setAttribute('signature_ids', $ids);
            // Who signed it (each signature's signer), so a signer sees the files that already carry theirs
            $attachment->setAttribute('signed_by', array_values(array_unique(array_filter(array_map(
                fn (int $id) => (int) $signatures->get($id)?->signed_by_user_id,
                $ids,
            )))));
            $attachment->setAttribute('earlier_signers', array_values(array_map(
                fn (int $id) => $earlier($signatures->get($id)),
                array_filter($ids, fn (int $id) => !in_array($id, $held, true) && $signatures->has($id)),
            )));
            $attachment->setAttribute('signed_before', $chosenBefore((int) $attachment->attachment_id));
        });
    }

    /**
     * A signer whose signature is already on the current version ticks supporting files on "Sign & Approve" again
     * (they re-check a correction that only attached or edited supporting files): their existing signature is put on
     * the ticked files that do not carry it yet. Only the person who made that signature extends it, so an official
     * never stamps the signature their Officer-in-Charge gave. The browser then rebuilds those files' signed copies.
     */
    private function extendSignatureToFiles(Document $document, User $actor, ?string $ipAddress, array $attachmentIds): ?DigitalSignature
    {
        if ($attachmentIds === []) {
            return null;
        }

        $officialId = app(OicService::class)->designationFor($document, $actor)?->designating_user_id;
        $signature = DigitalSignature::whereIn('signature_id', $document->signatories()
            ->whereIn('user_id', array_filter([$actor->id, $officialId]))
            ->whereNotNull('signed_at')
            ->whereNotNull('signature_id')
            ->pluck('signature_id'))
            ->where('signed_by_user_id', $actor->id)
            ->orderByDesc('signature_id')
            ->first();
        if (!$signature) {
            return null;
        }

        // (a file may carry their signature from before a new version of the main document)
        $already = $this->filesSignedBy($document, [(int) $actor->id, (int) $officialId]);
        $newFiles = $this->signableAttachments($document, $attachmentIds)
            ->reject(fn (DocumentAttachment $file) => in_array((int) $file->attachment_id, $already, true))
            ->values();
        if ($newFiles->isEmpty()) {
            return null;
        }

        return DB::transaction(function () use ($document, $actor, $ipAddress, $signature, $newFiles) {
            $disk = Storage::disk(Document::FILE_DISK);
            foreach ($newFiles as $file) {
                $signature->attachments()->attach($file->attachment_id, [
                    'file_hash' => $disk->exists($file->file_path) ? hash_file('sha256', $disk->path($file->file_path)) : null,
                ]);
            }

            $role = $actor->role?->role_name;
            $version = $document->currentRevision()->value('version_number');

            $this->auditTrailService->logDocumentAction(
                document: $document,
                action: 'Digital Signature Stamped',
                description: "Registered signature of {$actor->name}" . ($role ? " ({$role})" : '')
                    . ', already on the main document' . ($version > 1 ? " (Version {$version})" : '')
                    . ', stamped on ' . self::filesPhrase($newFiles, 'more ') . '.',
                actor: $actor,
                ipAddress: $ipAddress
            );

            return $signature;
        });
    }

    /**
     * attachment id => the signatures stamped on that supporting file, in signing order. A file keeps them while it
     * is unchanged, also when the main document gets a new version (only the main file is signed again); an edited
     * or corrected file is a new file and is signed again.
     *
     * @return array<int, list<int>>
     */
    public function signatureIdsByFile(Document $document): array
    {
        return DB::table('document_attachment_signatures as links')
            ->join('document_attachments as files', 'files.attachment_id', '=', 'links.attachment_id')
            ->join('digital_signatures as signatures', 'signatures.signature_id', '=', 'links.signature_id')
            ->where('files.document_id', $document->document_id)
            ->orderBy('signatures.signed_at')
            ->orderBy('links.signature_id')
            ->get(['links.attachment_id', 'links.signature_id'])
            ->groupBy('attachment_id')
            ->map(fn ($rows) => $rows->pluck('signature_id')->map(fn ($id) => (int) $id)->values()->all())
            ->all();
    }

    /**
     * The supporting files that already carry a signature of one of these people (a signer whose signature a file
     * kept from before a new version of the main document does not sign it again)
     *
     * @param  list<int>  $userIds
     * @return list<int>
     */
    private function filesSignedBy(Document $document, array $userIds): array
    {
        return DB::table('document_attachment_signatures as links')
            ->join('document_attachments as files', 'files.attachment_id', '=', 'links.attachment_id')
            ->join('digital_signatures as signatures', 'signatures.signature_id', '=', 'links.signature_id')
            ->where('files.document_id', $document->document_id)
            ->whereIn('signatures.signed_by_user_id', array_values(array_filter($userIds)))
            ->distinct()
            ->pluck('links.attachment_id')
            ->map(fn ($id) => (int) $id)
            ->all();
    }

    /**
     * "2 supporting files (budget.pdf, photo.jpg)", or "2 files (budget.pdf, Digital copy (Word))" when the digital copy
     * is one of them
     *
     * @param  \Illuminate\Support\Collection<int, DocumentAttachment>  $files
     */
    private static function filesPhrase($files, string $more = ''): string
    {
        $count = $files->count();
        $noun = $files->contains(fn (DocumentAttachment $file) => $file->isDigitalCopy()) ? 'file' : 'supporting file';

        return "{$count} {$more}{$noun}" . ($count === 1 ? '' : 's')
            . ' (' . $files->map(fn (DocumentAttachment $file) => $file->isDigitalCopy() && !$file->source_attachment_id ? 'Digital copy (Word)' : $file->file_name)->implode(', ') . ')';
    }

    /**
     * The files chosen on "Sign & Approve" besides the main document: this document's own supporting files of a type
     * that can be stamped, or its digital copy (the Word file made with Area OCR)
     *
     * @return \Illuminate\Support\Collection<int, DocumentAttachment>
     */
    private function signableAttachments(Document $document, array $attachmentIds)
    {
        $ids = array_values(array_unique(array_filter(array_map('intval', $attachmentIds), fn (int $id) => $id > 0)));
        if ($ids === []) {
            return collect();
        }

        $files = DocumentAttachment::where('document_id', $document->document_id)->whereIn('attachment_id', $ids)->orderBy('attachment_id')->get();
        if ($files->count() !== count($ids) || $files->contains(fn (DocumentAttachment $file) => !$file->isStampable())) {
            throw ValidationException::withMessages([
                'stamp_attachments' => "Only this document's own PDF, Word or photo files can be signed. Reload the page and try again.",
            ]);
        }

        return $files;
    }
}
