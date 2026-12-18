<?php

namespace App\Services\Notification\Strategies;

use App\Contracts\NotificationStrategyInterface;
use App\Models\Document;
use App\Models\User;
use Illuminate\Support\Collection;
use Illuminate\Support\Facades\DB;

/**
 * Deadline notices: open documents the Mayor (or an Executive Assistant) personally takes part in, those waiting at
 * the Mayor's step (MayorDesk), and fixed-flow documents at the Mayor's stage. Overdue documents elsewhere are their
 * holders' to act on, not the Mayor's.
 */
class MayorNotificationStrategy implements NotificationStrategyInterface
{
    public function getActiveDocuments(User $user): Collection
    {
        return Document::with(['type', 'department', 'currentHolderDepartment', 'submitter'])
            ->whereNotIn(DB::raw('LOWER(status)'), ['completed', 'archived', 'vetoed'])
            ->where(function ($q) use ($user) {
                $q->whereIn('document_id', Document::query()->personallyInvolving($user)->select('documents.document_id'))
                  // Fixed-flow documents at the Mayor's stage with no named holder (routed ones count only when on the route)
                  ->orWhere(fn ($stage) => $stage->whereIn('current_step_index', [4, 5, 6])->where('route_based', false)->whereNull('current_holder_id'));
            })
            ->get();
    }
}
