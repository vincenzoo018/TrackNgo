<?php

namespace App\Services\Document;

use App\Contracts\AuditTrailServiceInterface;
use App\Exceptions\DigitalCopyPageExistsException;
use App\Models\Document;
use App\Models\DocumentAttachment;
use App\Models\DocumentDigitalCopyPage;
use App\Models\User;
use Illuminate\Auth\Access\AuthorizationException;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Storage;
use Illuminate\Support\Str;
use InvalidArgumentException;

/**
 * Digital copy of a scanned document. Text read with Area OCR is checked by the person, then saved into the document
 * ("Save to document") instead of being downloaded as a Word file and uploaded again. There is ONE copy per document,
 * built from the pages of its main file: the pages are scanned one at a time and each save adds that page to the same
 * Word file. Saving a page that is already in the copy asks first: add the text below what is saved (a page scanned in
 * parts) or replace it. New pages go in page-number order; the order can be changed (move up / down) and a page can be
 * removed on the Digital Copy card. The Word file is rebuilt on every change and kept as the document's digital-copy
 * attachment (private, opened and downloaded like its other files: downloads and prints ask for the document PIN).
 * Every change is written to the audit trail.
 *
 * Who may change it: anyone involved who can open the document (not the Receiving Clerk on an internal document, which
 * is record only for them; CART is refused by the route).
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

    public function __construct(
        protected DigitalCopyDocx $docx,
        protected AuditTrailServiceInterface $auditTrail
    ) {}

    /**
     * @return array{attachment_id: int, pages: list<int>, outcome: 'added'|'appended'|'replaced', replaced: bool}
     *
     * @throws DigitalCopyPageExistsException  MODE_NEW on a page that is already in the copy
     */
    public function savePage(Document $document, int $pageNumber, string $text, User $actor, string $mode = self::MODE_NEW, ?string $ipAddress = null): array
    {
        $this->authorize($document, $actor);
        if (!in_array($mode, self::MODES, true)) {
            throw new InvalidArgumentException("Unknown save mode: {$mode}");
        }

        $oldPath = null;
        $result = DB::transaction(function () use ($document, $pageNumber, $text, $actor, $mode, &$oldPath) {
            $page = $this->pagesOf($document)->where('page_number', $pageNumber)->first();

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
                    'document_id' => $document->document_id,
                    'page_number' => $pageNumber,
                    'position'    => $this->openPositionFor($document, $pageNumber),
                    'text'        => $text,
                    'saved_by'    => $actor->id,
                ]);
            }

            $attachment = $this->rebuild($document, $actor, $oldPath);

            return [
                'attachment_id' => (int) $attachment->attachment_id,
                'pages'         => $this->pageOrder($document),
                'outcome'       => $outcome,
                'replaced'      => $outcome === 'replaced',
            ];
        });

        $this->deleteOldFile($oldPath);

        $this->log($document, $actor, $ipAddress, match ($result['outcome']) {
            'added'    => "Page {$pageNumber} was added to the digital copy (Word) from the scanned document.",
            'appended' => "More text from page {$pageNumber} was added below its saved text in the digital copy (Word).",
            'replaced' => "Page {$pageNumber} of the digital copy (Word) was replaced from the scanned document.",
        } . ' Pages in the copy: ' . self::pageList($result['pages']) . '.');

        return $result;
    }

    /**
     * Moves a page one place up or down in the copy (nothing changes at the top / bottom).
     *
     * @return array{attachment_id: int, pages: list<int>, moved: bool}
     */
    public function movePage(Document $document, int $pageNumber, string $direction, User $actor, ?string $ipAddress = null): array
    {
        $this->authorize($document, $actor);
        if (!in_array($direction, ['up', 'down'], true)) {
            throw new InvalidArgumentException("Unknown direction: {$direction}");
        }

        $oldPath = null;
        $result = DB::transaction(function () use ($document, $pageNumber, $direction, $actor, &$oldPath) {
            $pages = $this->pagesOf($document)->get()->values();
            $index = $pages->search(fn (DocumentDigitalCopyPage $page) => $page->page_number === $pageNumber);
            if ($index === false) {
                abort(404, "Page {$pageNumber} is not in the digital copy.");
            }

            $target = $direction === 'up' ? $index - 1 : $index + 1;
            if ($target < 0 || $target >= $pages->count()) {
                return ['attachment_id' => (int) $this->attachmentOf($document)?->attachment_id, 'pages' => $this->pageOrder($document), 'moved' => false];
            }

            $order = $pages->all();
            [$order[$index], $order[$target]] = [$order[$target], $order[$index]];
            $this->renumber($order);
            $attachment = $this->rebuild($document, $actor, $oldPath);

            return ['attachment_id' => (int) $attachment->attachment_id, 'pages' => $this->pageOrder($document), 'moved' => true];
        });

        $this->deleteOldFile($oldPath);

        if ($result['moved']) {
            $this->log($document, $actor, $ipAddress, "Page {$pageNumber} was moved {$direction} in the digital copy (Word). "
                . 'Order of the pages: ' . implode(', ', $result['pages']) . '.');
        }

        return $result;
    }

    /**
     * Takes a page out of the copy. When no page is left, the digital copy itself is removed.
     *
     * @return array{attachment_id: ?int, pages: list<int>}
     */
    public function removePage(Document $document, int $pageNumber, User $actor, ?string $ipAddress = null): array
    {
        $this->authorize($document, $actor);

        $oldPath = null;
        $result = DB::transaction(function () use ($document, $pageNumber, $actor, &$oldPath) {
            $page = $this->pagesOf($document)->where('page_number', $pageNumber)->first();
            if (!$page) {
                abort(404, "Page {$pageNumber} is not in the digital copy.");
            }
            $page->delete();

            $remaining = $this->pagesOf($document)->get()->all();
            if ($remaining === []) {
                $attachment = $this->attachmentOf($document);
                $oldPath = $attachment?->file_path;
                $attachment?->delete();

                return ['attachment_id' => null, 'pages' => []];
            }

            $this->renumber($remaining);
            $attachment = $this->rebuild($document, $actor, $oldPath);

            return ['attachment_id' => (int) $attachment->attachment_id, 'pages' => $this->pageOrder($document)];
        });

        $this->deleteOldFile($oldPath);

        $this->log($document, $actor, $ipAddress, $result['pages'] === []
            ? "Page {$pageNumber} was removed from the digital copy (Word); no page was left, so the digital copy was removed."
            : "Page {$pageNumber} was removed from the digital copy (Word). Pages in the copy: " . self::pageList($result['pages']) . '.');

        return $result;
    }

    /**
     * For the document page: the pages in the copy (in their order, with the first words of each), who saved last and
     * when (null: no digital copy yet).
     *
     * @return array{attachment_id: int, pages: list<int>, items: list<array{page: int, preview: string}>, updated_at: ?string, updated_by: ?string}|null
     */
    public function present(Document $document): ?array
    {
        $attachment = DocumentAttachment::with('user')
            ->where('document_id', $document->document_id)
            ->where('kind', DocumentAttachment::KIND_DIGITAL_COPY)
            ->first();
        if (!$attachment) {
            return null;
        }

        $pages = $this->pagesOf($document)->get(['page_number', 'text']);

        return [
            'attachment_id' => (int) $attachment->attachment_id,
            'pages'         => $pages->map(fn ($page) => (int) $page->page_number)->values()->all(),
            'items'         => $pages->map(fn ($page) => [
                'page'    => (int) $page->page_number,
                'preview' => Str::limit(trim((string) preg_replace('/\s+/u', ' ', $page->text)), 90, '…'),
            ])->values()->all(),
            'updated_at'    => $attachment->updated_at?->toIso8601String(),
            'updated_by'    => $attachment->user?->name,
        ];
    }

    private function authorize(Document $document, User $actor): void
    {
        if (!$document->contentsVisibleTo($actor) || $document->isRecordOnlyFor($actor)) {
            throw new AuthorizationException('Only the people handling this document can change its digital copy.');
        }
    }

    /** The copy's pages, in their order */
    private function pagesOf(Document $document)
    {
        return DocumentDigitalCopyPage::where('document_id', $document->document_id)->orderBy('position')->orderBy('page_number');
    }

    /** @return list<int> page numbers in the copy's order */
    private function pageOrder(Document $document): array
    {
        return $this->pagesOf($document)->pluck('page_number')->map(fn ($page) => (int) $page)->values()->all();
    }

    private function attachmentOf(Document $document): ?DocumentAttachment
    {
        return DocumentAttachment::where('document_id', $document->document_id)
            ->where('kind', DocumentAttachment::KIND_DIGITAL_COPY)
            ->first();
    }

    /**
     * Where a new page goes: right after the page with the closest lower page number (page 3 follows page 2, even if
     * pages were moved), or first when there is none. The pages after it move down one place.
     */
    private function openPositionFor(Document $document, int $pageNumber): int
    {
        $pages = $this->pagesOf($document)->get()->all();
        $this->renumber($pages);

        $previous = collect($pages)->filter(fn (DocumentDigitalCopyPage $page) => $page->page_number < $pageNumber)->sortByDesc('page_number')->first();
        $position = $previous ? $previous->position + 1 : 1;

        DocumentDigitalCopyPage::where('document_id', $document->document_id)->where('position', '>=', $position)->increment('position');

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
    private function rebuild(Document $document, User $actor, ?string &$oldPath): DocumentAttachment
    {
        $disk = Storage::disk(Document::FILE_DISK);
        $pages = $this->pagesOf($document)->get(['page_number', 'text']);
        $bytes = $this->docx->build(
            "{$document->reference_number} — {$document->title} (Digital copy)",
            'Digital copy made in TrackNGo from the scanned pages (Area OCR, checked before saving). '
                . 'The uploaded file remains the official document.',
            $pages->pluck('text')->all(),
        );

        $path = 'digital-copies/' . Str::slug((string) $document->reference_number) . '-' . Str::random(10) . '.docx';
        $disk->put($path, $bytes);

        $pageNumbers = $pages->pluck('page_number')->all();
        $attachment = $this->attachmentOf($document);
        $oldPath = $attachment?->file_path;
        $values = [
            'user_id'   => $actor->id,
            'file_name' => "{$document->reference_number} - Digital copy.docx",
            'file_path' => $path,
            'file_size' => strlen($bytes),
            'file_type' => 'docx',
            'reason'    => 'Digital copy (Word) of the scanned document, page' . (count($pageNumbers) === 1 ? ' ' : 's ') . self::pageList($pageNumbers),
            'kind'      => DocumentAttachment::KIND_DIGITAL_COPY,
        ];

        return $attachment
            ? tap($attachment)->update($values)
            : DocumentAttachment::create($values + ['document_id' => $document->document_id]);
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
