<?php

namespace App\Services\Document;

use App\Contracts\AuditTrailServiceInterface;
use App\Models\DigitalSignature;
use App\Models\Document;
use App\Models\DocumentAttachment;
use App\Models\DocumentComment;
use App\Models\DocumentFileDraft;
use App\Models\DocumentRevision;
use App\Models\DocumentSignatory;
use App\Models\User;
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
                // The signatures given on earlier versions (the signatories hold only those on the current one);
                // their links to supporting files go with them
                $inUse = DocumentSignatory::where('document_id', $id)->whereNotNull('signature_id')->pluck('signature_id');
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
                DocumentAttachment::whereIn('attachment_id', $oldIds)->delete();
            }

            foreach ($drafts as $draft) {
                $paths[] = $draft->file_path;
            }
            DocumentFileDraft::whereIn('id', $drafts->pluck('id'))->delete();

            // Never a file the document still uses (a path shared by an old and a kept record stays)
            $fresh = Document::find($id);
            $kept = array_merge(
                [$fresh?->attachment_path, $fresh?->signed_file_path],
                DocumentRevision::where('document_id', $id)->get(['file_path', 'signed_file_path'])->flatMap(fn ($r) => [$r->file_path, $r->signed_file_path])->all(),
                DocumentAttachment::where('document_id', $id)->get(['file_path', 'signed_file_path'])->flatMap(fn ($a) => [$a->file_path, $a->signed_file_path])->all(),
            );
            $paths = array_values(array_diff(array_unique(array_filter($paths)), array_filter($kept)));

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

    /** "a", "a and b", "a, b and c" */
    private static function listWords(array $items): string
    {
        $last = array_pop($items);

        return $items === [] ? (string) $last : implode(', ', $items) . ' and ' . $last;
    }
}
