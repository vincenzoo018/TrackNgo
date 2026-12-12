<?php

namespace App\Services\Document;

use App\Contracts\AuditTrailServiceInterface;
use App\Models\DigitalSignature;
use App\Models\Document;
use App\Models\DocumentAttachment;
use App\Models\DocumentComment;
use App\Models\DocumentDigitalCopyPage;
use App\Models\DocumentFileDraft;
use App\Models\DocumentRevision;
use App\Models\DocumentSignatory;
use App\Models\User;
use App\Support\SignedCopyFile;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Storage;

/**
 * Once a document gets its final approval (or is released), only the approved files are kept. A document returned
 * several times builds up earlier versions: the main file's earlier versions (with their signed copies and the
 * signatures given on them), the earlier versions of supporting files edited in the system, and unsent drafts. They
 * are removed from storage and from the database; the audit trail keeps the written history of every version.
 *
 * The latest version keeps its number ("Version 3") so the audit trail and the signed copies still match it.
 */
class VersionCleanupService
{
    public function __construct(
        protected AuditTrailServiceInterface $auditTrailService
    ) {}

    /**
     * @return array{versions: int, supporting: int, drafts: int}  what was removed
     */
    public function keepLatestOnly(Document $document, ?User $actor = null, ?string $ipAddress = null): array
    {
        $none = ['versions' => 0, 'supporting' => 0, 'drafts' => 0];
        if ($document->is_physical) {
            return $none;
        }

        $removed = DB::transaction(function () use ($document) {
            $id = $document->document_id;
            $current = DocumentRevision::where('document_id', $id)->orderByDesc('version_number')->first();
            $oldVersions = $current
                ? DocumentRevision::where('document_id', $id)->whereKeyNot($current->revision_id)->orderBy('version_number')->get()
                : collect();
            $superseded = DocumentAttachment::where('document_id', $id)->whereNotNull('superseded_at')->get();
            $drafts = DocumentFileDraft::where('document_id', $id)->get();
            if ($oldVersions->isEmpty() && $superseded->isEmpty() && $drafts->isEmpty()) {
                return null;
            }

            $paths = [];

            if ($oldVersions->isNotEmpty()) {
                // The signatures given on earlier versions (the signatories hold only those on the current one), except
                // those a supporting file still carries: it did not change, so it kept them
                $inUse = DocumentSignatory::where('document_id', $id)->whereNotNull('signature_id')->pluck('signature_id')
                    ->merge(DB::table('document_attachment_signatures as links')
                        ->join('document_attachments as files', 'files.attachment_id', '=', 'links.attachment_id')
                        ->where('files.document_id', $id)
                        ->whereNull('files.superseded_at')
                        ->pluck('links.signature_id'))
                    ->unique()
                    ->values();
                DigitalSignature::where('document_id', $id)
                    ->whereIn('revision_id', $oldVersions->pluck('revision_id'))
                    ->whereNotIn('signature_id', $inUse)
                    ->delete();
                foreach ($oldVersions as $version) {
                    array_push($paths, $version->file_path, $version->signed_file_path);
                }
                DocumentRevision::whereIn('revision_id', $oldVersions->pluck('revision_id'))->delete();
            }

            if ($superseded->isNotEmpty()) {
                $oldIds = $superseded->pluck('attachment_id')->map(fn ($v) => (int) $v)->all();
                // earlier version id => the version that replaced it
                $next = DocumentAttachment::where('document_id', $id)->whereIn('previous_attachment_id', $oldIds)
                    ->pluck('attachment_id', 'previous_attachment_id')->all();
                $latest = function (int $fileId) use ($next): ?int {
                    for ($guard = 0; isset($next[$fileId]) && $guard < 50; $guard++) {
                        $fileId = (int) $next[$fileId];
                    }

                    return isset($next[$fileId]) ? null : $fileId;
                };

                foreach ($superseded as $file) {
                    // Comments about an earlier version of the file stay with the file (its latest version)
                    $target = $latest((int) $file->attachment_id);
                    if ($target && $target !== (int) $file->attachment_id) {
                        DocumentComment::where('document_id', $id)->where('attachment_id', $file->attachment_id)->update(['attachment_id' => $target]);
                    }
                    array_push($paths, $file->file_path, $file->signed_file_path);
                }

                DocumentAttachment::where('document_id', $id)->whereIn('previous_attachment_id', $oldIds)->update(['previous_attachment_id' => null]);
                // The digital copies made from the earlier versions went with them (their pages too)
                DocumentDigitalCopyPage::where('document_id', $id)->whereIn('source_attachment_id', $oldIds)->delete();
                DocumentAttachment::whereIn('attachment_id', $oldIds)->delete();
            }

            foreach ($drafts as $draft) {
                $paths[] = $draft->file_path;
            }
            DocumentFileDraft::whereIn('id', $drafts->pluck('id'))->delete();

            // Never a file the document still uses (a path shared by an old and a kept record stays)
            $paths = array_values(array_diff(array_unique(array_filter($paths)), self::pathsInUse($id)));

            return [
                'paths'      => $paths,
                'versions'   => $oldVersions->pluck('version_number')->map(fn ($v) => (int) $v)->all(),
                'supporting' => $superseded->pluck('file_name')->unique()->values()->all(),
                'files'      => $superseded->count(),
                'drafts'     => $drafts->count(),
            ];
        });

        if ($removed === null) {
            return $none;
        }

        if ($removed['paths'] !== []) {
            $paths = $removed['paths'];
            DB::afterCommit(fn () => Storage::disk(Document::FILE_DISK)->delete($paths));
        }

        $parts = [];
        if ($removed['versions'] !== []) {
            $parts[] = (count($removed['versions']) === 1 ? 'Version ' : 'Versions ')
                . self::listWords(array_map('strval', $removed['versions'])) . ' of the main document'
                . ' (with ' . (count($removed['versions']) === 1 ? 'its' : 'their') . ' signed copies and signatures)';
        }
        if ($removed['files'] > 0) {
            $parts[] = $removed['files'] . ' earlier version' . ($removed['files'] === 1 ? '' : 's')
                . ' of ' . self::listWords($removed['supporting']);
        }
        if ($removed['drafts'] > 0) {
            $parts[] = $removed['drafts'] . ' unsent edit draft' . ($removed['drafts'] === 1 ? '' : 's');
        }

        $this->auditTrailService->logDocumentAction(
            document: $document,
            action: 'Earlier Versions Removed',
            description: 'Only the latest files are kept after the final approval. Removed: ' . self::listWords($parts) . '.',
            actor: $actor,
            ipAddress: $ipAddress
        );

        return ['versions' => count($removed['versions']), 'supporting' => $removed['files'], 'drafts' => $removed['drafts']];
    }

    /**
     * A finished document (released, completed or archived) keeps its signed copies in place of the unsigned
     * originals: once a file's copy carries every signature given on it, the copy becomes the file and the original
     * is deleted, so each uploaded file is kept once. While the document is in progress both are kept, because each
     * new signature is stamped on the original; an approved document waiting at Receiving can still be returned, so
     * it waits for the release. Vetoed and paper-only documents are left as they are.
     *
     * Runs when the document closes and again when a final signed copy arrives after that (an internal document is
     * completed by its last signer's approval, and that signer's browser attaches the final copy a moment later).
     *
     * @return int  how many files were replaced by their signed copy
     */
    public function signedCopiesReplaceOriginals(Document $document, ?User $actor = null, ?string $ipAddress = null): int
    {
        if ($document->is_physical) {
            return 0;
        }

        $replaced = DB::transaction(function () use ($document) {
            $locked = Document::whereKey($document->document_id)->lockForUpdate()->first();
            $due = $locked ? $this->signedCopiesDue($locked) : null;
            if (!$due || (!$due['main'] && $due['files']->isEmpty())) {
                return null;
            }

            $id = $locked->document_id;
            $disk = Storage::disk(Document::FILE_DISK);
            $originals = [];
            $names = [];

            if ($due['main']) {
                $signedMain = $locked->signed_file_path;
                $original = $locked->attachment_path;
                $locked->update(['attachment_path' => $signedMain]);
                $current = DocumentRevision::where('document_id', $id)->orderByDesc('version_number')->first();
                if ($current && $current->file_path === $original) {
                    $current->update([
                        'file_path' => $signedMain,
                        'file_name' => self::renamedFor($current->file_name, $signedMain),
                        'file_size' => $disk->size($signedMain) ?: $current->file_size,
                        // From the extension: content detection calls a re-saved Word file "octet-stream"
                        'mime_type' => SignedCopyFile::mimeOf($signedMain) ?? $current->mime_type,
                        'file_hash' => hash_file('sha256', $disk->path($signedMain)) ?: $current->file_hash,
                    ]);
                }
                $originals[] = $original;
                $names[] = 'the main document';
            }

            foreach ($due['files'] as $file) {
                $originals[] = $file->file_path;
                $names[] = $file->isDigitalCopy() && !$file->source_attachment_id ? 'the digital copy (Word)' : $file->file_name;
                $renamed = self::renamedFor($file->file_name, $file->signed_file_path);
                $file->update([
                    'file_path' => $file->signed_file_path,
                    'file_name' => $renamed,
                    'file_size' => $disk->size($file->signed_file_path) ?: $file->file_size,
                    // A photo's signed copy is a PDF
                    'file_type' => $renamed !== $file->file_name
                        ? (SignedCopyFile::mimeOf($file->signed_file_path) ?? $file->file_type)
                        : $file->file_type,
                ]);
            }

            if ($names === []) {
                return null;
            }

            return [
                'paths' => array_values(array_diff(array_unique(array_filter($originals)), self::pathsInUse($id))),
                'names' => $names,
            ];
        });

        if ($replaced === null) {
            return 0;
        }

        if ($replaced['paths'] !== []) {
            $paths = $replaced['paths'];
            DB::afterCommit(fn () => Storage::disk(Document::FILE_DISK)->delete($paths));
        }

        $this->auditTrailService->logDocumentAction(
            document: $document,
            action: 'Signed Copies Kept',
            description: 'The document is finished, so its signed copies are kept in place of the unsigned originals: '
                . self::listWords($replaced['names']) . '.',
            actor: $actor,
            ipAddress: $ipAddress
        );

        return count($replaced['names']);
    }

    /**
     * What of a finished document is still kept twice: the main document (true when its final signed copy should
     * replace it) and the supporting files whose signed copy carries every signature given on them. Nothing for a
     * document that is still in progress, vetoed or paper-only.
     *
     * @return array{main: bool, files: \Illuminate\Support\Collection<int, DocumentAttachment>}
     */
    public function signedCopiesDue(Document $document): array
    {
        $status = strtolower((string) $document->status);
        if ($document->is_physical || !in_array($status, Document::CLOSED_STATUSES, true) || $status === Document::STATUS_VETOED) {
            return ['main' => false, 'files' => collect()];
        }

        $disk = Storage::disk(Document::FILE_DISK);
        // The main document: its copy carries the signatures of every signatory
        $signedMain = $document->signed_file_path;
        $main = $document->requires_signature && $signedMain && $signedMain !== $document->attachment_path
            && $document->hasFinalSignedCopy() && $disk->exists($signedMain);

        // Supporting files and the digital copy: each copy carries every signature given on that file
        $signatures = app(\App\Services\Signature\SignatureService::class)->signatureIdsByFile($document);
        $files = DocumentAttachment::where('document_id', $document->document_id)
            ->where(fn ($kind) => $kind->whereNull('kind')->orWhere('kind', DocumentAttachment::KIND_DIGITAL_COPY))
            ->whereNull('superseded_at')->whereNotNull('signed_file_path')->orderBy('attachment_id')->get()
            ->filter(function (DocumentAttachment $file) use ($signatures, $disk) {
                $given = count($signatures[$file->attachment_id] ?? []);

                return $given > 0 && $file->signed_copy_signatures >= $given && $file->signed_file_path !== $file->file_path
                    && $disk->exists($file->signed_file_path);
            })
            ->values();

        return ['main' => (bool) $main, 'files' => $files];
    }

    /** Every file a document's records still point at */
    private static function pathsInUse(int $documentId): array
    {
        $document = Document::find($documentId);

        return array_values(array_filter(array_merge(
            [$document?->attachment_path, $document?->signed_file_path],
            DocumentRevision::where('document_id', $documentId)->get(['file_path', 'signed_file_path'])->flatMap(fn ($r) => [$r->file_path, $r->signed_file_path])->all(),
            DocumentAttachment::where('document_id', $documentId)->get(['file_path', 'signed_file_path'])->flatMap(fn ($a) => [$a->file_path, $a->signed_file_path])->all(),
        )));
    }

    /** "scan.jpg" whose signed copy is a PDF → "scan.pdf"; same kind of file: the name as it is */
    private static function renamedFor(?string $name, string $path): ?string
    {
        $extension = strtolower(pathinfo($path, PATHINFO_EXTENSION));
        if (!$name || $extension === '' || strtolower(pathinfo($name, PATHINFO_EXTENSION)) === $extension) {
            return $name;
        }

        return pathinfo($name, PATHINFO_FILENAME) . '.' . $extension;
    }

    /** "a", "a and b", "a, b and c" */
    private static function listWords(array $items): string
    {
        $last = array_pop($items);

        return $items === [] ? (string) $last : implode(', ', $items) . ' and ' . $last;
    }
}
