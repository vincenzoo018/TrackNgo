<?php

namespace App\Services\Report;

use App\Models\DigitalSignature;
use App\Models\Document;
use App\Models\DocumentRouteStop;
use App\Models\DocumentSignatory;
use App\Models\RoutingSlip;
use App\Models\User;
use App\Services\Document\DocumentMetrics;
use Carbon\Carbon;
use Illuminate\Database\Eloquent\Builder;

/**
 * The documents behind the Reports figures (the same filtered set), each marked with the part the viewer took:
 * routed (filed it or sent it on), signed, reviewed (approved a route stop that does not sign). The Admin and CART
 * see everyone's part. Ongoing is every document still moving or returned for correction. The page switches
 * between these tabs without asking the server again.
 */
class ReportDocumentList
{
    /** Rows sent at most (newest activity first); the page says when there were more */
    public const LIMIT = 2000;

    /** Light columns only: lists never carry ocr_text or file paths */
    private const COLUMNS = [
        'document_id', 'reference_number', 'tracking_number', 'title', 'classification', 'urgency_justification', 'status',
        'type_id', 'department_id', 'submitted_by', 'current_holder_id', 'current_holder_department_id', 'destination_user_id',
        'destination_department_id', 'held_for_user_id', 'is_internal', 'is_physical', 'created_at', 'updated_at', 'date_filed',
        'submitted_at', 'completed_at', 'arta_due_date',
    ];

    public function __construct(
        protected DocumentMetrics $metrics
    ) {}

    /**
     * $titles false: skip the per-document title check (counts only)
     *
     * @return array{rows: array<int, array>, total: int, truncated: bool, everyone: bool}
     */
    public function build(User $user, array $filters, bool $titles = true): array
    {
        $everyone = $user->hasFullAccess();
        $userId = (int) $user->id;

        $query = $this->metrics->scopedQuery($user, ['type:type_id,type_name', 'department:department_id,department_name,code', 'currentHolder:id,first_name,middle_name,last_name', 'currentHolderDepartment:department_id,department_name,code'], $filters)
            ->select(array_map(fn ($c) => "documents.{$c}", self::COLUMNS))
            ->addSelect($this->partColumns($everyone ? null : $userId))
            ->orderByDesc('documents.updated_at')
            ->orderByDesc('documents.document_id');

        $total = (clone $query)->toBase()->getCountForPagination();
        $documents = $query->limit(self::LIMIT)->get();

        $rows = $documents->map(function (Document $doc) use ($user, $userId, $everyone, $titles) {
            $group = $this->metrics->statusGroup($doc);
            $filed = $this->metrics->filedAt($doc);
            // Filing is routing it too: the filer's part starts when they file it
            $routed = $doc->routed_at ?? (!$everyone && (int) $doc->submitted_by === $userId ? $filed : null);
            $signed = collect([$doc->signed_at, $doc->stamped_at])->filter()->max();

            return [
                'id'          => $doc->document_id,
                'reference'   => $doc->tracking_number ?: $doc->reference_number,
                'title'       => $titles ? $doc->visibleTitle($user) : null,
                'type'        => $doc->type?->type_name,
                'office'      => $doc->department?->code ?: $doc->department?->department_name,
                'office_name' => $doc->department?->department_name,
                'status'      => $doc->status,
                'group'       => $group,
                'is_rush'     => $doc->is_rush && in_array($group, ['in_progress', 'returned'], true),
                'holder'      => in_array($group, ['in_progress', 'returned'], true)
                    ? ($doc->currentHolder?->name ?? $doc->currentHolderDepartment?->department_name)
                    : null,
                'filed_at'    => self::iso($filed),
                'updated_at'  => self::iso($doc->updated_at),
                'routed_at'   => self::iso($routed),
                'signed_at'   => self::iso($signed),
                'reviewed_at' => self::iso($doc->reviewed_at),
            ];
        })->values()->all();

        return ['rows' => $rows, 'total' => $total, 'truncated' => $total > count($rows), 'everyone' => $everyone];
    }

    /**
     * How many documents of each tab, without the rows (the Dashboard's links to the Reports table)
     *
     * @return array{all: int, routed: int, signed: int, reviewed: int, ongoing: int}
     */
    public function counts(User $user, array $filters): array
    {
        $result = $this->build($user, $filters, false);
        $rows = collect($result['rows']);

        return [
            'all'      => $result['total'],
            'routed'   => $rows->whereNotNull('routed_at')->count(),
            'signed'   => $rows->whereNotNull('signed_at')->count(),
            'reviewed' => $rows->whereNotNull('reviewed_at')->count(),
            'ongoing'  => $rows->whereIn('group', ['in_progress', 'returned'])->count(),
        ];
    }

    /**
     * Everyone's part in each document (CART reports): document id => when it was last routed, signed and reviewed
     *
     * @param  iterable<int>  $documentIds
     * @return array<int, array{routed_at: ?string, signed_at: ?string, reviewed_at: ?string}>
     */
    public function partsFor(iterable $documentIds): array
    {
        $parts = [];
        foreach (collect($documentIds)->chunk(500) as $chunk) {
            Document::query()->whereIn('document_id', $chunk->all())->select('documents.document_id')->addSelect($this->partColumns(null))
                ->toBase()->get()
                ->each(function ($row) use (&$parts) {
                    $parts[(int) $row->document_id] = [
                        'routed_at'   => self::iso($row->routed_at),
                        'signed_at'   => self::iso(collect([$row->signed_at, $row->stamped_at])->filter()->max()),
                        'reviewed_at' => self::iso($row->reviewed_at),
                    ];
                });
        }

        return $parts;
    }

    /**
     * Subqueries giving the latest time of each kind of part per document: by $userId, or by anyone when null.
     * Routed: a slip they sent on (not a return or an OIC note). Signed: a signatory's signature, or one kept with an
     * earlier version (the signatory signs the new version again). Reviewed: a route stop approved without signing.
     */
    private function partColumns(?int $userId): array
    {
        $mine = fn (string $column) => fn ($q) => $userId === null ? $q : $q->where($column, $userId);

        return [
            'routed_at' => RoutingSlip::query()->selectRaw('MAX(created_at)')
                ->whereColumn('routing_slips.document_id', 'documents.document_id')
                ->where(fn ($q) => $q->whereNull('action')->orWhereNotIn('action', ['return', 'oic']))
                ->when($userId !== null, fn ($q) => $q->where(fn ($w) => $w->where('from_user_id', $userId)->orWhere('acting_for_user_id', $userId))),
            'signed_at' => DocumentSignatory::query()->selectRaw('MAX(signed_at)')
                ->whereColumn('document_signatories.document_id', 'documents.document_id')
                ->whereNotNull('signed_at')->tap($mine('user_id')),
            'stamped_at' => DigitalSignature::query()->selectRaw('MAX(signed_at)')
                ->whereColumn('digital_signatures.document_id', 'documents.document_id')->tap($mine('signed_by_user_id')),
            'reviewed_at' => DocumentRouteStop::query()->selectRaw('MAX(COALESCE(approved_at, previously_approved_at))')
                ->whereColumn('document_route_stops.document_id', 'documents.document_id')
                ->where('signs', false)
                ->where(fn ($q) => $q->whereNotNull('approved_at')->orWhereNotNull('previously_approved_at'))
                // A paper stop closed by the next person's scan was never confirmed by its holder
                ->where(fn ($q) => $q->whereNull('unconfirmed')->orWhere('unconfirmed', false))
                ->tap($mine('user_id')),
        ];
    }

    private static function iso(mixed $value): ?string
    {
        return $value ? Carbon::parse($value)->toIso8601String() : null;
    }
}
