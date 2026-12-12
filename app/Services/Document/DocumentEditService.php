<?php

namespace App\Services\Document;

use App\Contracts\AuditTrailServiceInterface;
use App\Models\Document;
use App\Models\DocumentAttachment;
use App\Models\DocumentComment;
use App\Models\DocumentFileDraft;
use App\Models\DocumentRevision;
use App\Models\User;
use Illuminate\Auth\Access\AuthorizationException;
use Illuminate\Http\UploadedFile;
use Illuminate\Support\Collection;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Gate;
use Illuminate\Support\Facades\Storage;
use Illuminate\Support\Str;
use Illuminate\Validation\ValidationException;

/**
 * Editing a returned document in the system instead of uploading a corrected file.
 *
 * Only while the document is returned to them, and only the files they uploaded themselves: the uploader types into a
 * Word file, or replaces text / adds text / whites out on a PDF or photo (built in the browser, see
 * resources/js/lib/pdf-edit.ts and docx-edit.ts). Each save is a private draft only its author can open. Resubmitting
 * turns every draft into the new version of its file: the main document becomes the next version (signatures are given
 * again), an edited supporting file replaces the old one in the list and the old one is kept as its earlier version.
 * Where the file changed is kept with the new version so the system highlights it; the files themselves stay clean, so
 * a downloaded or printed copy shows no highlight.
 *
 * The returner's anchored comments guide the edit: the uploader marks each one Fixed, and its author can reopen it.
 */
class DocumentEditService
{
    /** PDF and photos: replace / add text, white-out; Word: typing in the document */
    public const EDITABLE_EXTENSIONS = ['pdf', 'docx', 'png', 'jpg', 'jpeg'];

    public function __construct(
        protected DocumentRevisionService $revisions,
        protected AuditTrailServiceInterface $auditTrail
    ) {}

    /**
     * The files this person may edit now: only while the document is returned to them, only files they uploaded, and,
     * when it was returned for content correction, only the files the returner annotated
     *
     * @return list<array{target: string, name: string, type: string, attachment_id: ?int}>
     */
    public function editableFiles(Document $document, User $user): array
    {
        if (!$this->isReturnedTo($document, $user)) {
            return [];
        }

        $files = [];
        if ($this->mayEditMain($document, $user)) {
            $files[] = [
                'target'        => 'main',
                'name'          => $this->mainFileName($document),
                'type'          => self::extension((string) $document->attachment_path),
                'attachment_id' => null,
            ];
        }
        foreach ($this->currentAttachments($document) as $attachment) {
            if ($this->mayEditAttachment($document, $attachment, $user)) {
                $files[] = [
                    'target'        => (string) $attachment->attachment_id,
                    'name'          => $attachment->file_name,
                    'type'          => self::extension($attachment->file_path),
                    'attachment_id' => (int) $attachment->attachment_id,
                ];
            }
        }

        return $files;
    }

    /**
     * The person's own drafts on this document (for the editor and the Resubmit button)
     *
     * @return Collection<int, DocumentFileDraft>
     */
    public function draftsFor(Document $document, User $user): Collection
    {
        return DocumentFileDraft::where('document_id', $document->document_id)->where('user_id', $user->id)->orderBy('id')->get();
    }

    /**
     * Save (or save again) the edited file as a private draft. $target: 'main' or a supporting file's id.
     * $operations are the edits (kept so the draft can be opened and edited further, always applied to the original
     * file); $changes say where the file changed (highlighted after resubmitting).
     */
    public function saveDraft(Document $document, string $target, UploadedFile $file, array $operations, array $changes, ?string $ocrText, User $user): DocumentFileDraft
    {
        [$attachment, $basePath] = $this->resolveTarget($document, $target, $user);

        $extension = self::extension($basePath);
        if (self::sameType(self::extension($file->getClientOriginalName()), $extension) === false || !$this->contentMatches($file, $extension)) {
            throw ValidationException::withMessages(['file' => 'The edited file must stay a ' . strtoupper($extension === 'jpeg' ? 'jpg' : $extension) . ' file. Reload the page and edit it again.']);
        }

        $path = $file->storeAs('drafts', Str::random(40) . '.' . $extension, Document::FILE_DISK);
        $oldPath = null;

        try {
            $draft = DB::transaction(function () use ($document, $attachment, $basePath, $path, $operations, $changes, $ocrText, $user, &$oldPath) {
                $existing = $this->draftQuery($document, $attachment?->attachment_id)->where('user_id', $user->id)->lockForUpdate()->first();
                $oldPath = $existing?->file_path;
                $values = [
                    'base_path'  => $basePath,
                    'file_path'  => $path,
                    'operations' => $operations,
                    'changes'    => $changes,
                    'ocr_text'   => $ocrText !== null && trim($ocrText) !== '' ? trim($ocrText) : null,
                ];

                return $existing
                    ? tap($existing)->update($values)
                    : DocumentFileDraft::create($values + [
                        'document_id'   => $document->document_id,
                        'user_id'       => $user->id,
                        'attachment_id' => $attachment?->attachment_id,
                    ]);
            });
        } catch (\Throwable $e) {
            Storage::disk(Document::FILE_DISK)->delete($path);
            throw $e;
        }

        if ($oldPath && $oldPath !== $path) {
            Storage::disk(Document::FILE_DISK)->delete($oldPath);
        }

        return $draft;
    }

    /** Throw the draft away (the file stays as it was) */
    public function discardDraft(Document $document, string $target, User $user): void
    {
        $attachmentId = $target === 'main' ? null : (int) $target;
        $draft = $this->draftQuery($document, $attachmentId)->where('user_id', $user->id)->first();
        if (!$draft) {
            abort(404, 'There is no draft of this file.');
        }

        $path = $draft->file_path;
        $draft->delete();
        Storage::disk(Document::FILE_DISK)->delete($path);
    }

    public function hasDrafts(Document $document, User $user): bool
    {
        return DocumentFileDraft::where('document_id', $document->document_id)->where('user_id', $user->id)->exists();
    }

    public function hasMainDraft(Document $document, User $user): bool
    {
        return $this->hasDraftFor($document, null, $user);
    }

    /** A draft of this file (null: the main document) */
    public function hasDraftFor(Document $document, ?int $attachmentId, User $user): bool
    {
        return $this->draftQuery($document, $attachmentId)->where('user_id', $user->id)->exists();
    }

    /**
     * Resubmitting (inside its transaction): every draft of this person becomes the new version of its file.
     *
     * @return array{names: list<string>, paths: list<string>, revision: ?DocumentRevision}
     */
    public function applyDrafts(Document $document, User $actor, string $reason, ?string $ipAddress = null): array
    {
        $drafts = $this->draftsFor($document, $actor);
        $names = [];
        $paths = [];
        $revision = null;
        $draftFiles = [];
        $disk = Storage::disk(Document::FILE_DISK);

        foreach ($drafts as $draft) {
            $target = $draft->attachment_id ? (string) $draft->attachment_id : 'main';
            [$attachment, $basePath] = $this->resolveTarget($document->refresh(), $target, $actor);
            if ($basePath !== $draft->base_path || !$disk->exists($draft->file_path)) {
                $name = $attachment?->file_name ?? 'The main document';
                throw ValidationException::withMessages([
                    'drafts' => "{$name} changed after you edited it. Discard that draft and edit the current file again.",
                ]);
            }

            if (!$attachment) {
                $revision = $this->revisions->createFromStoredFile(
                    $document, $draft->file_path, $this->mainFileName($document), $draft->changes ?? [], $reason, $actor, $ipAddress, $draft->ocr_text
                );
                $paths[] = $revision->file_path;
                $names[] = "Version {$revision->version_number}: {$revision->file_name} (edited in the system)";
            } else {
                $path = 'attachments/' . Str::random(40) . '.' . self::extension($draft->file_path);
                $disk->copy($draft->file_path, $path);
                $paths[] = $path;

                $edited = DocumentAttachment::create([
                    'document_id'            => $document->document_id,
                    'user_id'                => $actor->id,
                    'file_name'              => $attachment->file_name,
                    'file_path'              => $path,
                    'file_size'              => $disk->size($path) ?: null,
                    'file_type'              => mb_substr((string) $disk->mimeType($path), 0, 100) ?: $attachment->file_type,
                    // The text read from the edited file (none: the earlier version's still describes it best)
                    'ocr_text'               => $draft->ocr_text ?? $attachment->ocr_text,
                    'reason'                 => mb_substr($reason, 0, 255),
                    'previous_attachment_id' => $attachment->attachment_id,
                    'version_number'         => (int) $attachment->version_number + 1,
                    'changes'                => $draft->changes ?? [],
                ]);
                $attachment->update(['superseded_at' => now()]);
                $names[] = "{$attachment->file_name} (edited in the system, version {$edited->version_number})";
            }

            $draftFiles[] = $draft->file_path;
            $draft->delete();
        }

        if ($draftFiles !== []) {
            DB::afterCommit(fn () => $disk->delete($draftFiles));
        }

        return ['names' => $names, 'paths' => $paths, 'revision' => $revision];
    }

    /**
     * Anchored comment marked Fixed by the uploader (the person the document goes back to for corrections)
     */
    public function markFixed(Document $document, DocumentComment $comment, User $actor, ?string $ipAddress = null): DocumentComment
    {
        $this->ensureCommentOf($document, $comment);
        $uploader = app(DocumentWorkflowService::class)->uploaderFor($document);
        if (!$uploader || (int) $uploader->id !== (int) $actor->id) {
            throw new AuthorizationException('Only the person who uploaded the document marks comments as fixed.');
        }
        if ($comment->fixed_at) {
            return $comment;
        }

        $comment->update(['fixed_at' => now(), 'fixed_by' => $actor->id]);
        $this->auditTrail->logDocumentAction(
            document: $document,
            action: 'Comment Fixed',
            description: "{$actor->name} marked the comment of " . ($comment->user?->name ?? 'a reviewer')
                . ' on "' . mb_strimwidth((string) $comment->quoted_text, 0, 40, '...') . '" as fixed.',
            actor: $actor,
            ipAddress: $ipAddress
        );

        return $comment;
    }

    /** A comment marked Fixed is opened again by its author (not really fixed), or by whoever marked it */
    public function reopen(Document $document, DocumentComment $comment, User $actor, ?string $ipAddress = null): DocumentComment
    {
        $this->ensureCommentOf($document, $comment);
        if ((int) $comment->user_id !== (int) $actor->id && (int) $comment->fixed_by !== (int) $actor->id) {
            throw new AuthorizationException('Only the person who wrote the comment can reopen it.');
        }
        if (!$comment->fixed_at) {
            return $comment;
        }

        $comment->update(['fixed_at' => null, 'fixed_by' => null]);
        $this->auditTrail->logDocumentAction(
            document: $document,
            action: 'Comment Reopened',
            description: "{$actor->name} reopened the comment on \"" . mb_strimwidth((string) $comment->quoted_text, 0, 40, '...') . '": it still needs fixing.',
            actor: $actor,
            ipAddress: $ipAddress
        );

        return $comment;
    }

    /** The main document's own name (current version), for the editor and the new version */
    public function mainFileName(Document $document): string
    {
        $name = DocumentRevision::where('document_id', $document->document_id)->orderByDesc('version_number')->value('file_name');

        return $name ?: basename((string) $document->attachment_path);
    }

    /**
     * The file a target means, checked: [the supporting file (null: main document), the path of its current file]
     *
     * @return array{0: ?DocumentAttachment, 1: string}
     */
    private function resolveTarget(Document $document, string $target, User $user): array
    {
        if ($target === 'main') {
            if (!$this->mayEditMain($document, $user)) {
                throw new AuthorizationException($this->isReturnedTo($document, $user) && !$document->mayCorrect('main')
                    ? 'The main document was not annotated, so it stays as it is. Only the annotated files can be edited.'
                    : 'Only the person who uploaded this document can edit it, while it is returned to them.');
            }

            return [null, (string) $document->attachment_path];
        }

        $attachment = ctype_digit($target)
            ? DocumentAttachment::where('document_id', $document->document_id)->find((int) $target)
            : null;
        if (!$attachment) {
            abort(404, 'That file is not part of this document.');
        }
        if (!$this->mayEditAttachment($document, $attachment, $user)) {
            throw new AuthorizationException($this->isReturnedTo($document, $user) && !$document->mayCorrect((int) $attachment->attachment_id)
                ? 'This file was not annotated, so it stays as it is. Only the annotated files can be edited.'
                : 'Only the person who uploaded this file can edit it, while the document is returned to them.');
        }

        return [$attachment, (string) $attachment->file_path];
    }

    /** Returned to this person (they hold it for correction), with files in the system and contents they may open */
    private function isReturnedTo(Document $document, User $user): bool
    {
        return strtolower((string) $document->status) === 'returned'
            && !$document->is_physical
            && $document->isHeldBy($user)
            && $document->contentsVisibleTo($user);
    }

    /** The main document: its uploader (DocumentPolicy::createRevision) while it is returned to them */
    private function mayEditMain(Document $document, User $user): bool
    {
        return $this->isReturnedTo($document, $user)
            && $document->attachment_path
            && in_array(self::extension((string) $document->attachment_path), self::EDITABLE_EXTENSIONS, true)
            && Gate::forUser($user)->allows('createRevision', $document);
    }

    /** A supporting file this person may edit in the system now (see mayChangeAttachment), of a type the editor handles */
    private function mayEditAttachment(Document $document, DocumentAttachment $attachment, User $user): bool
    {
        return in_array(self::extension($attachment->file_path), self::EDITABLE_EXTENSIONS, true)
            && $this->mayChangeAttachment($document, $attachment, $user);
    }

    /**
     * A supporting file may be changed (edited, or a corrected file sent in its place) by the person who uploaded it
     * (or whoever holds the document in place of an uploader whose account was deactivated), while the document is
     * returned to them, and only when it is one of the files sent back (Document::mayCorrect: the annotated ones);
     * never an earlier version or the digital copy
     */
    public function mayChangeAttachment(Document $document, DocumentAttachment $attachment, User $user): bool
    {
        if (!$this->isReturnedTo($document, $user) || $attachment->kind !== null || $attachment->isSuperseded()
            || (int) $attachment->document_id !== (int) $document->document_id
            || !$document->mayCorrect((int) $attachment->attachment_id)) {
            return false;
        }
        if ((int) $attachment->user_id === (int) $user->id) {
            return true;
        }
        $owner = User::find($attachment->user_id);

        return !$owner || !$owner->is_active;
    }

    /**
     * Returned for content correction: the files sent back (the ones the returner annotated), each with whether this
     * person may change it. Null when the return does not limit the files.
     *
     * @return list<array{target: string, attachment_id: ?int, name: string, is_main: bool, can_change: bool}>|null
     */
    public function correctionFiles(Document $document, User $user): ?array
    {
        $targets = $document->return_type === Document::RETURN_CONTENT ? $document->correctableFiles() : null;
        if ($targets === null) {
            return null;
        }

        $attachments = DocumentAttachment::where('document_id', $document->document_id)
            ->whereIn('attachment_id', array_filter($targets, 'is_int'))
            ->get()
            ->keyBy('attachment_id');
        $files = [];
        foreach ($targets as $target) {
            if ($target === 'main') {
                $files[] = [
                    'target'        => 'main',
                    'attachment_id' => null,
                    'name'          => $this->mainFileName($document),
                    'is_main'       => true,
                    'can_change'    => $this->isReturnedTo($document, $user) && Gate::forUser($user)->allows('createRevision', $document),
                ];
            } elseif ($attachment = $attachments->get($target)) {
                $files[] = [
                    'target'        => (string) $target,
                    'attachment_id' => (int) $target,
                    'name'          => $attachment->file_name,
                    'is_main'       => false,
                    'can_change'    => $this->mayChangeAttachment($document, $attachment, $user),
                ];
            }
        }

        return $files;
    }

    /** @return Collection<int, DocumentAttachment> */
    private function currentAttachments(Document $document): Collection
    {
        return DocumentAttachment::where('document_id', $document->document_id)
            ->whereNull('kind')
            ->whereNull('superseded_at')
            ->orderBy('created_at')
            ->get();
    }

    private function draftQuery(Document $document, ?int $attachmentId)
    {
        $query = DocumentFileDraft::where('document_id', $document->document_id);

        return $attachmentId ? $query->where('attachment_id', $attachmentId) : $query->whereNull('attachment_id');
    }

    private function ensureCommentOf(Document $document, DocumentComment $comment): void
    {
        if ((int) $comment->document_id !== (int) $document->document_id || !$comment->is_anchored) {
            abort(404, 'That anchored comment is not on this document.');
        }
    }

    /** The uploaded content really is the file type it claims (a PDF, a Word file, a PNG / JPEG picture) */
    private function contentMatches(UploadedFile $file, string $extension): bool
    {
        $handle = fopen($file->getRealPath(), 'rb');
        $head = $handle ? (string) fread($handle, 8) : '';
        if ($handle) {
            fclose($handle);
        }

        return match ($extension) {
            'pdf'         => str_starts_with($head, '%PDF-'),
            'docx'        => str_starts_with($head, "PK\x03\x04"),
            'png'         => str_starts_with($head, "\x89PNG"),
            'jpg', 'jpeg' => str_starts_with($head, "\xFF\xD8\xFF"),
            default       => false,
        };
    }

    private static function extension(string $path): string
    {
        return strtolower(pathinfo($path, PATHINFO_EXTENSION));
    }

    private static function sameType(string $a, string $b): bool
    {
        $normal = fn (string $ext) => $ext === 'jpeg' ? 'jpg' : $ext;

        return $normal($a) === $normal($b);
    }
}
