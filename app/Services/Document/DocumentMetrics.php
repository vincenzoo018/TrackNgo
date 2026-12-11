<?php

namespace App\Services\Document;

use App\Models\Document;
use App\Models\User;
use Carbon\Carbon;
use Illuminate\Database\Eloquent\Builder;
use Illuminate\Support\Collection;

/**
 * The filters and status groups shared by the Dashboard and Reports pages, so both count the same documents
 * (the figures themselves: App\Services\Report\ReportFigures).
 */
class DocumentMetrics
{
    private const FINISHED_STATUSES = ['completed', 'approved', 'archived', 'released'];

    private const SENT_BACK_STATUSES = ['returned', 'rejected'];

    /** Choices of the Status filter on the Dashboard and Reports (groups of the stored statuses) */
    public const STATUS_FILTERS = [
        'in_progress' => 'In Progress',
        'returned'    => 'Returned',
        'overdue'     => 'Overdue',
        'completed'   => 'Completed',
        'vetoed'      => 'Vetoed',
    ];

    private const RANGES = ['all', 'today', '7days', '30days', 'this_month'];

    public function __construct(
        protected DocumentListQuery $lists
    ) {}

    /**
     * The Dashboard / Reports filters from the query string: filed from – to (dates in office time), document type,
     * status group, department (Admin & CART), and the older preset range kept for existing links.
     *
     * @return array{range: string, department: string, from: ?string, to: ?string, type: ?int, status: ?string}
     */
    public function filters(array $input): array
    {
        $date = fn ($value) => is_string($value) && preg_match('/^\d{4}-\d{2}-\d{2}$/', $value) && strtotime($value) ? $value : null;
        $from = $date($input['from'] ?? null);
        $to = $date($input['to'] ?? null);
        if ($from && $to && $from > $to) {
            [$from, $to] = [$to, $from];
        }
        $department = $input['department'] ?? 'all';

        return [
            'range'      => in_array($input['range'] ?? 'all', self::RANGES, true) ? ($input['range'] ?? 'all') : 'all',
            'department' => is_numeric($department) ? (string) (int) $department : 'all',
            'from'       => $from,
            'to'         => $to,
            'type'       => is_numeric($input['type'] ?? null) ? (int) $input['type'] : null,
            'status'     => array_key_exists($input['status'] ?? '', self::STATUS_FILTERS) ? $input['status'] : null,
        ];
    }

    /**
     * Documents the user may see (Admin & CART: all; others: involving them), narrowed by the page's filters
     * (see filters()): department, filed date, document type and status group.
     */
    public function scopedQuery(User $user, array $with, array $filters): Builder
    {
        $docQuery = Document::with($with);

        if (!$user->hasFullAccess()) {
            $docQuery->involving($user);
        }

        $departmentFilter = $filters['department'] ?? 'all';
        if ($departmentFilter !== 'all' && is_numeric($departmentFilter)) {
            $docQuery->where(function (Builder $q) use ($departmentFilter) {
                $q->where('department_id', $departmentFilter)
                  ->orWhere('current_holder_department_id', $departmentFilter);
            });
        }

        $range = $filters['range'] ?? 'all';
        if ($range === 'today') {
            $docQuery->whereDate('created_at', Carbon::today());
        } elseif ($range === '7days') {
            $docQuery->where('created_at', '>=', Carbon::now()->subDays(7));
        } elseif ($range === '30days') {
            $docQuery->where('created_at', '>=', Carbon::now()->subDays(30));
        } elseif ($range === 'this_month') {
            $docQuery->whereMonth('created_at', Carbon::now()->month)
                     ->whereYear('created_at', Carbon::now()->year);
        }

        // Filed from / to: whole days in office time
        $tz = config('arta.timezone') ?: config('app.timezone');
        if (!empty($filters['from'])) {
            $docQuery->where('created_at', '>=', Carbon::parse($filters['from'], $tz)->startOfDay()->setTimezone(config('app.timezone')));
        }
        if (!empty($filters['to'])) {
            $docQuery->where('created_at', '<=', Carbon::parse($filters['to'], $tz)->endOfDay()->setTimezone(config('app.timezone')));
        }

        if (!empty($filters['type'])) {
            $docQuery->where('type_id', $filters['type']);
        }

        if (!empty($filters['status'])) {
            $this->whereStatusGroup($docQuery, $filters['status']);
        }

        return $docQuery;
    }

    /** Narrow to one Status filter group; the same groups as statusCounts() and the Overdue card */
    public function whereStatusGroup(Builder $query, string $group): Builder
    {
        $in = fn (array $statuses) => $query->whereRaw('LOWER(status) IN (' . implode(', ', array_fill(0, count($statuses), '?')) . ')', $statuses);

        return match ($group) {
            'completed' => $in(self::FINISHED_STATUSES),
            'returned'  => $in(self::SENT_BACK_STATUSES),
            'vetoed'    => $in([Document::STATUS_VETOED]),
            'overdue'   => $this->lists->overdue($query),
            // Everything still moving: not finished, not sent back, not vetoed (a missing status counts as moving)
            default     => $query->where(fn (Builder $q) => $q->whereNull('status')->orWhereRaw(
                'LOWER(status) NOT IN (' . implode(', ', array_fill(0, count(self::FINISHED_STATUSES) + count(self::SENT_BACK_STATUSES) + 1, '?')) . ')',
                [...self::FINISHED_STATUSES, ...self::SENT_BACK_STATUSES, Document::STATUS_VETOED],
            )),
        };
    }

    /** in_progress | returned | completed | vetoed, as whereStatusGroup() sorts the stored status */
    public function statusGroup(Document $doc): string
    {
        $status = $this->status($doc);

        return match (true) {
            in_array($status, self::FINISHED_STATUSES, true)   => 'completed',
            in_array($status, self::SENT_BACK_STATUSES, true)  => 'returned',
            $status === Document::STATUS_VETOED                => 'vetoed',
            default                                            => 'in_progress',
        };
    }

    /** Who is viewing and which filters are applied, closing both the Dashboard and Reports payloads. */
    public function viewerContext(User $user, array $filters, Collection $departments): array
    {
        return [
            'isFullAccess'   => $user->hasFullAccess(),
            'currentRole'    => $user->roleSlug(),
            'userRoleName'   => $user->role->role_name ?? 'User',
            'userName'       => $user->name,
            'userDepartment' => $user->department->department_name ?? 'LGU Mati',
            'filters'        => $filters,
            'documentTypes'  => \App\Models\DocumentType::where('is_active', true)->orderBy('type_name')->get(['type_id', 'type_name'])
                ->map(fn ($t) => ['id' => $t->type_id, 'name' => $t->type_name])->values()->all(),
            'statusOptions'  => collect(self::STATUS_FILTERS)->map(fn ($label, $id) => ['id' => $id, 'label' => $label])->values()->all(),
            'departments'    => $departments->map(fn ($d) => [
                'id'   => $d->department_id,
                'name' => $d->department_name,
                'code' => $d->code,
            ])->values()->all(),
        ];
    }

    public function filedAt(Document $doc): mixed
    {
        return $doc->submitted_at ?? $doc->date_filed ?? $doc->created_at;
    }

    private function status(Document $doc): string
    {
        return strtolower($doc->status ?? '');
    }
}
