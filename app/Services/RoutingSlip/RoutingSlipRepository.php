<?php

namespace App\Services\RoutingSlip;

use App\Models\Document;
use App\Models\RoutingSlip;
use App\Models\User;
use Illuminate\Support\Collection;

class RoutingSlipRepository
{
    /**
     * Query routing slips scoped to the authorized user's role and departmental access.
     *
     * @param User $user
     * @return Collection<RoutingSlip>
     */
    /** What the slip pages show about each slip */
    private const RELATIONS = [
        'document.department',
        'document.type',
        'document.submitter.role',
        'fromUser.role',
        'fromUser.department',
        'toUser.role',
        'toUser.department',
        'fromDepartment',
        'targetDepartment',
        'receiver',
    ];

    /**
     * QR Codes page: the slips of the documents the user personally took part in (Document::scopePersonallyInvolving);
     * the Administrator sees every one. Someone outside a document's process never sees its QR codes, even if the
     * document belongs to their office.
     *
     * @return Collection<int, RoutingSlip>
     */
    public function getSlipsOfInvolvedDocuments(User $user): Collection
    {
        $query = RoutingSlip::with(self::RELATIONS);

        if (!$user->hasRole('Admin')) {
            $query->whereIn('document_id', Document::personallyInvolving($user)->select('document_id'));
        }
        // The Receiving Clerk sees no routing slips of internal documents (record only, see Document::isRecordOnlyFor)
        if ($user->hasRole('Receiving Clerk')) {
            $query->whereHas('document', fn ($d) => $d->where('is_internal', false));
        }

        return $query->orderBy('slip_id', 'desc')->get();
    }

    public function getSlipsForUser(User $user): Collection
    {
        $isFullAccess = $user->hasFullAccess();

        $query = RoutingSlip::with(self::RELATIONS);

        if (!$isFullAccess) {
            $query->where(function ($q) use ($user) {
                // Slips they sent or received, and the slips of documents they personally take part in; slips merely
                // from or to their office are not enough
                $q->where('from_user_id', $user->id)
                  ->orWhere('to_user_id', $user->id)
                  ->orWhereIn('document_id', Document::query()->personallyInvolving($user)->select('documents.document_id'));
            });
        }

        // The Receiving Clerk sees no routing slips of internal documents (record only, see Document::isRecordOnlyFor)
        if ($user->hasRole('Receiving Clerk')) {
            $query->where(fn ($q) => $q->whereNull('document_id')->orWhereHas('document', fn ($d) => $d->where('is_internal', false)));
        }

        return $query->orderBy('slip_id', 'desc')->get();
    }
}
