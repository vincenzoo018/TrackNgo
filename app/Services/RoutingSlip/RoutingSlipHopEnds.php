<?php

namespace App\Services\RoutingSlip;

use App\Models\RoutingSlip;
use Carbon\Carbon;
use Illuminate\Support\Collection;

/**
 * When each move (routing slip) ended: at the document's next move (whoever made it, even if $slips leaves it out),
 * or when the document was finished. Slips are not closed one by one, so this decides what is still Active: only the
 * latest move of an open document has no end, and only its time runs to now. Kept on each slip as the non-persisted
 * attribute `hop_ended_at`, read by RoutingSlipLabels::status (Routing Slips page, QR Codes page) and the timeline.
 */
class RoutingSlipHopEnds
{
    /** @param Collection<int, RoutingSlip> $slips */
    public function mark(Collection $slips): void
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
}
