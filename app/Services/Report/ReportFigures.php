<?php

namespace App\Services\Report;

use App\Models\Document;
use App\Services\Calendar\WorkingDayCalendar;
use App\Services\Cart\ArtaClock;
use App\Services\Document\DocumentMetrics;
use Carbon\Carbon;
use Illuminate\Support\Collection;

/**
 * The exact figures behind the Dashboard and Reports charts and the downloaded report, from one filtered set of
 * documents: the period covered, the status breakdown, documents filed per day / week / month, the ARTA deadline
 * standing, days taken against days allowed, and each office's share. Nothing is estimated: a figure without
 * documents behind it is null, never a default.
 *
 * Days are counted like the ARTA deadlines (WorkingDayCalendar): working days, without weekends and the Holiday
 * Calendar's dates; calendar days for ordinances and resolutions. Deadlines are office days (Asia/Manila).
 */
class ReportFigures
{
    /**
     * The status groups in the order shown, with their colours: in this order every neighbouring pair stays apart for
     * colour-blind readers too (checked with a CVD palette validator); the labels are printed beside them anyway
     */
    public const STATUS_GROUPS = [
        'completed'   => ['label' => 'Completed', 'color' => '#059669'],
        'in_progress' => ['label' => 'In Progress', 'color' => '#2563eb'],
        'returned'    => ['label' => 'Returned', 'color' => '#d97706'],
        'vetoed'      => ['label' => 'Vetoed', 'color' => '#e11d48'],
    ];

    /** Days of filing history at most shown day by day, then week by week (beyond that, month by month) */
    private const DAILY_SPAN = 31;

    private const WEEKLY_SPAN = 182;

    public function __construct(
        protected DocumentMetrics $metrics,
        protected WorkingDayCalendar $calendar
    ) {}

    /**
     * @param  Collection<int, Document>  $documents  the filtered documents, with their type loaded
     * @param  Collection  $departments  the active departments (offices)
     * @param  int|null  $ownDepartmentId  the viewer's office, listed even without documents (not for the Admin / CART)
     */
    public function build(Collection $documents, array $filters, Collection $departments, ?int $ownDepartmentId = null): array
    {
        $today = $this->calendar->day(now());
        $facts = $documents->map(fn (Document $doc) => $this->facts($doc, $today))->values();
        $period = $this->period($facts, $filters, $today);

        $figures = [
            'period'  => $period,
            'totals'  => $this->totals($facts),
            'status'  => $this->statusBreakdown($facts),
            'filings' => $this->filings($facts, $period),
            'offices' => $this->offices($facts, $departments, $ownDepartmentId),
        ];

        return [...$figures, 'findings' => $this->findings($figures)];
    }

    /** What every figure needs from one document, worked out once */
    private function facts(Document $doc, Carbon $today): array
    {
        $group = $this->metrics->statusGroup($doc);
        $closed = in_array(strtolower((string) $doc->status), ArtaClock::CLOSED_STATUSES, true);
        $filed = $this->metrics->filedAt($doc);
        $due = $doc->arta_due_date ? $this->calendar->day($doc->arta_due_date->toDateString()) : null;
        $completed = $doc->completed_at ? $this->calendar->day($doc->completed_at) : null;

        // The day the clock stopped: completion, the last change of a closed document (a veto), or today while open
        $end = $completed ?? ($closed ? $this->calendar->day($doc->updated_at ?? now()) : $today);
        $late = $due !== null && $end->gt($due);

        return [
            'group'          => $group,
            'department_id'  => $doc->department_id ? (int) $doc->department_id : null,
            'holder_dept_id' => $doc->current_holder_department_id ? (int) $doc->current_holder_department_id : null,
            // The day the filed-date filter used (created_at in office time)
            'filed_day'      => $doc->created_at ? $this->calendar->day($doc->created_at)->toDateString() : null,
            'has_deadline'   => $due !== null,
            'late'           => $late,
            'finished_late'  => $late && $completed !== null,
            // Still open past its deadline: the lists' Overdue tab rule (DocumentListQuery::overdue)
            'overdue'        => !$closed && $due !== null && $due->lt($today),
            'due_soon'       => !$closed && $due !== null && $due->gte($today) && $today->diffInDays($due) <= 2,
            'days_taken'     => $completed && $filed ? max(0, $this->calendar->daysBetween($filed, $completed, $doc->type)) : null,
            'days_allowed'   => $completed && $filed && $due ? max(0, $this->calendar->daysBetween($filed, $due, $doc->type)) : null,
        ];
    }

    /** The dates covered: the filter's, or from the first filing to today */
    private function period(Collection $facts, array $filters, Carbon $today): array
    {
        $from = $filters['from'] ?? null;
        $to = $filters['to'] ?? null;

        // The older preset ranges (existing links)
        $from ??= match ($filters['range'] ?? 'all') {
            'today'      => $today->toDateString(),
            '7days'      => $today->copy()->subDays(7)->toDateString(),
            '30days'     => $today->copy()->subDays(30)->toDateString(),
            'this_month' => $today->copy()->startOfMonth()->toDateString(),
            default      => null,
        };

        $firstFiled = $facts->pluck('filed_day')->filter()->min();
        $from ??= $firstFiled ?? $today->toDateString();
        $to ??= $today->toDateString();
        if ($from > $to) {
            $to = $from;
        }

        return [
            'from'     => $from,
            'to'       => $to,
            'filtered' => !empty($filters['from']) || !empty($filters['to']) || ($filters['range'] ?? 'all') !== 'all',
            'label'    => self::rangeLabel($from, $to),
        ];
    }

    /** @return array<string, int|float|null> */
    private function totals(Collection $facts): array
    {
        $groups = $facts->countBy('group');
        $timed = $facts->filter(fn ($f) => $f['has_deadline']);
        $onTime = $timed->reject(fn ($f) => $f['late'])->count();
        $taken = $facts->pluck('days_taken')->filter(fn ($d) => $d !== null);
        $allowed = $facts->pluck('days_allowed')->filter(fn ($d) => $d !== null);

        return [
            'documents'      => $facts->count(),
            'in_progress'    => (int) ($groups['in_progress'] ?? 0),
            'returned'       => (int) ($groups['returned'] ?? 0),
            'completed'      => (int) ($groups['completed'] ?? 0),
            'vetoed'         => (int) ($groups['vetoed'] ?? 0),
            'with_deadline'  => $timed->count(),
            'on_time'        => $onTime,
            'late'           => $timed->count() - $onTime,
            'finished_late'  => $facts->where('finished_late', true)->count(),
            'overdue'        => $facts->where('overdue', true)->count(),
            'due_soon'       => $facts->where('due_soon', true)->count(),
            'on_time_rate'   => $timed->isNotEmpty() ? round($onTime / $timed->count() * 100, 1) : null,
            'timed_complete' => $taken->count(),
            'avg_days_taken' => $taken->isNotEmpty() ? round($taken->avg(), 1) : null,
            'avg_days_allowed' => $allowed->isNotEmpty() ? round($allowed->avg(), 1) : null,
        ];
    }

    /** @return list<array{key: string, label: string, color: string, count: int, percent: float}> Sums to every document */
    private function statusBreakdown(Collection $facts): array
    {
        $total = $facts->count();
        $groups = $facts->countBy('group');

        return collect(self::STATUS_GROUPS)->map(fn ($group, $key) => [
            'key'     => $key,
            'label'   => $group['label'],
            'color'   => $group['color'],
            'count'   => (int) ($groups[$key] ?? 0),
            'percent' => $total > 0 ? round(($groups[$key] ?? 0) / $total * 100, 1) : 0.0,
        ])->values()->all();
    }

    /**
     * Documents filed in each day of the period (up to a month), week (Monday first, up to half a year) or month,
     * every one of them listed even without filings, so the bars add up to the documents counted.
     *
     * @return array{unit: string, rows: list<array{start: string, label: string, full: string, count: int}>}
     */
    private function filings(Collection $facts, array $period): array
    {
        $from = Carbon::parse($period['from']);
        $to = Carbon::parse($period['to']);
        $span = (int) $from->diffInDays($to) + 1;
        $unit = $span <= self::DAILY_SPAN ? 'day' : ($span <= self::WEEKLY_SPAN ? 'week' : 'month');

        $bucket = fn (string $day): string => match ($unit) {
            'day'   => $day,
            'week'  => Carbon::parse($day)->startOfWeek(Carbon::MONDAY)->toDateString(),
            'month' => substr($day, 0, 7) . '-01',
        };
        $counts = $facts->pluck('filed_day')->filter()->countBy(fn ($day) => $bucket($day));

        $rows = [];
        $cursor = Carbon::parse($bucket($period['from']));
        while ($cursor->toDateString() <= $period['to']) {
            $start = $cursor->toDateString();
            $rows[] = [
                'start' => $start,
                'label' => match ($unit) {
                    'day'   => $cursor->format('M j'),
                    'week'  => $cursor->format('M j'),
                    'month' => $cursor->format('M Y'),
                },
                'full'  => match ($unit) {
                    'day'   => $cursor->format('D, M j, Y'),
                    // Clipped to the period, so the first and last weeks say which days they cover
                    'week'  => self::rangeLabel(max($start, $period['from']), min($cursor->copy()->endOfWeek(Carbon::SUNDAY)->toDateString(), $period['to'])),
                    'month' => $cursor->format('F Y'),
                },
                'count' => (int) ($counts[$start] ?? 0),
            ];
            match ($unit) {
                'day'   => $cursor->addDay(),
                'week'  => $cursor->addWeek(),
                'month' => $cursor->addMonthNoOverflow(),
            };
        }

        return ['unit' => $unit, 'rows' => $rows];
    }

    /**
     * Each office's documents: those it filed (with their days taken against days allowed) and the open ones it
     * holds now (where documents wait). Delayed: holds an overdue document; Slow: took longer than allowed on average.
     *
     * @return list<array<string, mixed>>
     */
    private function offices(Collection $facts, Collection $departments, ?int $ownDepartmentId): array
    {
        $rows = [];
        foreach ($departments as $dept) {
            $id = (int) $dept->department_id;
            $filed = $facts->where('department_id', $id);
            $holding = $facts->filter(fn ($f) => $f['holder_dept_id'] === $id && in_array($f['group'], ['in_progress', 'returned'], true));

            if ($filed->isEmpty() && $holding->isEmpty() && $id !== $ownDepartmentId) {
                continue;
            }

            $taken = $filed->pluck('days_taken')->filter(fn ($d) => $d !== null);
            $allowed = $filed->pluck('days_allowed')->filter(fn ($d) => $d !== null);
            $avgTaken = $taken->isNotEmpty() ? round($taken->avg(), 1) : null;
            $avgAllowed = $allowed->isNotEmpty() ? round($allowed->avg(), 1) : null;
            $holdingOverdue = $holding->where('overdue', true)->count();

            $rows[] = [
                'id'               => $id,
                'name'             => $dept->department_name,
                'code'             => $dept->code ?: $dept->department_name,
                'filed'            => $filed->count(),
                'completed'        => $filed->where('group', 'completed')->count(),
                'open'             => $filed->whereIn('group', ['in_progress', 'returned'])->count(),
                'timed_complete'   => $taken->count(),
                'avg_days_taken'   => $avgTaken,
                'avg_days_allowed' => $avgAllowed,
                'holding'          => $holding->count(),
                'holding_overdue'  => $holdingOverdue,
                'status'           => match (true) {
                    $holdingOverdue > 0                                                      => 'delayed',
                    $avgTaken !== null && $avgAllowed !== null && $avgTaken > $avgAllowed   => 'slow',
                    default                                                                  => 'on_track',
                },
            ];
        }

        // Where documents are overdue first, then the slowest against their allowance, then the busiest
        usort($rows, fn ($a, $b) => [$b['holding_overdue'], ($b['avg_days_taken'] ?? 0) - ($b['avg_days_allowed'] ?? 0), $b['filed']]
            <=> [$a['holding_overdue'], ($a['avg_days_taken'] ?? 0) - ($a['avg_days_allowed'] ?? 0), $a['filed']]);

        return $rows;
    }

    /** @return list<string> Findings in plain words, every number taken from the figures */
    private function findings(array $figures): array
    {
        $t = $figures['totals'];
        $period = $figures['period']['label'];
        $docs = fn (int $n) => $n === 1 ? '1 document' : "{$n} documents";

        if ($t['documents'] === 0) {
            return ["No documents were filed {$period} for these filters."];
        }

        $insights = ["{$docs($t['documents'])} filed {$period}: {$t['completed']} completed, {$t['in_progress']} in progress, {$t['returned']} returned, {$t['vetoed']} vetoed."];

        if ($t['with_deadline'] > 0) {
            $insights[] = "On time against the ARTA deadline: {$t['on_time']} of {$docs($t['with_deadline'])} ({$t['on_time_rate']}%); {$t['finished_late']} finished late, {$t['overdue']} still open past it.";
        }

        if ($t['avg_days_taken'] !== null) {
            $allowed = $t['avg_days_allowed'] !== null ? ", against {$t['avg_days_allowed']} allowed" : '';
            $insights[] = "Completed documents took {$t['avg_days_taken']} working days on average from filing to completion ({$docs($t['timed_complete'])}){$allowed}.";
        }

        $rows = $figures['filings']['rows'];
        if (count($rows) > 1) {
            $busiest = collect($rows)->sortByDesc('count')->first();
            if ($busiest['count'] > 0) {
                $insights[] = "Most filings: {$busiest['full']}, with {$docs($busiest['count'])}.";
            }
        }

        $offices = collect($figures['offices']);
        $delayed = $offices->firstWhere('status', 'delayed');
        if ($delayed) {
            $insights[] = "{$delayed['name']} holds the most overdue documents ({$delayed['holding_overdue']}).";
        } elseif ($busiest = $offices->sortByDesc('filed')->first()) {
            if ($busiest['filed'] > 0) {
                $insights[] = "{$busiest['name']} filed the most documents ({$busiest['filed']}).";
            }
        }

        return $insights;
    }

    /** "Nov 3 – Dec 11, 2026", "Dec 28, 2025 – Jan 4, 2026", or one day */
    public static function rangeLabel(string $from, string $to): string
    {
        $a = Carbon::parse($from);
        $b = Carbon::parse($to);

        if ($from === $to) {
            return $a->format('M j, Y');
        }

        return ($a->year === $b->year ? $a->format('M j') : $a->format('M j, Y')) . ' – ' . $b->format('M j, Y');
    }
}
