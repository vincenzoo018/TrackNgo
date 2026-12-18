<?php

namespace App\Services\Document;

use App\Models\Document;
use App\Models\User;
use Illuminate\Support\Collection;

class DocumentRepository
{
    /**
     * Documents the user may list (see Document::scopePersonallyInvolving).
     */
    public function getDocumentsForUser(User $user): Collection
    {
        $query = Document::with(['submitter', 'department', 'type', 'currentHolder', 'currentHolderDepartment']);

        // The documents the user personally takes part in (the Admin and CART: all)
        if (!$user->hasFullAccess()) {
            $query->personallyInvolving($user);
        }

        return $query->orderBy('created_at', 'desc')->get();
    }

    /**
     * Find document by ID with full relations loaded.
     */
    public function findWithRelations(int $id): Document
    {
        return Document::with([
            'submitter',
            'department',
            'type',
            'currentHolder',
            'currentHolderDepartment',
            'routingSlips',
            'auditTrails.user',
            'signatures.signer',
            'attachments',
            'comments.user',
        ])->findOrFail($id);
    }
}
