<?php

namespace App\Services\Document;

use App\Models\Document;
use App\Models\RoutingSlip;
use App\Models\User;
use App\Services\Calendar\WorkingDayCalendar;
use App\Services\Cart\ArtaClock;
use Closure;
use Illuminate\Database\Eloquent\Builder;
use Illuminate\Database\Eloquent\Collection;
use Illuminate\Support\Facades\DB;

/**
 * The documents each role's "My Documents" list shows (/admin, /receiving, /department-head, /mayor, /hr). The
 * dashboard counts its Overdue card from the same query, so the card and the list's Overdue tab always agree.
 */
class DocumentListQuery
{
    public const RELATIONS = ['submitter', 'department', 'type', 'currentHolderDepartment', 'currentHolder'];

    public function __construct(
        protected WorkingDayCalendar $calendar
    ) {}

    /** The list of the user's role, or null for a role without one (CART) */
    public function forUser(User $user): ?Builder
    {
        return match ($user->roleSlug('')) {
            'admin'           => $this->admin(),
            'receiving'       => $this->receiving($user),
            'department-head' => $this->departmentHead($user),
            'mayor'           => $this->mayor($user),
            'hr'              => $this->hr($user),
            default           => null,
        };
    }

    public function admin(): Builder
    {
        // Finished documents are included too: the list's "Archived" tab shows them
        return Document::with(['submitter', 'department', 'type'])->orderBy('reference_number', 'asc');
    }

    public function receiving(User $user): Builder
    {
        return $this->whereInvolved(
            Document::with(self::RELATIONS)->whereNotIn(DB::raw('LOWER(status)'), ['completed', 'archived', Document::STATUS_VETOED]),
            $user,
            alsoVisible: fn (Builder $query) => $query->orWhere('status', 'pending_registration')
                ->orWhere('status', 'approved')
                // Internal documents are registered automatically; the clerk monitors their status and location
                // ("Internal" tab; confidential ones show the record only)
                ->orWhere('is_internal', true),
        );
    }

    public function departmentHead(User $user): Builder
    {
        return $this->whereInvolved(
            Document::with(self::RELATIONS)
                // Powers the "Sent" tab: documents this Dept Head filed or forwarded that are now with someone else
                ->withExists(['routingSlips as forwarded_by_me' => fn ($q) => $q->where('from_user_id', $user->id)])
                // Finished documents stay in the list ("Completed" tab) for the people who handled them
                ->whereRaw("LOWER(status) <> 'archived'"),
            $user,
        );
    }

    public function mayor(User $user): Builder
    {
        return $this->whereInvolved(
            // Finished documents stay in the list ("Approved" tab) for the people who handled them
            Document::with(self::RELATIONS)->whereRaw("LOWER(status) <> 'archived'"),
            $user,
            // A fixed-flow document at the Mayor's stage with no named holder yet, while it is still being processed
            // (route-based documents reach the Mayor only when the Mayor is on their route)
            alsoVisible: fn (Builder $query) => $query->orWhere(fn ($stage) => $stage->whereIn('current_step_index', [4, 5, 6])
                ->where('route_based', false)
                ->whereNull('current_holder_id')
                ->whereRaw("LOWER(status) NOT IN ('completed', 'approved', 'vetoed')")),
        );
    }

    public function hr(User $user): Builder
    {
        return $this->whereInvolved(
            // Finished documents stay in the list ("Completed" tab) for the people who handled them
            Document::with(self::RELATIONS)->whereRaw("LOWER(status) <> 'archived'"),
            $user,
        );
    }

    /**
     * What the list shows next to the status: how many times each document was returned, who returned it while it
     * is back with its uploader (returned_by), and whether the uploader's correction is what reached the current
     * holder (resent: until that person passes it on).
     */
    public function withReturnInfo(Collection $documents): Collection
    {
        $ids = $documents->modelKeys();
        if ($ids === []) {
            return $documents;
        }

        $slips = RoutingSlip::with(['fromUser', 'actingFor'])
            ->whereIn('document_id', $ids)
            ->whereIn('action', ['return', 'resubmit'])
            ->orderBy('slip_id')
            ->get()
            ->groupBy('document_id');
        $lastMove = RoutingSlip::whereIn('document_id', $ids)
            ->whereNotIn('action', DocumentWorkflowService::SYSTEM_SLIP_ACTIONS)
            ->groupBy('document_id')
            ->selectRaw('document_id, MAX(slip_id) AS last_slip_id')
            ->pluck('last_slip_id', 'document_id');

        foreach ($documents as $document) {
            $own = $slips->get($document->document_id, collect());
            $returns = $own->where('action', 'return');
            $lastReturn = $returns->last();
            $returner = $lastReturn ? ($lastReturn->actingFor ?? $lastReturn->fromUser) : null;
            $resend = $own->where('action', 'resubmit')->last();

            $document->setAttribute('return_count', $returns->count());
            $document->setAttribute('returned_by', strtolower((string) $document->status) === 'returned' && $returner
                && (int) $returner->id !== (int) $document->current_holder_id ? $returner->name : null);
            $document->setAttribute('resent', $resend !== null && !$document->isClosed()
                && (int) $resend->slip_id === (int) ($lastMove[$document->document_id] ?? 0));
        }

        return $documents;
    }

    /**
     * Still open and past its ARTA due date (the day after the due date in office time); the same rule as the
     * list's Overdue tab (getArtaDaysLeft < 0 in resources/js/lib/arta.ts).
     */
    public function overdue(Builder $documents): Builder
    {
        return $documents
            ->whereNotNull('arta_due_date')
            ->whereDate('arta_due_date', '<', $this->calendar->day(now())->toDateString())
            ->whereRaw('LOWER(status) NOT IN (' . ArtaClock::placeholders() . ')', ArtaClock::CLOSED_STATUSES);
    }

    /**
     * Documents the user personally takes part in (Document::scopePersonallyInvolving: filed, holds, sent / received,
     * on the route, signs, or their office holds it with no named person) and those $alsoVisible adds for the role.
     * Being in the office that owns or routed a document is not enough.
     */
    private function whereInvolved(Builder $documents, User $user, ?Closure $alsoVisible = null): Builder
    {
        return $documents
            ->where(function (Builder $query) use ($user, $alsoVisible) {
                $query->whereIn('documents.document_id', Document::query()->personallyInvolving($user)->select('documents.document_id'));
                if ($alsoVisible) {
                    $alsoVisible($query);
                }
            })
            ->orderBy('reference_number', 'asc');
    }
}
