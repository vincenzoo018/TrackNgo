<?php

namespace App\Services\Notification\Strategies;

use App\Contracts\NotificationStrategyInterface;
use App\Models\Document;
use App\Models\User;
use Illuminate\Support\Collection;
use Illuminate\Support\Facades\DB;

/**
 * Deadline notices: open documents the clerk personally takes part in, and the Receiving queue every clerk works on
 * (external documents waiting to be registered or released)
 */
class ReceivingNotificationStrategy implements NotificationStrategyInterface
{
    public function getActiveDocuments(User $user): Collection
    {
        return Document::with(['type', 'department', 'currentHolderDepartment', 'submitter'])
            ->whereNotIn(DB::raw('LOWER(status)'), ['completed', 'archived', 'vetoed'])
            ->where(function ($q) use ($user) {
                $q->whereIn('document_id', Document::query()->personallyInvolving($user)->select('documents.document_id'))
                  ->orWhere('status', 'pending_registration')
                  ->orWhere('status', 'approved');
            })
            ->get();
    }
}
