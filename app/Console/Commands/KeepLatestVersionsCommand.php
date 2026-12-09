<?php

namespace App\Console\Commands;

use App\Models\Document;
use App\Models\DocumentAttachment;
use App\Models\DocumentFileDraft;
use App\Models\DocumentRevision;
use App\Services\Document\VersionCleanupService;
use Illuminate\Console\Command;

/**
 * Documents that got their final approval before VersionCleanupService existed still hold their earlier versions,
 * and closed ones still keep each signed file twice (the unsigned original beside its signed copy). This cleans them
 * the same way the final approval and the closing now do. --dry-run only lists what would go.
 */
class KeepLatestVersionsCommand extends Command
{
    protected $signature = 'documents:keep-latest {--dry-run : List what would be removed without removing anything}';

    protected $description = 'Remove earlier file versions, earlier versions of edited supporting files and unsent drafts of documents that already got their final approval, and keep only the signed copies of closed ones';

    public function handle(VersionCleanupService $cleanup): int
    {
        $finished = array_merge([Document::STATUS_APPROVED], array_diff(Document::CLOSED_STATUSES, [Document::STATUS_VETOED]));
        $placeholders = implode(', ', array_fill(0, count($finished), '?'));
        $documents = Document::whereRaw("LOWER(status) IN ({$placeholders})", $finished)->where(fn ($q) => $q->where('is_physical', false)->orWhereNull('is_physical'))->orderBy('document_id')->get();

        $totals = ['documents' => 0, 'versions' => 0, 'supporting' => 0, 'drafts' => 0, 'signed' => 0];
        foreach ($documents as $document) {
            $id = $document->document_id;
            $due = $cleanup->signedCopiesDue($document);
            $counts = [
                'versions'   => max(0, DocumentRevision::where('document_id', $id)->count() - 1),
                'supporting' => DocumentAttachment::where('document_id', $id)->whereNotNull('superseded_at')->count(),
                'drafts'     => DocumentFileDraft::where('document_id', $id)->count(),
                'signed'     => ($due['main'] ? 1 : 0) + $due['files']->count(),
            ];
            if (array_sum($counts) === 0) {
                continue;
            }
            if (!$this->option('dry-run')) {
                $counts = $cleanup->keepLatestOnly($document);
                $counts['signed'] = $cleanup->signedCopiesReplaceOriginals($document->refresh());
            }

            $this->line("{$document->reference_number}: {$counts['versions']} earlier version(s), {$counts['supporting']} earlier supporting file version(s), "
                . "{$counts['drafts']} draft(s), {$counts['signed']} original(s) replaced by the signed copy");
            $totals['documents']++;
            foreach (['versions', 'supporting', 'drafts', 'signed'] as $key) {
                $totals[$key] += $counts[$key];
            }
        }

        $this->info(($this->option('dry-run') ? 'Would remove' : 'Removed') . " from {$totals['documents']} document(s): {$totals['versions']} earlier version(s), "
            . "{$totals['supporting']} earlier supporting file version(s), {$totals['drafts']} draft(s), "
            . "{$totals['signed']} unsigned original(s) kept beside their signed copy.");

        return self::SUCCESS;
    }
}
