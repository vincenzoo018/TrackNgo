<?php

namespace App\Services\Document;

use App\Contracts\AuditTrailServiceInterface;
use App\Models\Document;
use App\Models\DocumentRouteStop;
use App\Models\DocumentSignatory;
use App\Models\RoutingSlip;
use App\Models\User;
use App\Services\NotificationService;
use Illuminate\Auth\Access\AuthorizationException;
use Illuminate\Support\Facades\DB;
use Illuminate\Validation\ValidationException;

/**
 * Reroute at the Mayor's step (the only place a route may change after filing): the Mayor, or an Executive Assistant
 * acting for the Mayor, holding a document at the Mayor's step can
 *  - add a signer:  sign / approve now and send it to someone the route did not include (e.g. the Mayor signs and
 *                   the Executive Assistant signs too); after that person the route continues as filed
 *  - pass it on:    hand the Mayor's step to someone else without signing. To the Mayor or an Executive Assistant it
 *                   stays the Mayor's step (the assistant then signs by authority of the City Mayor); to anyone else
 *                   that person takes the step over and signs (or reviews) in the Mayor's place.
 */
class MayorRerouteService
{
    public const ADD = 'add';
    public const PASS = 'pass';

    /** Never on a route (StoreDocumentRequest::NOT_ON_ROUTE_ROLES) */
    private const NOT_ON_ROUTE_ROLES = ['Receiving Clerk', 'Admin', 'CART'];

    public function __construct(
        protected MayorDesk $desk,
        protected DocumentService $documents,
        protected DocumentWorkflowService $workflow,
        protected DocumentRoute $route,
        protected AuditTrailServiceInterface $auditTrail,
    ) {}

    /**
     * @param  array{mode: string, user_id: int, signs?: bool, remarks?: ?string, stamp_attachments?: array}  $data
     */
    public function reroute(Document $document, User $actor, array $data, ?string $ip = null): Document
    {
        $official = $this->desk->officialFor($document);
        if (!$official || !$this->desk->canAct($document, $actor)) {
            throw new AuthorizationException("Reroute is only for a document waiting at the Mayor's step, by the Mayor or the Executive Assistant.");
        }

        $target = User::with(['role', 'department'])->find($data['user_id']);
        $signs = (bool) ($data['signs'] ?? true);
        $remarks = trim((string) ($data['remarks'] ?? '')) ?: null;
        $this->ensureEligible($target, $actor, $signs);
        $officialStop = $document->routeStops()->where('user_id', $official->id)->whereNull('approved_at')->first();
        $later = $document->routeStops()->whereNull('approved_at')->where('route_stop_id', '!=', $officialStop->route_stop_id)->pluck('user_id')->map(fn ($id) => (int) $id);
        // One signature per person on a document
        $handOnly = $data['mode'] === self::PASS && $this->desk->isMember($target);
        if ($signs && !$handOnly && $document->signatories()->where('user_id', $target->id)->exists()) {
            throw ValidationException::withMessages(['user_id' => "{$target->name} is already a signatory of this document. Choose Reviews instead, or someone else."]);
        }

        return $data['mode'] === self::ADD
            ? $this->addSigner($document, $actor, $official, $officialStop, $target, $signs, $remarks, $later->all(), (array) ($data['stamp_attachments'] ?? []), $ip)
            : $this->pass($document, $actor, $official, $officialStop, $target, $signs, $remarks, $later->all(), $ip);
    }

    /** Sign / approve the Mayor's step now, with $target added right after it */
    private function addSigner(Document $document, User $actor, User $official, DocumentRouteStop $officialStop, User $target, bool $signs, ?string $remarks, array $later, array $stampAttachments, ?string $ip): Document
    {
        if ((int) $target->id === (int) $actor->id) {
            throw ValidationException::withMessages(['user_id' => 'Choose someone else to sign after you.']);
        }
        // An assistant signs this step for the Mayor; for the Mayor to sign it personally, pass it instead
        if ((int) $target->id === (int) $official->id) {
            throw ValidationException::withMessages(['user_id' => "This is {$official->name}'s step already. To have the Mayor sign it personally, use Pass without signing."]);
        }
        if (in_array((int) $target->id, $later, true)) {
            throw ValidationException::withMessages(['user_id' => "{$target->name} is already further on this route."]);
        }
        $this->desk->ensureAssistantMay($document, $actor, 'approveRoute');

        return DB::transaction(function () use ($document, $actor, $official, $officialStop, $target, $signs, $remarks, $stampAttachments, $ip) {
            $this->insertStopAfter($document, $officialStop, $target, $signs);

            $this->auditTrail->logDocumentAction(
                document: $document,
                action: 'Route Changed',
                description: "{$actor->name} added {$target->name}" . ($target->role_label ? " ({$target->role_label})" : '')
                    . ' to the route after ' . ((int) $actor->id === (int) $official->id ? 'their own step' : "{$official->name}'s step")
                    . ', for ' . ($signs ? 'signature' : 'approval') . '.' . ($remarks ? " Remarks: {$remarks}" : ''),
                actor: $actor,
                ipAddress: $ip
            );

            // Signs (or approves) the Mayor's step as usual; the next stop is now the person just added
            return $this->documents->executeWorkflowAction((int) $document->document_id, 'approveRoute', [
                'remarks'           => $remarks,
                'stamp_attachments' => $stampAttachments,
            ], $actor, $ip);
        });
    }

    /** Hand the Mayor's step to $target without signing it */
    private function pass(Document $document, User $actor, User $official, DocumentRouteStop $officialStop, User $target, bool $signs, ?string $remarks, array $later, ?string $ip): Document
    {
        if ((int) $target->id === (int) $actor->id) {
            throw ValidationException::withMessages(['user_id' => 'It is already with you.']);
        }

        // To the Mayor or an Executive Assistant: it stays the Mayor's step, only the hands change
        if ($this->desk->isMember($target)) {
            $heldFor = $this->desk->isAssistant($target) ? (int) $official->id : 0;
            if ((int) $document->current_holder_id === (int) $target->id && (int) $document->held_for_user_id === $heldFor) {
                throw ValidationException::withMessages(['user_id' => "It is already with {$target->name}."]);
            }

            return DB::transaction(function () use ($document, $actor, $official, $target, $remarks, $ip) {
                $columns = $this->desk->isAssistant($target)
                    ? ['current_holder_id' => $target->id, 'current_holder_department_id' => $target->department_id, 'held_for_user_id' => $official->id]
                    : ['current_holder_id' => $official->id, 'current_holder_department_id' => $official->department_id, 'held_for_user_id' => null];
                $this->handOver($document, $actor, $target, $columns,
                    "Passed by {$actor->name} for the Mayor's step" . ($this->desk->isAssistant($target) ? ' (to sign by authority of the City Mayor).' : '.'),
                    $remarks, $ip);

                return $document->fresh();
            });
        }

        if (in_array((int) $target->id, $later, true)) {
            throw ValidationException::withMessages(['user_id' => "{$target->name} is already further on this route. Choose someone else, or approve it to send it on."]);
        }
        // An ordinance / resolution stays the Mayor's to sign or veto (LGC Sec. 54): nobody else takes that step over
        $document->loadMissing('type');
        if ($document->requiresMayoralAction()) {
            throw ValidationException::withMessages(['user_id' => 'An ordinance or resolution is signed or vetoed by the City Mayor personally (LGC Sec. 54). It can only be passed to the Mayor or an Executive Assistant.']);
        }

        return DB::transaction(function () use ($document, $actor, $official, $officialStop, $target, $signs, $remarks, $ip) {
            // They take the Mayor's place on the route, and as signatory when they sign
            $officialStop->update(['user_id' => $target->id, 'signs' => $signs]);
            $signatory = $document->signatories()->where('user_id', $official->id)->whereNull('signed_at')->first();
            if ($signs) {
                $signatory
                    ? $signatory->update(['user_id' => $target->id])
                    : DocumentSignatory::create(['document_id' => $document->document_id, 'user_id' => $target->id, 'sign_order' => (int) $document->signatories()->max('sign_order') + 1]);
                $document->forceFill(['requires_signature' => true])->save();
            } else {
                $signatory?->delete();
            }

            $delivery = $this->workflow->deliveryTo($target, $document->current_holder_department_id);
            $this->handOver($document, $actor, $target, $delivery['columns'],
                "Passed by {$actor->name} without signing: {$target->name} " . ($signs ? 'signs' : 'approves') . " in place of {$official->name}." . $delivery['note'],
                $remarks, $ip, $delivery['holder']);

            return $document->fresh();
        });
    }

    /** Move the document to $target (a routing slip, the trail, a notification) */
    private function handOver(Document $document, User $actor, User $target, array $columns, string $instruction, ?string $remarks, ?string $ip, ?User $holder = null): void
    {
        $holder ??= User::find($columns['current_holder_id']) ?? $target;
        RoutingSlip::create([
            'document_id'          => $document->document_id,
            'tracking_number'      => $document->tracking_number ?: ('PENDING-' . $document->reference_number),
            'from_user_id'         => $actor->id,
            'from_department_id'   => $document->current_holder_department_id ?? $actor->department_id,
            'to_user_id'           => $holder->id,
            'target_department_id' => $columns['current_holder_department_id'] ?? $holder->department_id,
            'sender_name'          => $actor->name,
            'action'               => 'forward',
            'instruction'          => $instruction . ($remarks ? " Remarks: {$remarks}" : ''),
            'status'               => 'pending',
            'date_received'        => now(),
        ]);

        $document->update(['status' => 'Sent'] + $columns);

        $this->auditTrail->logDocumentAction(
            document: $document,
            action: 'Route Changed',
            description: $instruction . ($remarks ? " Remarks: {$remarks}" : ''),
            actor: $actor,
            ipAddress: $ip
        );

        NotificationService::triggerDocumentReceiptNotification(
            document: $document,
            targetUserId: $holder->id,
            targetDeptId: $holder->department_id,
            targetRole: $holder->role?->role_name,
            sender: $actor
        );

        $this->route->sync($document);
    }

    /** A new stop right after $after (the stops behind it move one place down, last first: positions are unique) */
    private function insertStopAfter(Document $document, DocumentRouteStop $after, User $target, bool $signs): void
    {
        DocumentRouteStop::where('document_id', $document->document_id)
            ->where('position', '>', $after->position)
            ->orderByDesc('position')
            ->get()
            ->each(fn (DocumentRouteStop $stop) => $stop->update(['position' => $stop->position + 1]));

        DocumentRouteStop::create([
            'document_id' => $document->document_id,
            'user_id'     => $target->id,
            'position'    => $after->position + 1,
            'signs'       => $signs,
        ]);

        if ($signs) {
            $order = (int) ($document->signatories()->where('user_id', $after->user_id)->value('sign_order') ?? $document->signatories()->max('sign_order'));
            DocumentSignatory::where('document_id', $document->document_id)->where('sign_order', '>', $order)->increment('sign_order');
            DocumentSignatory::create(['document_id' => $document->document_id, 'user_id' => $target->id, 'sign_order' => $order + 1]);
            $document->forceFill(['requires_signature' => true])->save();
        }
    }

    private function ensureEligible(?User $target, User $actor, bool $signs): void
    {
        if (!$target || !$target->is_active) {
            throw ValidationException::withMessages(['user_id' => 'Choose an active account.']);
        }
        if (in_array($target->role?->role_name, self::NOT_ON_ROUTE_ROLES, true)) {
            throw ValidationException::withMessages(['user_id' => "{$target->name} ({$target->role_label}) cannot be on a route; only officials who review or sign documents can."]);
        }
        if (!$target->department_id) {
            throw ValidationException::withMessages(['user_id' => "{$target->name} has no office assigned yet."]);
        }
        if ($signs && empty($target->signature)) {
            throw ValidationException::withMessages(['user_id' => "{$target->name} has no registered signature yet. Choose Reviews, or ask HR to add it."]);
        }
    }
}
