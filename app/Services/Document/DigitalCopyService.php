<?php

namespace App\Services\Document;

use App\Contracts\AuditTrailServiceInterface;
use App\Exceptions\DigitalCopyPageExistsException;
use App\Models\Document;
use App\Models\DocumentAttachment;
use App\Models\DocumentDigitalCopyPage;
use App\Models\User;
use Illuminate\Auth\Access\AuthorizationException;
use Illuminate\Database\Eloquent\Builder;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Storage;
use Illuminate\Support\Str;
use Illuminate\Validation\ValidationException;
use InvalidArgumentException;

/**
 * Digital copies of scanned files. Text read with Area OCR is checked by the person, then saved into the document
 * ("Save to document") instead of being downloaded as a Word file and uploaded again. Each scanned file has ONE copy:
 * the main file (source null) and every scanned supporting file (source = that file), built from that file's pages:
 * the pages are scanned one at a time and each save adds that page to the same Word file. Saving a page that is
 * already in the copy asks first: add the text below what is saved (a page scanned in parts) or replace it. New pages
 * go in page-number order; the order can be changed (move up / down) and a page can be removed on the Digital Copy
 * card. The Word file is rebuilt on every change and kept as a digital-copy attachment of the document (private,
 * opened and downloaded like its other files: downloads and prints ask for the document PIN). Every change is written
 * to the audit trail. A Word file is already digital, so it has no copy; the browser offers "Save to document" only
 * on scanned pages (a picture: a photo, or a PDF page that is a scan).
 *
 * Who may change it: anyone involved who can open the document (not the Receiving Clerk on an internal document, which
 * is record only for them; CART is refused by the route).
 *
 * Signers may sign a copy on "Sign & Approve" like a supporting file. From its first signature it is locked: no page
 * is added, replaced, moved or removed, so every signature stays on the text that was signed. A supporting file
 * replaced by its corrected version takes its copy with it (DocumentAttachment::booted).
 */
class DigitalCopyService
{
    /** The page is not in the copy yet (if it is, DigitalCopyPageExistsException: the person chooses) */
    public const MODE_NEW = 'new';
    /** The text goes below the page's saved text */
    public const MODE_APPEND = 'append';
    /** The text replaces the page's saved text */
    public const MODE_REPLACE = 'replace';

    public const MODES = [self::MODE_NEW, self::MODE_APPEND, self::MODE_REPLACE];

    /** Files that can be scanned: PDF and photos (a Word file is already digital) */
    private const SCANNABLE_EXTENSIONS = ['pdf', 'png', 'jpg', 'jpeg'];

    public function __construct(
        protected DigitalCopyDocx $docx,
        protected AuditTrailServiceInterface $auditTrail
    ) {}

    /**
     * The file a copy is made from: null for the main file, or one of the document's own current supporting files of
     * a type that can be scanned
     */
    public function sourceFor(Document $document, mixed $attachmentId): ?DocumentAttachment
    {
        if ($attachmentId === null || $attachmentId === '') {
            if (strtolower(pathinfo((string) $document->attachment_path, PATHINFO_EXTENSION)) === 'docx') {
                throw ValidationException::withMessages(['digital_copy' => 'A Word file is already digital: it has no digital copy.']);
            }

            return null;
        }

        $source = ctype_digit((string) $attachmentId)
            ? DocumentAttachment::where('document_id', $document->document_id)->find((int) $attachmentId)
            : null;
        if (!$source || $source->kind !== null || $source->isSuperseded()) {
            throw ValidationException::withMessages(['digital_copy' => 'That file is not part of this document. Reload the page and try again.']);
        }
        if (!in_array(strtolower(pathinfo((string) $source->file_path, PATHINFO_EXTENSION)), self::SCANNABLE_EXTENSIONS, true)) {
            throw ValidationException::withMessages(['digital_copy' => "{$source->file_name} is a Word file, already digital: it has no digital copy."]);
        }

        return $source;
    }

    /**
     * @return array{attachment_id: int, pages: list<int>, outcome: 'added'|'appended'|'replaced', replaced: bool}
     *
     * @throws DigitalCopyPageExistsException  MODE_NEW on a page that is already in the copy
     */
    public function savePage(Document $document, int $pageNumber, string $text, User $actor, string $mode = self::MODE_NEW, ?string $ipAddress = null, ?DocumentAttachment $source = null): array
    {
        $this->authorize($document, $actor);
        if (!in_array($mode, self::MODES, true)) {
            throw new InvalidArgumentException("Unknown save mode: {$mode}");
        }

        $oldPath = null;
        $result = DB::transaction(function () use ($document, $pageNumber, $text, $actor, $mode, $source, &$oldPath) {
            $this->ensureUnsigned($document, $source);
            $page = $this->pagesOf($document, $source)->where('page_number', $pageNumber)->first();

            if ($page && $mode === self::MODE_NEW) {
                throw new DigitalCopyPageExistsException($pageNumber);
            }

            if ($page) {
                $outcome = $mode === self::MODE_APPEND ? 'appended' : 'replaced';
                $page->update([
                    'text'     => $mode === self::MODE_APPEND ? rtrim($page->text) . "\n\n" . $text : $text,
                    'saved_by' => $actor->id,
                ]);
            } else {
                $outcome = 'added';
                DocumentDigitalCopyPage::create([
                    'document_id'          => $document->document_id,
                    'source_attachment_id' => $source?->attachment_id,
                    'page_number'          => $pageNumber,
                    'position'             => $this->openPositionFor($document, $source, $pageNumber),
                    'text'                 => $text,
                    'saved_by'             => $actor->id,
                ]);
            }

            $attachment = $this->rebuild($document, $source, $actor, $oldPath);

            return [
                'attachment_id' => (int) $attachment->attachment_id,
                'pages'         => $this->pageOrder($document, $source),
                'outcome'       => $outcome,
                'replaced'      => $outcome === 'replaced',
            ];
        });

        $this->deleteOldFile($oldPath);

        $copy = self::copyLabel($source);
        $this->log($document, $actor, $ipAddress, match ($result['outcome']) {
            'added'    => "Page {$pageNumber} was added to {$copy} from the scanned document.",
            'appended' => "More text from page {$pageNumber} was added below its saved text in {$copy}.",
            'replaced' => "Page {$pageNumber} of {$copy} was replaced from the scanned document.",
        } . ' Pages in the copy: ' . self::pageList($result['pages']) . '.');

        return $result;
    }

    /**
     * Moves a page one place up or down in the copy (nothing changes at the top / bottom).
     *
     * @return array{attachment_id: int, pages: list<int>, moved: bool}
     */
    public function movePage(Document $document, int $pageNumber, string $direction, User $actor, ?string $ipAddress = null, ?DocumentAttachment $source = null): array
    {
        $this->authorize($document, $actor);
        if (!in_array($direction, ['up', 'down'], true)) {
            throw new InvalidArgumentException("Unknown direction: {$direction}");
        }

        $oldPath = null;
        $result = DB::transaction(function () use ($document, $pageNumber, $direction, $actor, $source, &$oldPath) {
            $this->ensureUnsigned($document, $source);
            $pages = $this->pagesOf($document, $source)->get()->values();
            $index = $pages->search(fn (DocumentDigitalCopyPage $page) => $page->page_number === $pageNumber);
            if ($index === false) {
                abort(404, "Page {$pageNumber} is not in the digital copy.");
            }

            $target = $direction === 'up' ? $index - 1 : $index + 1;
            if ($target < 0 || $target >= $pages->count()) {
                return ['attachment_id' => (int) $this->attachmentOf($document, $source)?->attachment_id, 'pages' => $this->pageOrder($document, $source), 'moved' => false];
            }

            $order = $pages->all();
            [$order[$index], $order[$target]] = [$order[$target], $order[$index]];
            $this->renumber($order);
            $attachment = $this->rebuild($document, $source, $actor, $oldPath);

            return ['attachment_id' => (int) $attachment->attachment_id, 'pages' => $this->pageOrder($document, $source), 'moved' => true];
        });

        $this->deleteOldFile($oldPath);

        if ($result['moved']) {
            $this->log($document, $actor, $ipAddress, "Page {$pageNumber} was moved {$direction} in " . self::copyLabel($source) . '. '
                . 'Order of the pages: ' . implode(', ', $result['pages']) . '.');
        }

        return $result;
    }

    /**
     * Takes a page out of the copy. When no page is left, the digital copy itself is removed.
     *
     * @return array{attachment_id: ?int, pages: list<int>}
     */
    public function removePage(Document $document, int $pageNumber, User $actor, ?string $ipAddress = null, ?DocumentAttachment $source = null): array
    {
        $this->authorize($document, $actor);

        $oldPath = null;
        $result = DB::transaction(function () use ($document, $pageNumber, $actor, $source, &$oldPath) {
            $this->ensureUnsigned($document, $source);
            $page = $this->pagesOf($document, $source)->where('page_number', $pageNumber)->first();
            if (!$page) {
                abort(404, "Page {$pageNumber} is not in the digital copy.");
            }
            $page->delete();

            $remaining = $this->pagesOf($document, $source)->get()->all();
            if ($remaining === []) {
                $attachment = $this->attachmentOf($document, $source);
                $oldPath = $attachment?->file_path;
                $attachment?->delete();

                return ['attachment_id' => null, 'pages' => []];
            }

            $this->renumber($remaining);
            $attachment = $this->rebuild($document, $source, $actor, $oldPath);

            return ['attachment_id' => (int) $attachment->attachment_id, 'pages' => $this->pageOrder($document, $source)];
        });

        $this->deleteOldFile($oldPath);

        $copy = self::copyLabel($source);
        $this->log($document, $actor, $ipAddress, $result['pages'] === []
            ? "Page {$pageNumber} was removed from {$copy}; no page was left, so the digital copy was removed."
            : "Page {$pageNumber} was removed from {$copy}. Pages in the copy: " . self::pageList($result['pages']) . '.');

        return $result;
    }

    /**
     * For the document page: one copy (the main file's by default) with its pages in their order and the first words
     * of each, who saved last and when, and whether it is signed (null: no such copy yet).
     *
     * @return array{attachment_id: int, source_attachment_id: ?int, source_name: ?string, signed: bool, pages: list<int>, items: list<array{page: int, preview: string}>, updated_at: ?string, updated_by: ?string}|null
     */
    public function present(Document $document, ?DocumentAttachment $source = null): ?array
    {
        $attachment = $this->copyQuery($document, $source)->with('user')->first();

        return $attachment ? $this->presentCopy($document, $attachment, $source) : null;
    }

    /**
     * Every current copy of the document: the main file's first, then the supporting files' (in upload order)
     *
     * @return list<array{attachment_id: int, source_attachment_id: ?int, source_name: ?string, signed: bool, pages: list<int>, items: list<array{page: int, preview: string}>, updated_at: ?string, updated_by: ?string}>
     */
    public function presentAll(Document $document): array
    {
        $copies = DocumentAttachment::with('user')
            ->where('document_id', $document->document_id)
            ->where('kind', DocumentAttachment::KIND_DIGITAL_COPY)
            ->whereNull('superseded_at')
            ->get();
        $sources = DocumentAttachment::where('document_id', $document->document_id)
            ->whereIn('attachment_id', $copies->pluck('source_attachment_id')->filter())
            ->get()
            ->keyBy('attachment_id');

        return $copies
            ->sortBy(fn (DocumentAttachment $copy) => [$copy->source_attachment_id ? 1 : 0, (int) $copy->source_attachment_id])
            ->map(fn (DocumentAttachment $copy) => $this->presentCopy($document, $copy, $copy->source_attachment_id ? $sources->get($copy->source_attachment_id) : null))
            ->values()
            ->all();
    }

    private function presentCopy(Document $document, DocumentAttachment $attachment, ?DocumentAttachment $source): array
    {
        $pages = $this->pagesOf($document, $source)->get(['page_number', 'text']);

        return [
            'attachment_id'        => (int) $attachment->attachment_id,
            // The file it was made from (null: the main file)
            'source_attachment_id' => $source ? (int) $source->attachment_id : null,
            'source_name'          => $source?->file_name,
            // Signed: locked (no more pages saved, moved or removed)
            'signed'               => $this->carriesSignature($attachment),
            'pages'                => $pages->map(fn ($page) => (int) $page->page_number)->values()->all(),
            'items'                => $pages->map(fn ($page) => [
                'page'    => (int) $page->page_number,
                'preview' => Str::limit(trim((string) preg_replace('/\s+/u', ' ', $page->text)), 90, '…'),
            ])->values()->all(),
            'updated_at'           => $attachment->updated_at?->toIso8601String(),
            'updated_by'           => $attachment->user?->name,
        ];
    }

    /** The copy carries a signature: it can no longer change */
    public function isSigned(Document $document, ?DocumentAttachment $source = null): bool
    {
        $attachment = $this->attachmentOf($document, $source);

        return $attachment !== null && $this->carriesSignature($attachment);
    }

    private function carriesSignature(DocumentAttachment $attachment): bool
    {
        return DB::table('document_attachment_signatures')->where('attachment_id', $attachment->attachment_id)->exists();
    }

    /** Refuses a change to a signed copy (the row is locked, so a signature given meanwhile is seen) */
    private function ensureUnsigned(Document $document, ?DocumentAttachment $source): void
    {
        $attachment = $this->copyQuery($document, $source)->lockForUpdate()->first();

        if ($attachment && $this->carriesSignature($attachment)) {
            throw ValidationException::withMessages([
                'digital_copy' => 'The digital copy has been signed, so it can no longer be changed.',
            ]);
        }
    }

    private function authorize(Document $document, User $actor): void
    {
        if (!$document->contentsVisibleTo($actor) || $document->isRecordOnlyFor($actor)) {
            throw new AuthorizationException('Only the people handling this document can change its digital copy.');
        }
    }

    /** The copy's pages, in their order */
    private function pagesOf(Document $document, ?DocumentAttachment $source)
    {
        return DocumentDigitalCopyPage::where('document_id', $document->document_id)
            ->when($source, fn ($query) => $query->where('source_attachment_id', $source->attachment_id), fn ($query) => $query->whereNull('source_attachment_id'))
            ->orderBy('position')
            ->orderBy('page_number');
    }

    /** @return list<int> page numbers in the copy's order */
    private function pageOrder(Document $document, ?DocumentAttachment $source): array
    {
        return $this->pagesOf($document, $source)->pluck('page_number')->map(fn ($page) => (int) $page)->values()->all();
    }

    private function copyQuery(Document $document, ?DocumentAttachment $source): Builder
    {
        return DocumentAttachment::where('document_id', $document->document_id)
            ->where('kind', DocumentAttachment::KIND_DIGITAL_COPY)
            ->whereNull('superseded_at')
            ->when($source, fn ($query) => $query->where('source_attachment_id', $source->attachment_id), fn ($query) => $query->whereNull('source_attachment_id'));
    }

    private function attachmentOf(Document $document, ?DocumentAttachment $source): ?DocumentAttachment
    {
        return $this->copyQuery($document, $source)->first();
    }

    /**
     * Where a new page goes: right after the page with the closest lower page number (page 3 follows page 2, even if
     * pages were moved), or first when there is none. The pages after it move down one place.
     */
    private function openPositionFor(Document $document, ?DocumentAttachment $source, int $pageNumber): int
    {
        $pages = $this->pagesOf($document, $source)->get()->all();
        $this->renumber($pages);

        $previous = collect($pages)->filter(fn (DocumentDigitalCopyPage $page) => $page->page_number < $pageNumber)->sortByDesc('page_number')->first();
        $position = $previous ? $previous->position + 1 : 1;

        $this->pagesOf($document, $source)->where('position', '>=', $position)->increment('position');

        return $position;
    }

    /**
     * Positions 1..n in the given order
     *
     * @param  list<DocumentDigitalCopyPage>  $pages
     */
    private function renumber(array $pages): void
    {
        foreach (array_values($pages) as $index => $page) {
            if ($page->position !== $index + 1) {
                $page->update(['position' => $index + 1]);
            }
        }
    }

    /**
     * Writes the Word file again from the pages (in their order) and points the digital-copy attachment at it. The
     * previous file's path is handed back to be deleted once the transaction has committed.
     */
    private function rebuild(Document $document, ?DocumentAttachment $source, User $actor, ?string &$oldPath): DocumentAttachment
    {
        $disk = Storage::disk(Document::FILE_DISK);
        $pages = $this->pagesOf($document, $source)->get(['page_number', 'text']);
        $bytes = $this->docx->build(
            $source
                ? "{$document->reference_number} — {$source->file_name} (Digital copy)"
                : "{$document->reference_number} — {$document->title} (Digital copy)",
            ($source
                ? "Digital copy made in TrackNGo from the scanned pages of {$source->file_name} (Area OCR, checked before saving). "
                : 'Digital copy made in TrackNGo from the scanned pages (Area OCR, checked before saving). ')
                . 'The uploaded file remains the official document.',
            $pages->pluck('text')->all(),
        );

        $path = 'digital-copies/' . Str::slug((string) $document->reference_number)
            . ($source ? '-' . Str::slug(pathinfo((string) $source->file_name, PATHINFO_FILENAME)) : '')
            . '-' . Str::random(10) . '.docx';
        $disk->put($path, $bytes);

        $pageNumbers = $pages->pluck('page_number')->all();
        $attachment = $this->attachmentOf($document, $source);
        $oldPath = $attachment?->file_path;
        $pagesText = 'page' . (count($pageNumbers) === 1 ? ' ' : 's ') . self::pageList($pageNumbers);
        $values = [
            'user_id'              => $actor->id,
            'file_name'            => $source
                ? pathinfo((string) $source->file_name, PATHINFO_FILENAME) . ' - Digital copy.docx'
                : "{$document->reference_number} - Digital copy.docx",
            'file_path'            => $path,
            'file_size'            => strlen($bytes),
            'file_type'            => 'docx',
            'reason'               => $source
                ? "Digital copy (Word) of {$source->file_name}, {$pagesText}"
                : "Digital copy (Word) of the scanned document, {$pagesText}",
            'kind'                 => DocumentAttachment::KIND_DIGITAL_COPY,
            'source_attachment_id' => $source?->attachment_id,
        ];

        return $attachment
            ? tap($attachment)->update($values)
            : DocumentAttachment::create($values + ['document_id' => $document->document_id]);
    }

    /** "the digital copy (Word)", or "the digital copy of budget.pdf (Word)" for a supporting file's */
    private static function copyLabel(?DocumentAttachment $source): string
    {
        return $source ? "the digital copy of {$source->file_name} (Word)" : 'the digital copy (Word)';
    }

    /** The replaced Word file (each rebuild has a new name) */
    private function deleteOldFile(?string $oldPath): void
    {
        if ($oldPath) {
            Storage::disk(Document::FILE_DISK)->delete($oldPath);
        }
    }

    private function log(Document $document, User $actor, ?string $ipAddress, string $description): void
    {
        $this->auditTrail->logDocumentAction(
            document: $document,
            action: 'Digital Copy',
            description: $description,
            actor: $actor,
            ipAddress: $ipAddress
        );
    }

    /** "1, 2, 5" — or "1–4, 7" for runs of pages */
    private static function pageList(array $pages): string
    {
        $pages = array_map('intval', $pages);
        sort($pages);
        $parts = [];
        $start = $prev = null;
        foreach ($pages as $page) {
            if ($start === null) {
                $start = $prev = $page;
            } elseif ($page === $prev + 1) {
                $prev = $page;
            } else {
                $parts[] = $start === $prev ? (string) $start : "{$start}–{$prev}";
                $start = $prev = $page;
            }
        }
        if ($start !== null) {
            $parts[] = $start === $prev ? (string) $start : "{$start}–{$prev}";
        }

        return implode(', ', $parts);
    }
}
