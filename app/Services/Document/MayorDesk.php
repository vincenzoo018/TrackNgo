<?php

namespace App\Services\Document;

use App\Models\Document;
use App\Models\OicDesignation;
use App\Models\User;
use Illuminate\Validation\ValidationException;

/**
 * The Mayor's desk: a document waiting at the City Mayor's step of its route can be handled by the Mayor or by any
 * Executive Assistant (an account whose custom role is of the "Mayor's Office" type, see App\Support\RoleCatalog).
 *
 * Whoever acts takes the document first (claim): the Mayor holds it as usual; an assistant holds it for the Mayor
 * (held_for_user_id), exactly as an Officer-in-Charge would, so the route, the signatures, the routing slip and the
 * audit trail all record that the step was done for the Mayor. The assistant's signature is stamped with the
 * capacity "By authority of the City Mayor". Unlike an OIC, nothing is handed over automatically: both see it.
 *
 * Two things stay with the Mayor personally: vetoing, and approving an ordinance or resolution (LGC Sec. 54); the
 * assistant passes those up to the Mayor (Reroute → Pass).
 */
class MayorDesk
{
    public const AUTHORITY = 'By authority of the City Mayor';

    /** @var array{mayors: list<int>, assistants: list<int>}|null active members, read once per request */
    private ?array $members = null;

    /** @return array{mayors: list<int>, assistants: list<int>} */
    public function members(): array
    {
        if ($this->members !== null) {
            return $this->members;
        }

        $accounts = User::query()
            ->where('is_active', true)
            ->whereHas('role', fn ($q) => $q->where('role_name', 'Mayor'))
            ->get(['id', 'custom_role_id']);

        return $this->members = [
            'mayors'     => $accounts->whereNull('custom_role_id')->pluck('id')->map(fn ($id) => (int) $id)->values()->all(),
            'assistants' => $accounts->whereNotNull('custom_role_id')->pluck('id')->map(fn ($id) => (int) $id)->values()->all(),
        ];
    }

    /** Forget the members (an account was changed during the request, and between tests) */
    public function flush(): void
    {
        $this->members = null;
    }

    public function isAssistant(?User $user): bool
    {
        return $user !== null && in_array((int) $user->id, $this->members()['assistants'], true);
    }

    public function isMayor(?User $user): bool
    {
        return $user !== null && in_array((int) $user->id, $this->members()['mayors'], true);
    }

    /** Whether the user shares the Mayor's desk (the Mayor or an assistant) */
    public function isMember(?User $user): bool
    {
        return $this->isMayor($user) || $this->isAssistant($user);
    }

    /**
     * The Mayor whose step the document is waiting at, while it is on the desk: an open, routed (not paper-only,
     * not returned) document held by the Mayor, or by an assistant for the Mayor, whose route still waits for that
     * Mayor's approval.
     */
    public function officialFor(Document $document): ?User
    {
        if (!$document->route_based || $document->is_physical || $document->isClosed()
            || in_array(strtolower((string) $document->status), ['returned', 'approved'], true)) {
            return null;
        }

        ['mayors' => $mayors, 'assistants' => $assistants] = $this->members();
        $holderId = (int) $document->current_holder_id;
        $heldForId = (int) $document->held_for_user_id;
        $officialId = match (true) {
            $heldForId === 0 && in_array($holderId, $mayors, true)                                          => $holderId,
            $heldForId !== 0 && in_array($heldForId, $mayors, true) && in_array($holderId, $assistants, true) => $heldForId,
            default                                                                                         => null,
        };
        if (!$officialId) {
            return null;
        }
        $waiting = $document->routeStops()->where('user_id', $officialId)->whereNull('approved_at')->exists();

        return $waiting ? User::find($officialId) : null;
    }

    /** The user may act on the document now because it is on the Mayor's desk */
    public function canAct(Document $document, User $user): bool
    {
        if (!$this->isMember($user)) {
            return false;
        }
        $official = $this->officialFor($document);

        return $official !== null && ($this->isAssistant($user) || (int) $official->id === (int) $user->id);
    }

    /**
     * Before an action on the desk, the document is put in the actor's hands: the Mayor's own, or the assistant's
     * for the Mayor. Nothing changes when the actor already holds it or it is not on the desk.
     */
    public function claim(Document $document, User $actor): void
    {
        $official = $this->canAct($document, $actor) ? $this->officialFor($document) : null;
        if (!$official) {
            return;
        }

        $heldFor = (int) $actor->id === (int) $official->id ? null : $official->id;
        if ((int) $document->current_holder_id === (int) $actor->id && (int) $document->held_for_user_id === (int) $heldFor) {
            return;
        }

        $document->forceFill([
            'current_holder_id'            => $actor->id,
            'current_holder_department_id' => $actor->department_id ?? $document->current_holder_department_id,
            'held_for_user_id'             => $heldFor,
        ])->save();
        $document->unsetRelation('currentHolder');
    }

    /**
     * The standing authority an assistant acts under while holding the document for the Mayor, shaped like an OIC
     * designation (never saved) so signatures, slips and the audit trail carry it the same way.
     */
    public function authorityFor(Document $document, User $actor): ?OicDesignation
    {
        if (!$document->held_for_user_id || (int) $document->current_holder_id !== (int) $actor->id || !$this->isAssistant($actor)
            || !in_array((int) $document->held_for_user_id, $this->members()['mayors'], true)) {
            return null;
        }
        $official = User::find($document->held_for_user_id);
        if (!$official) {
            return null;
        }

        $authority = new OicDesignation([
            'designating_user_id' => $official->id,
            'designated_user_id'  => $actor->id,
            'role_covered'        => OicDesignation::ROLE_MAYOR,
            'department_id'       => $official->department_id,
        ]);
        $authority->standingTitle = $actor->role_label ?: 'Executive Assistant';
        $authority->setRelation('official', $official);
        $authority->setRelation('officer', $actor);

        return $authority;
    }

    /** "Executive Assistant, by authority of the City Mayor": how an assistant's work for the Mayor is labelled */
    public function actingLabel(User $assistant): string
    {
        return ($assistant->role_label ?: 'Executive Assistant') . ', ' . lcfirst(self::AUTHORITY);
    }

    /** Vetoing and approving an ordinance or resolution stay with the Mayor personally (LGC Sec. 54) */
    public function ensureAssistantMay(Document $document, User $actor, string $action): void
    {
        if (!$this->isAssistant($actor) || !$this->canAct($document, $actor)) {
            return;
        }
        // Formally designated Acting Mayor (OIC): acts with the Mayor's full authority
        $designation = app(\App\Services\Oic\OicService::class)->activeFor($this->officialFor($document));
        if ($designation && (int) $designation->designated_user_id === (int) $actor->id) {
            return;
        }
        $document->loadMissing('type');
        $approving = in_array($action, ['approveRoute', 'approveAndRouteToReceiving', 'endorse', 'forward', 'veto'], true);
        if ($approving && $document->requiresMayoralAction()) {
            throw ValidationException::withMessages([
                'route' => 'An ordinance or resolution is signed or vetoed by the City Mayor personally (LGC Sec. 54). Use Reroute to pass it to the Mayor.',
            ]);
        }
    }

    /**
     * What the document page needs to know about the desk for this viewer.
     *
     * @return array{official: string, official_id: int, you_assist: bool, authority: string, mayor_only: bool}|null
     */
    public function presentFor(Document $document, User $viewer): ?array
    {
        if (!$this->isMember($viewer)) {
            return null;
        }
        $official = $this->officialFor($document);
        if (!$official || !$this->canAct($document, $viewer)) {
            return null;
        }
        $document->loadMissing('type');

        return [
            'official'    => $official->name,
            'official_id' => (int) $official->id,
            'you_assist'  => $this->isAssistant($viewer),
            'authority'   => self::AUTHORITY,
            // An ordinance / resolution: the assistant cannot approve it, only pass it to the Mayor
            'mayor_only'  => $document->requiresMayoralAction(),
        ];
    }
}
