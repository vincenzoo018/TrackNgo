<?php

namespace App\Services\Audit;

use App\Models\AuditTrail;
use App\Models\Document;
use App\Models\User;
use Illuminate\Support\Collection;

class AuditTrailRepository
{
    /**
     * Get system trail logs scoped to the user's role.
     */
    public function getSystemLogs(User $user, bool $isFullAccess, int $limit = 200): Collection
    {
        $query = AuditTrail::with(['user.role', 'user.department'])
            ->where('category', 'system');

        if (!$isFullAccess) {
            $query->where('user_id', $user->id);
        }

        return $query->orderBy('timestamp', 'desc')->take($limit)->get();
    }

    /**
     * Get action trail logs scoped to the user's role.
     */
    public function getActionLogs(User $user, bool $isFullAccess, int $limit = 300): Collection
    {
        $query = AuditTrail::with(['user.role', 'user.department', 'document.department'])
            ->where('category', 'action');

        if (!$isFullAccess) {
            $query->where(function ($q) use ($user) {
                // User's own workflow actions
                $q->where('user_id', $user->id)
                    // OR events of documents they personally take part in (not merely their office's)
                    ->orWhereIn('document_id', Document::query()->personallyInvolving($user)->select('documents.document_id'));
            });
        }

        // The Receiving Clerk sees no trail of internal documents (record only, see Document::isRecordOnlyFor)
        if ($user->hasRole('Receiving Clerk')) {
            $query->where(fn ($q) => $q->whereNull('document_id')->orWhereHas('document', fn ($d) => $d->where('is_internal', false)));
        }

        return $query->orderBy('timestamp', 'desc')->take($limit)->get();
    }
}
