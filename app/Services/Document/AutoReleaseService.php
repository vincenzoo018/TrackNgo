<?php

namespace App\Services\Document;

use App\Models\Document;
use App\Models\SystemSetting;
use App\Services\Calendar\WorkingDayCalendar;
use Carbon\Carbon;
use Carbon\CarbonInterface;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\Log;
use Throwable;

/**
 * Approved documents waiting at Receiving are released automatically once nobody has clicked Release within the
 * working days the Administrator set (System Configuration; 0 turns it off), so the Receiving table does not keep
 * growing. The clock starts when the document reached Receiving (documents.release_ready_at); for a paper-only
 * document, when its paper was scanned in there (a paper still on its way is not released). Weekends and the Holiday
 * Calendar do not count. A signed document whose final signed copy is not attached yet waits for the clerk, exactly as
 * the Release button would. The applicant gets the release SMS / email (once, like every notice).
 *
 * Runs every minute from the scheduler (documents:auto-release) and, when the scheduler is not running, at most once a
 * minute from page loads (BackgroundTasks).
 */
class AutoReleaseService
{
    /** Documents released per run, so one run stays short */
    private const BATCH = 100;

    public function __construct(
        protected DocumentWorkflowService $workflow,
        protected PaperRoutingService $paper,
        protected DocumentRoute $route,
        protected WorkingDayCalendar $calendar
    ) {}

    /** When $document is released automatically, or null while it is not waiting at Receiving (or the feature is off) */
    public function dueAt(Document $document, ?int $days = null): ?Carbon
    {
        $days ??= SystemSetting::autoReleaseDays();
        if ($days <= 0 || strtolower((string) $document->status) !== Document::STATUS_APPROVED) {
            return null;
        }
        $start = $document->is_physical ? $document->paper_received_at : $document->release_ready_at;
        if (!$start) {
            return null;
        }
        $local = Carbon::instance($start)->setTimezone($this->calendar->timezone());

        // The same time of day, $days working days later
        return $this->calendar->addWorkingDays($local, $days)
            ->setTime((int) $local->format('H'), (int) $local->format('i'), (int) $local->format('s'));
    }

    /** @return int documents released */
    public function run(?CarbonInterface $now = null): int
    {
        $days = SystemSetting::autoReleaseDays();
        if ($days <= 0) {
            return 0;
        }
        $now ??= now();
        // N working days are at least N calendar days: only those can be due
        $earliest = Carbon::instance($now)->subDays($days);

        $released = 0;
        Document::with('currentHolderDepartment')
            ->whereRaw('LOWER(status) = ?', [Document::STATUS_APPROVED])
            ->where(fn ($q) => $q
                ->where(fn ($q) => $q->where('is_physical', false)->whereNotNull('release_ready_at')->where('release_ready_at', '<=', $earliest))
                ->orWhere(fn ($q) => $q->where('is_physical', true)->whereNotNull('paper_received_at')->where('paper_received_at', '<=', $earliest)))
            ->orderBy('document_id')
            ->limit(self::BATCH)
            ->get()
            ->each(function (Document $document) use ($days, $now, &$released) {
                $due = $this->dueAt($document, $days);
                if (!$due || $due->gt($now)) {
                    return;
                }
                if ($document->requires_signature && !$document->hasFinalSignedCopy()) {
                    return;
                }
                try {
                    $placeBefore = $this->paper->place($document);
                    if (!$this->workflow->autoRelease($document, $days)) {
                        return;
                    }
                    if ($document->is_physical) {
                        $this->paper->afterAction($document, $placeBefore);
                    }
                    if ($document->route_based) {
                        $this->route->sync($document);
                    }
                    $released++;
                } catch (Throwable $e) {
                    Log::error('Automatic release failed', ['document_id' => $document->document_id, 'error' => $e->getMessage()]);
                }
            });

        if ($released > 0) {
            Log::info('Documents released automatically', ['count' => $released, 'working_days' => $days]);
        }

        return $released;
    }

    /** At most once a minute (page loads, when the scheduler is not running) */
    public function runIfDue(): void
    {
        if (Cache::add('documents:auto-release', true, 60)) {
            $this->run();
        }
    }
}
