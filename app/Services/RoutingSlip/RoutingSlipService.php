<?php

namespace App\Services\RoutingSlip;

use App\Contracts\RoutingSlipServiceInterface;
use App\Contracts\RoutingSlipTimelineCalculatorInterface;
use App\Models\Department;
use App\Models\Document;
use App\Models\DocumentTemplate;
use App\Models\DocumentType;
use App\Models\RoutingSlip;
use App\Models\User;
use App\Services\Document\DocumentWorkflowService;
use App\Services\Document\PaperRoutingService;
use Carbon\Carbon;
use Illuminate\Support\Collection;

class RoutingSlipService implements RoutingSlipServiceInterface
{
    public function __construct(
        protected RoutingSlipSynchronizer $synchronizer,
        protected RoutingSlipRepository $repository,
        protected RoutingSlipDataTransformer $transformer,
        protected RoutingSlipTimelineCalculatorInterface $timelineCalculator,
        protected PaperRoutingService $paper
    ) {}

    /**
     * Build the complete routing slips payload for the given user.
     *
     * @param User $user
     * @return array
     */
    public function getRoutingSlipsPayload(User $user): array
    {
        $isFullAccess = $user->hasFullAccess();

        // 1. Maintain data integrity: synchronize missing, returned, and endorsed routing slips
        $this->synchronizer->syncAll();

        // 2. Fetch scoped routing slips, and when each move ended (status and time per hop depend on it)
        $slips = $this->repository->getSlipsForUser($user);
        $this->markHopEnds($slips);

        // 3. Transform routing slips into tabular DTOs (for table view and CSV export)
        $formattedSlips = $slips->map(function ($slip) {
            return $this->transformer->transform($slip)->toArray();
        })->values()->all();

        // 4. Compute chronological hop timeline groups with SLA bottleneck tracking
        $timelineGroups = $this->timelineCalculator->computeTimelineGroups($slips);

        // 5. Calculate global metrics
        $activeCount = 0;
        $completedCount = 0;
        $returnedCount = 0;
        foreach ($formattedSlips as $item) {
            $st = strtolower($item['status'] ?? '');
            if ($st === 'completed') {
                $completedCount++;
            } elseif ($st === 'returned') {
                $returnedCount++;
            } else {
                $activeCount++;
            }
        }

        $bottlenecksCount = 0;
        foreach ($timelineGroups as $group) {
            if (!empty($group['has_bottlenecks'])) {
                $bottlenecksCount += ($group['bottlenecks_count'] ?? 1);
            }
        }

        // 6. Current role slug for layout & route links
        $currentRole = $user->roleSlug();

        // 7. Active departments for filter dropdown
        $departments = Department::where('is_active', true)
            ->orderBy('department_name')
            ->get(['department_id', 'department_name', 'code']);

        return [
            // Paper-only documents on their way to this user (or their office / the official they are OIC for)
            'incomingPaper'    => $this->incomingPaper($user),
            // "Create Routing Slip" for a paper-only document: the same filing form, without the file
            'documentTypes'    => DocumentType::where('is_active', true)->orderBy('type_name')->get(),
            'users'            => User::leftJoin('roles', 'users.role_id', '=', 'roles.role_id')
                ->leftJoin('departments', 'users.department_id', '=', 'departments.department_id')
                ->select('users.*', 'roles.role_name', 'departments.department_name')
                ->where('users.is_active', true)
                ->get(),
            'dbTemplates'      => DocumentTemplate::where('is_active', true)->orderBy('name')->get(['id', 'name', 'type_id', 'file_name']),
            'routingSlips'     => $formattedSlips,
            'timelineGroups'   => $timelineGroups,
            'departments'      => $departments,
            'isFullAccess'     => $isFullAccess,
            'currentRole'      => $currentRole,
            'userRoleName'     => $user->role->role_name ?? 'User',
            'userName'         => $user->name,
            'metrics'          => [
                'total'       => count($formattedSlips),
                'active'      => $activeCount,
                'completed'   => $completedCount,
                'returned'    => $returnedCount,
                'bottlenecks' => $bottlenecksCount,
            ],
        ];
    }

    /**
     * When each move ended: at the document's next move (whoever made it, even if $slips leaves it out), or when the
     * document was finished. Slips are not closed one by one, so this decides what is still Active: only the latest
     * move of an open document has no end, and only its time runs to now. Kept on each slip as the non-persisted
     * attribute `hop_ended_at` for the transformer and the timeline calculator.
     *
     * @param Collection<int, RoutingSlip> $slips
     */
    private function markHopEnds(Collection $slips): void
    {
        $documentIds = $slips->pluck('document_id')->filter()->unique()->values();
        if ($documentIds->isEmpty()) {
            return;
        }

        $startedAt = fn (RoutingSlip $slip) => Carbon::parse($slip->date_received ?: $slip->created_at);
        $nextMoveAt = [];
        RoutingSlip::whereIn('document_id', $documentIds)
            ->get(['slip_id', 'document_id', 'date_received', 'created_at'])
            ->groupBy('document_id')
            ->each(function (Collection $moves) use ($startedAt, &$nextMoveAt) {
                $ordered = $moves->sort(fn ($a, $b) => $startedAt($a) <=> $startedAt($b) ?: $a->slip_id <=> $b->slip_id)->values();
                foreach ($ordered as $i => $move) {
                    if (isset($ordered[$i + 1])) {
                        $nextMoveAt[$move->slip_id] = $startedAt($ordered[$i + 1]);
                    }
                }
            });

        foreach ($slips as $slip) {
            $endedAt = $nextMoveAt[$slip->slip_id] ?? null;
            if ($endedAt === null && $slip->document?->isClosed()) {
                $endedAt = Carbon::parse($slip->document->completed_at ?? $slip->updated_at ?? $startedAt($slip));
            } elseif ($endedAt === null && strtolower((string) $slip->status) === 'completed') {
                // Older documents whose last slip was closed by hand
                $endedAt = Carbon::parse($slip->updated_at ?? $startedAt($slip));
            }
            $slip->setAttribute('hop_ended_at', $endedAt);
        }
    }

    /**
     * Paper sent to $user that nobody has scanned in yet: forwarded to them, to someone in their office, or to the
     * official they stand in for as Officer-in-Charge (PaperRoutingService::receiveCheck, "holder" mode).
     *
     * @return list<array<string, mixed>>
     */
    public function incomingPaper(User $user): array
    {
        $candidates = Document::with(['type', 'currentHolder.department', 'currentHolderDepartment', 'heldFor'])
            ->where('is_physical', true)
            ->whereNull('paper_received_at')
            ->whereRaw('LOWER(status) NOT IN (' . implode(',', array_fill(0, count(Document::CLOSED_STATUSES), '?')) . ')', Document::CLOSED_STATUSES)
            ->orderByDesc('updated_at')
            ->get()
            ->filter(fn (Document $document) => $this->paper->receiveCheck($document, $user)['mode'] === 'holder');

        if ($candidates->isEmpty()) {
            return [];
        }

        $lastSlips = RoutingSlip::with(['fromUser.department'])
            ->whereIn('document_id', $candidates->modelKeys())
            ->whereNotIn('action', DocumentWorkflowService::SYSTEM_SLIP_ACTIONS)
            ->orderByDesc('slip_id')
            ->get()
            ->unique('document_id')
            ->keyBy('document_id');

        return $candidates->map(function (Document $document) use ($user, $lastSlips) {
            $slip = $lastSlips->get($document->document_id);
            $holder = $document->currentHolder;

            return [
                'document_id'      => $document->document_id,
                'tracking_number'  => $document->tracking_number,
                'reference_number' => $document->reference_number,
                'title'            => $document->visibleTitle($user),
                'type'             => $document->type?->type_name,
                'paper_contents'   => $document->contentsVisibleTo($user) ? $document->paper_contents : null,
                'status'           => $document->status,
                'is_returned'      => strtolower((string) $document->status) === 'returned',
                'from_name'        => $slip?->fromUser?->name ?? $slip?->sender_name,
                'from_office'      => $slip?->fromUser?->department?->department_name,
                'sent_at'          => ($slip?->created_at ?? $document->updated_at)?->toIso8601String(),
                // Someone in their office (or their OIC) receives it for them
                'for_name'         => $holder && (int) $holder->id !== (int) $user->id ? $holder->name : null,
                'arta_due_date'    => $document->arta_due_date?->toDateString(),
            ];
        })->values()->all();
    }
}
