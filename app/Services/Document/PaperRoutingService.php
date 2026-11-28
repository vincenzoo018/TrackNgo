<?php

namespace App\Services\Document;

use App\Contracts\AuditTrailServiceInterface;
use App\Models\Document;
use App\Models\RoutingSlip;
use App\Models\User;
use App\Services\Email\DocumentEmailNotifier;
use App\Services\NotificationService;
use App\Services\Oic\OicService;
use App\Services\Sms\DocumentSmsNotifier;
use Illuminate\Support\Facades\DB;
use Illuminate\Validation\ValidationException;

/**
 * Paper-only documents (documents.is_physical): thick originals that are not uploaded. A routing slip with a QR is
 * printed and travels with the paper along the route chosen at filing, and every stop scans it in on arrival:
 *
 *  - The QR is the public tracking link (…/track?tn=RS-2026-0042); TrackNgo's scanner reads it and offers
 *    "Document Received" to whoever may take it in: the person it is with, anyone in their office, or their
 *    Officer-in-Charge. Receiving keeps the person on the route as the holder (an office-mate receives for them).
 *  - Only with the paper in hand can the holder Forward it to the next person, Return it to its creator, Complete it
 *    (last stop of an internal document) or Release it (Receiving, external). Each leaves the paper "on the way" again.
 *  - A holder who hands the paper on without tapping Forward does not block it: the next person on the route may
 *    still scan it in, and the holder's step is closed as "Forwarded (not confirmed)".
 */
class PaperRoutingService
{
    /** Workflow actions that need the paper on the holder's desk */
    private const IN_HAND_ACTIONS = ['approveRoute', 'return', 'resubmit', 'releaseToApplicant', 'veto'];

    /** Not for paper: receiving is done by scanning the QR, and there is no file to sign or manual re-routing */
    private const NOT_FOR_PAPER = ['receive', 'accept', 'review', 'endorse', 'forward', 'approveAndRouteToReceiving'];

    /** Statuses in which the paper is still on its way to the person it was sent to */
    private const SENT_STATUSES = ['sent', 'submitted', 'pending', 'forwarded', 'endorsed', 'registered'];

    public function __construct(
        protected DocumentRoute $route,
        protected DocumentWorkflowService $workflow,
        protected OicService $oic,
        protected MayoralActionService $mayoral,
        protected AuditTrailServiceInterface $audit,
        protected DocumentSmsNotifier $sms,
        protected DocumentEmailNotifier $email
    ) {}

    /**
     * The tracking number in whatever the scanner read: the QR link (…/track?tn=RS-2026-0042) or the number itself.
     */
    public static function codeFrom(string $scanned): ?string
    {
        $scanned = trim($scanned);
        $query = parse_url($scanned, PHP_URL_QUERY);
        if (is_string($query)) {
            parse_str($query, $params);
            if (!empty($params['tn']) && is_string($params['tn'])) {
                $scanned = $params['tn'];
            }
        }
        $code = strtoupper(trim(rawurldecode($scanned)));

        return preg_match('/^[A-Z0-9][A-Z0-9-]{2,49}$/', $code) ? $code : null;
    }

    public function find(string $code): ?Document
    {
        return Document::where('tracking_number', $code)->orWhere('reference_number', $code)->first();
    }

    /** Where the document is now: compared before and after a workflow action (see afterAction) */
    public function place(Document $document): array
    {
        return [
            (int) $document->current_holder_id,
            (int) $document->current_holder_department_id,
            strtolower((string) $document->status),
        ];
    }

    /** Refuse workflow actions that do not fit a paper document, or that need the paper in hand when it is not */
    public function ensureActionAllowed(Document $document, string $action): void
    {
        if (in_array($action, self::NOT_FOR_PAPER, true)) {
            throw ValidationException::withMessages([
                'paper' => 'This is a paper-only document. Scan the QR on its routing slip to receive it, then forward it from here.',
            ]);
        }
        if (in_array($action, self::IN_HAND_ACTIONS, true) && !$document->paper_received_at && !$document->isClosed()) {
            throw ValidationException::withMessages([
                'paper' => 'The paper has not been scanned in yet. Scan the QR on its routing slip when it reaches you.',
            ]);
        }
    }

    /** The paper left the desk (forwarded, returned, resent, completed): it is on its way until the next scan */
    public function afterAction(Document $document, array $placeBefore): void
    {
        if ($this->place($document) === $placeBefore) {
            return;
        }
        $handedOver = [(int) $document->current_holder_id, (int) $document->current_holder_department_id] !== array_slice($placeBefore, 0, 2);
        // Kept for correction by its own creator, or closed where it is: the paper never moved
        if (!$handedOver && !$document->isClosed()) {
            return;
        }
        $document->forceFill(['paper_received_at' => null, 'paper_received_by' => null])->saveQuietly();
    }

    /**
     * Whether $user may scan this paper in now, and how:
     *  holder: it is with them, their office or the official they are Officer-in-Charge for;
     *  next:   the holder handed it on without tapping Forward and $user is (or receives for) the next person.
     *
     * @return array{allowed: bool, mode: ?string, note: ?string, reason: ?string}
     */
    public function receiveCheck(Document $document, User $user): array
    {
        $deny = fn (string $reason) => ['allowed' => false, 'mode' => null, 'note' => null, 'reason' => $reason];
        $document->loadMissing(['currentHolder.department', 'currentHolderDepartment', 'heldFor', 'paperReceiver']);

        if (!$document->is_physical) {
            return $deny('This document was uploaded to TrackNgo, so there is no paper to scan in. Open it to act on it.');
        }
        if ($document->isClosed()) {
            return $deny('This document is already ' . (strtolower((string) $document->status) === Document::STATUS_VETOED ? 'vetoed and closed.' : 'completed.'));
        }
        if ($user->hasRole('CART')) {
            return $deny('CART monitors documents only; the offices on the route receive the paper.');
        }

        $holder = $document->currentHolder;
        $holderLabel = $this->label($holder, $document->currentHolderDepartment?->department_name);
        $forHolder = $this->receivesForHolder($document, $user);
        $missed = $this->missedForward($document);
        // The next person on the route scanning it themselves takes it in at their own step, even when they work in
        // the holder's office (an office-mate who is not next receives it for the holder instead)
        $asNext = $missed && $this->receivesForMissed($missed, $user)
            && (!$forHolder || $this->isPersonallyNext($missed, $user));

        if ($asNext) {
            return [
                'allowed' => true,
                'mode'    => 'next',
                'note'    => "{$holderLabel} has not tapped Forward. Receiving it closes their step as \"Forwarded (not confirmed)\".",
                'reason'  => null,
            ];
        }

        if ($forHolder) {
            if ($document->paper_received_at) {
                return $deny('Already received by ' . ($document->paperReceiver?->name ?? 'its holder')
                    . ' on ' . $document->paper_received_at->format('M d, Y h:i A') . '.');
            }
            $returned = strtolower((string) $document->status) === 'returned';

            return [
                'allowed' => true,
                'mode'    => 'holder',
                'note'    => match (true) {
                    $holder && (int) $holder->id !== (int) $user->id => "You receive it for {$holder->name}.",
                    $returned                                        => 'It was returned to you for correction.',
                    default                                          => null,
                },
                'reason'  => null,
            ];
        }

        if (strtolower((string) $document->status) === 'returned') {
            return $deny("This paper was returned to {$holderLabel} for correction. It comes back to the route once they resend it.");
        }

        return $deny("This paper is addressed to {$holderLabel}. Only they, someone in their office or their Officer-in-Charge can receive it.");
    }

    /** Scan the paper in at its current stop (or, when the holder forgot to forward it, at the next one) */
    public function receive(Document $document, User $actor, ?string $ip = null): Document
    {
        return DB::transaction(function () use ($document, $actor, $ip) {
            $document = Document::lockForUpdate()->findOrFail($document->document_id);
            $check = $this->receiveCheck($document, $actor);
            if (!$check['allowed']) {
                throw ValidationException::withMessages(['paper' => $check['reason']]);
            }

            if ($check['mode'] === 'next') {
                $this->closeUnconfirmed($document, $actor, $ip);
                $document->refresh();
            }
            $this->markReceived($document, $actor, $ip);

            if ($document->route_based) {
                $this->route->sync($document);
            }

            return $document->fresh();
        });
    }

    /**
     * What the document page shows for a paper document: what the bundle holds, whether it is on the desk or on the
     * way, and whether this viewer may scan it in.
     */
    public function present(Document $document, User $viewer): ?array
    {
        if (!$document->is_physical) {
            return null;
        }
        $document->loadMissing('paperReceiver');
        $check = $this->receiveCheck($document, $viewer);

        return [
            'contents'     => $document->contentsVisibleTo($viewer) ? $document->paper_contents : null,
            'in_hand'      => $document->paper_received_at !== null,
            'received_by'  => $document->paperReceiver?->name,
            'received_at'  => $document->paper_received_at?->toIso8601String(),
            'can_receive'  => $check['allowed'],
            'receive_note' => $check['note'],
        ];
    }

    /** What the scanner shows after reading a QR */
    public function lookup(Document $document, User $viewer): array
    {
        $document->loadMissing(['type', 'currentHolder.department', 'currentHolderDepartment', 'paperReceiver']);
        $check = $this->receiveCheck($document, $viewer);
        $canOpen = $document->contentsVisibleTo($viewer) && !$document->isRecordOnlyFor($viewer);

        return [
            'document_id'      => $document->document_id,
            'tracking_number'  => $document->tracking_number,
            'reference_number' => $document->reference_number,
            'title'            => $document->visibleTitle($viewer),
            'type'             => $document->type?->type_name,
            'status'           => $document->status,
            'is_physical'      => (bool) $document->is_physical,
            'is_closed'        => $document->isClosed(),
            'paper_contents'   => $canOpen ? $document->paper_contents : null,
            'holder'           => $document->currentHolder?->name,
            'holder_office'    => $document->currentHolder?->department?->department_name ?? $document->currentHolderDepartment?->department_name,
            'in_hand'          => $document->paper_received_at !== null,
            'received_by'      => $document->paperReceiver?->name,
            'received_at'      => $document->paper_received_at?->toIso8601String(),
            'can_receive'      => $check['allowed'],
            'receive_note'     => $check['note'],
            'message'          => $check['reason'],
            'url'              => "/documents/{$document->document_id}",
        ];
    }

    /** $user may take the paper in for whoever has it now: themselves, their office, or as their Officer-in-Charge */
    private function receivesForHolder(Document $document, User $user): bool
    {
        if ($document->currentHolder) {
            return $this->receivesFor($document->currentHolder, $user)
                // Held by an OIC for an absent official: the official's own office takes the paper in too
                || ($document->heldFor && $this->receivesFor($document->heldFor, $user));
        }

        // With an office, nobody in particular
        return $document->current_holder_department_id
            && (int) $document->current_holder_department_id === (int) $user->department_id;
    }

    private function receivesFor(User $official, User $user): bool
    {
        if ((int) $official->id === (int) $user->id) {
            return true;
        }
        if ($official->department_id && (int) $official->department_id === (int) $user->department_id) {
            return true;
        }

        return (int) $this->oic->activeFor($official)?->designated_user_id === (int) $user->id;
    }

    /**
     * The holder still has a step open on the route but the paper may already have moved on: who comes next
     * (the next person on the route, or Receiving after the last person of an external document).
     *
     * @return array{stop: \App\Models\DocumentRouteStop, holder: User, acting_as: User, next: ?User, to_receiving: bool}|null
     */
    private function missedForward(Document $document): ?array
    {
        $status = strtolower((string) $document->status);
        if (!$document->route_based || in_array($status, ['returned', 'approved'], true) || $document->isClosed()) {
            return null;
        }
        $holder = $document->currentHolder;
        if (!$holder) {
            return null;
        }
        $actingAs = $this->oic->actingFor($document, $holder) ?? $holder;
        $stop = $this->route->pendingStopFor($document, $actingAs);
        if (!$stop) {
            return null;
        }
        $next = $this->route->nextAfter($document, $actingAs);
        if (!$next && $document->is_internal) {
            // Completing an internal document is the last person's own decision
            return null;
        }

        return ['stop' => $stop, 'holder' => $holder, 'acting_as' => $actingAs, 'next' => $next?->user, 'to_receiving' => $next === null];
    }

    private function receivesForMissed(array $missed, User $user): bool
    {
        return $missed['to_receiving']
            ? $user->hasRole('Receiving Clerk')
            : $missed['next'] && $this->receivesFor($missed['next'], $user);
    }

    /** $user is the next person themselves (or their Officer-in-Charge), not just someone in their office */
    private function isPersonallyNext(array $missed, User $user): bool
    {
        if ($missed['to_receiving']) {
            return $user->hasRole('Receiving Clerk');
        }
        $next = $missed['next'];

        return $next && ((int) $next->id === (int) $user->id
            || (int) $this->oic->activeFor($next)?->designated_user_id === (int) $user->id);
    }

    /** The holder handed the paper on without tapping Forward: close their step and move the document to the scanner's stop */
    private function closeUnconfirmed(Document $document, User $scanner, ?string $ip): void
    {
        $missed = $this->missedForward($document);
        /** @var User $holder */
        $holder = $missed['holder'];
        $actingFor = (int) $missed['acting_as']->id !== (int) $holder->id ? $missed['acting_as'] : null;
        $missed['stop']->update(['approved_at' => now(), 'unconfirmed' => true]);
        $fromDeptId = $document->current_holder_department_id ?? $holder->department_id;

        if ($missed['to_receiving']) {
            RoutingSlip::create([
                'document_id'          => $document->document_id,
                'tracking_number'      => $document->tracking_number,
                'from_user_id'         => $holder->id,
                'from_department_id'   => $fromDeptId,
                'to_user_id'           => $scanner->id,
                'target_department_id' => $scanner->department_id,
                'sender_name'          => $holder->name,
                'action'               => 'forward',
                'instruction'          => "Forwarded (not confirmed): {$holder->name} did not tap Forward; {$scanner->name} scanned the paper in at Receiving for release.",
                'status'               => 'pending',
                'date_received'        => now(),
                'acting_for_user_id'   => $actingFor?->id,
            ]);
            $document->update([
                'status'                       => 'approved',
                'current_holder_id'            => $scanner->id,
                'current_holder_department_id' => $scanner->department_id,
                'held_for_user_id'             => null,
            ]);
            $where = 'Receiving for release';
            $this->sms->readyForPickup($document);
            $this->email->readyForPickup($document);
        } else {
            $nextUser = $missed['next'];
            $delivery = $this->workflow->deliveryTo($nextUser, $nextUser->department_id ?? $fromDeptId);
            RoutingSlip::create([
                'document_id'          => $document->document_id,
                'tracking_number'      => $document->tracking_number,
                'from_user_id'         => $holder->id,
                'from_department_id'   => $fromDeptId,
                'to_user_id'           => $delivery['holder']?->id,
                'target_department_id' => $delivery['columns']['current_holder_department_id'],
                'sender_name'          => $holder->name,
                'action'               => 'route',
                'instruction'          => "Forwarded (not confirmed): {$holder->name} did not tap Forward; {$scanner->name} scanned the paper in." . $delivery['note'],
                'status'               => 'pending',
                'date_received'        => now(),
                'acting_for_user_id'   => $actingFor?->id,
            ]);
            $document->update(['status' => 'Sent'] + $delivery['columns']);
            $this->mayoral->markReceived($document, $nextUser, $scanner);
            $where = $delivery['holder']?->name ?? $nextUser->name;
        }

        $this->audit->logDocumentAction(
            document: $document,
            action: 'Forward',
            description: "Forwarded (not confirmed): {$holder->name} handed the paper on without tapping Forward. "
                . "Their step was closed when {$scanner->name} scanned it in ({$where}).",
            actor: $scanner,
            ipAddress: $ip
        );
    }

    private function markReceived(Document $document, User $actor, ?string $ip): void
    {
        $holder = $document->currentHolder()->first();
        $status = strtolower((string) $document->status);

        $document->update([
            'paper_received_at' => now(),
            'paper_received_by' => $actor->id,
        ] + (in_array($status, self::SENT_STATUSES, true) ? ['status' => 'Received'] : []));

        // The hop that brought it here
        RoutingSlip::where('document_id', $document->document_id)
            ->whereNotIn('action', DocumentWorkflowService::SYSTEM_SLIP_ACTIONS)
            ->orderByDesc('slip_id')
            ->first()
            ?->update(['received_by' => $actor->id, 'received_at' => now()]);

        $forSomeoneElse = $holder && (int) $holder->id !== (int) $actor->id;
        $this->audit->logDocumentAction(
            document: $document,
            action: 'Received',
            description: "Paper received by {$actor->name} (routing slip QR scanned)"
                . ($forSomeoneElse ? " for {$holder->name}" : '')
                . ($status === 'returned' ? ', back for correction' : '') . '.',
            actor: $actor,
            ipAddress: $ip
        );

        // The creator follows their paper along the route
        if ($document->submitted_by && (int) $document->submitted_by !== (int) $actor->id) {
            NotificationService::triggerDocumentReceiptNotification(
                document: $document,
                targetUserId: (int) $document->submitted_by,
                sender: $actor,
                title: "Paper Received by {$actor->name}"
            );
        }
    }

    private function label(?User $user, ?string $office): string
    {
        if (!$user) {
            return $office ?? 'another office';
        }
        $userOffice = $user->department?->department_name ?? $office;

        return $userOffice ? "{$user->name} ({$userOffice})" : $user->name;
    }
}
