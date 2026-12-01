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
                // User is directly involved as sender or recipient
                $q->where('from_user_id', $user->id)
                  ->orWhere('to_user_id', $user->id);

                // Department involvement (origin or destination)
                if ($user->department_id) {
                    $q->orWhere('from_department_id', $user->department_id)
                      ->orWhere('target_department_id', $user->department_id);
                }

                // Relevant to user's documents (submitted or held)
                $q->orWhereHas('document', function ($docQuery) use ($user) {
                    $docQuery->where('submitted_by', $user->id)
                             ->orWhere('current_holder_id', $user->id);

                    if ($user->department_id) {
                        $docQuery->orWhere('department_id', $user->department_id)
                                 ->orWhere('current_holder_department_id', $user->department_id);
                    }
                });
            });
        }

        // The Receiving Clerk sees no routing slips of internal documents (record only, see Document::isRecordOnlyFor)
        if ($user->hasRole('Receiving Clerk')) {
            $query->where(fn ($q) => $q->whereNull('document_id')->orWhereHas('document', fn ($d) => $d->where('is_internal', false)));
        }

        return $query->orderBy('slip_id', 'desc')->get();
    }
}
