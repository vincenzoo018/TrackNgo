<?php

namespace App\Models;

use App\Casts\DateOnly;
use App\Services\Document\DocumentConfidentiality;
use Illuminate\Database\Eloquent\Builder;
use Illuminate\Database\Eloquent\Factories\HasFactory;
use Illuminate\Database\Eloquent\Model;

class Document extends Model
{
    use HasFactory;

    protected $table = 'documents';

    protected $primaryKey = 'document_id';

    /** Document files are private: served only through DocumentFileController after an access check */
    public const FILE_DISK = 'local';


    /** An ordinance / resolution vetoed by the Mayor: closed and returned to whoever filed it */
    public const STATUS_VETOED = 'vetoed';

    /** Statuses after which nothing more happens to the document */
    public const CLOSED_STATUSES = ['completed', 'released', 'archived', self::STATUS_VETOED];

    protected $fillable = [
        'reference_number',
        'tracking_number',
        'title',
        'submitted_by',
        'department_id',
        'type_id',
        'attachment_path',
        'classification',
        'urgency_justification',
        'status',
        'contact_number',
        'qr_code_path',
        'ocr_text',
        'current_step_index',
        'total_steps',
        'is_escalated',
        'arta_due_date',
        'date_filed',
        'submitted_at',
        'completed_at',
        'linked_document_id',
        'version',
        'sender',
        'current_holder_id',
        'current_holder_department_id',
        'is_internal',
        // Paper-only document (see App\Services\Document\PaperRoutingService)
        'is_physical',
        'paper_contents',
        'paper_received_at',
        'paper_received_by',
        'destination_department_id',
        'destination_user_id',
        'return_reason',
        // Why it was returned: self::RETURN_CONTENT or self::RETURN_SUPPORTING (null once resubmitted)
        'return_type',
        // Content correction: the files the returner annotated, the only ones the uploader may change (correctableFiles)
        'return_files',
        'requires_signature',
        'route_based',
        'signed_file_path',
        'signed_copy_signatures',
        'mayor_received_at',
        'mayor_action_due_date',
        'held_for_user_id',
        'release_ready_at',
    ];

    protected $casts = [
        'date_filed' => 'datetime',
        'submitted_at' => 'datetime',
        'completed_at' => 'datetime',
        'release_ready_at' => 'datetime',
        'arta_due_date' => DateOnly::class,
        'is_escalated' => 'boolean',
        'is_internal' => 'boolean',
        'is_physical' => 'boolean',
        'paper_received_at' => 'datetime',
        'requires_signature' => 'boolean',
        'route_based' => 'boolean',
        'return_files' => 'array',
        'signed_copy_signatures' => 'integer',
        'mayor_received_at' => 'datetime',
        'mayor_action_due_date' => DateOnly::class,
    ];

    /**
     * Sent with every document: lists put rush documents first and flag them. It is kept when a confidential
     * document's contents are hidden (the justification itself is not).
     */
    protected $appends = ['is_rush'];

    /** Marked "Urgent / Rush" at filing (a justification is required for it) */
    public function getIsRushAttribute(): bool
    {
        return trim((string) $this->urgency_justification) !== ''
            || strtolower((string) $this->classification) === 'urgent';
    }

    /** Status of a document approved and waiting at Receiving for release to the applicant */
    public const STATUS_APPROVED = 'approved';

    /** Returned to change the content: only after the returner annotated the file (an open anchored comment) */
    public const RETURN_CONTENT = 'content';

    /** Returned because a supporting document is missing: the correction must attach one */
    public const RETURN_SUPPORTING = 'supporting';

    public const RETURN_TYPES = [self::RETURN_CONTENT, self::RETURN_SUPPORTING];

    /**
     * The files the uploader may change while the document is returned: "main" and/or supporting file ids. A content
     * correction sends back only the files the returner annotated; a missing supporting document lets the uploader
     * attach new files and/or upload a new main document (no existing supporting file changes). Null: no limit (not
     * returned, or returned before this rule).
     *
     * @return list<string|int>|null
     */
    public function correctableFiles(): ?array
    {
        if (strtolower((string) $this->status) !== 'returned') {
            return null;
        }
        if ($this->return_type === self::RETURN_SUPPORTING) {
            return ['main'];
        }

        return $this->return_type === self::RETURN_CONTENT && is_array($this->return_files)
            ? array_map(fn ($target) => $target === 'main' ? 'main' : (int) $target, $this->return_files)
            : null;
    }

    /** Whether the uploader may change this file now: 'main' or a supporting file id */
    public function mayCorrect(string|int $target): bool
    {
        $files = $this->correctableFiles();

        return $files === null || in_array($target === 'main' ? 'main' : (int) $target, $files, true);
    }

    protected static function booted(): void
    {
        // The auto-release clock (AutoReleaseService) starts whenever a document becomes ready for release, however
        // it got there, and stops when it leaves that state (released, returned for correction, ...)
        static::saving(function (Document $document) {
            if (!$document->isDirty('status')) {
                return;
            }
            $ready = strtolower((string) $document->status) === self::STATUS_APPROVED;
            if ($ready && strtolower((string) $document->getOriginal('status')) !== self::STATUS_APPROVED) {
                $document->release_ready_at = now();
            } elseif (!$ready) {
                $document->release_ready_at = null;
            }
        });
    }

    /** The stored signed copy carries every required signature (release / completion may rely on it). */
    public function hasFinalSignedCopy(): bool
    {
        return $this->signed_file_path
            && $this->signed_copy_signatures >= $this->signatories()->count();
    }

    /**
     * Confidential contents are stripped for anyone outside the sender / route / signatories wherever the
     * document is serialized (Inertia props, JSON), so no page can leak them to the Receiving Clerk.
     */
    public function toArray()
    {
        $data = parent::toArray();
        $guard = app(DocumentConfidentiality::class);
        $hidden = !$guard->canViewContents($this, auth()->user());
        $data['is_confidential_hidden'] = $hidden;

        return $hidden ? $guard->redact($data) : $data;
    }

    public function contentsVisibleTo(?User $user = null): bool
    {
        return app(DocumentConfidentiality::class)->canViewContents($this, $user ?? auth()->user());
    }

    /** Title as the viewer may see it (hidden for confidential documents they cannot open). */
    public function visibleTitle(?User $user = null): string
    {
        return $this->contentsVisibleTo($user) ? (string) $this->title : DocumentConfidentiality::hiddenTitle($this);
    }

    /**
     * The documents an account sees in its lists, dashboards, reports and notices: only those it personally takes
     * part in (scopePersonallyInvolving). Belonging to the office that owns, holds or routed a document is not enough,
     * so a new account starts with an empty list.
     */
    public function scopeInvolving(Builder $query, User $user): Builder
    {
        return $query->personallyInvolving($user);
    }

    /**
     * Documents the user personally takes part in: filed it, holds it (or their office holds it, still open, without a
     * named person), sent / received / acted for one of its routing slips, is on its route, signs it, is its addressee,
     * or is the official an Officer-in-Charge holds it for.
     * At the Mayor's step the Mayor and the Executive Assistants share it (MayorDesk). Merely belonging to the office
     * that owns, holds or routed the document is not enough.
     */
    public function scopePersonallyInvolving(Builder $query, User $user): Builder
    {
        $id = $user->id;

        return $query->where(function (Builder $q) use ($user, $id) {
            $q->where('submitted_by', $id)
              ->orWhere('current_holder_id', $id)
              ->orWhere('destination_user_id', $id)
              ->orWhere('held_for_user_id', $id)
              ->orWhereHas('routingSlips', fn (Builder $slips) => $slips->where(function (Builder $s) use ($user, $id) {
                  $s->where('from_user_id', $id)
                    ->orWhere('to_user_id', $id)
                    ->orWhere('acting_for_user_id', $id)
                    ->orWhere('received_by', $id);
              }))
              ->orWhereHas('routeStops', fn (Builder $stops) => $stops->where('user_id', $id))
              ->orWhereHas('signatories', fn (Builder $signers) => $signers->where('user_id', $id));

            // An open document its office holds without a named person: the office's staff who were already there when
            // it reached the office have to act on it, never an account made later (see waitsInOfficeOf). Once someone
            // takes it, or it is finished, only the people who handled it keep it.
            if ($user->department_id) {
                $q->orWhere(fn (Builder $office) => $office
                    ->whereNull('current_holder_id')
                    ->where('current_holder_department_id', $user->department_id)
                    ->whereRaw('LOWER(status) NOT IN (?, ?, ?, ?)', self::CLOSED_STATUSES)
                    ->when($user->created_at, fn (Builder $since) => $since->where(fn (Builder $arrived) => $arrived
                        ->where('documents.created_at', '>=', $user->created_at)
                        ->orWhereHas('routingSlips', fn (Builder $slips) => $slips
                            ->where('routing_slips.target_department_id', $user->department_id)
                            ->where('routing_slips.created_at', '>=', $user->created_at)))));
            }

            // Waiting at a Mayor's step: an Executive Assistant may act on it for the Mayor (MayorDesk::officialFor); the
            // Mayor's own are theirs already (held by or for them)
            $desk = app(\App\Services\Document\MayorDesk::class);
            if ($desk->isAssistant($user)) {
                $mayors = $desk->members()['mayors'];
                $q->orWhere(fn (Builder $waiting) => $waiting
                    ->where('route_based', true)
                    ->where('is_physical', false)
                    ->whereRaw('LOWER(status) NOT IN (?, ?, ?, ?, ?, ?)', ['returned', 'approved', ...self::CLOSED_STATUSES])
                    ->where(fn (Builder $held) => $held->whereIn('current_holder_id', $mayors)->orWhereIn('held_for_user_id', $mayors))
                    ->whereHas('routeStops', fn (Builder $stops) => $stops->whereIn('user_id', $mayors)->whereNull('approved_at')));
            }
        });
    }

    public function submitter()
    {
        return $this->belongsTo(User::class, 'submitted_by', 'id');
    }

    public function department()
    {
        return $this->belongsTo(Department::class, 'department_id', 'department_id');
    }

    public function type()
    {
        return $this->belongsTo(DocumentType::class, 'type_id', 'type_id');
    }

    public function currentHolder()
    {
        return $this->belongsTo(User::class, 'current_holder_id', 'id');
    }

    public function currentHolderDepartment()
    {
        return $this->belongsTo(Department::class, 'current_holder_department_id', 'department_id');
    }

    public function destinationDepartment()
    {
        return $this->belongsTo(Department::class, 'destination_department_id', 'department_id');
    }

    /** Internal documents: the person the sender chose; the clerk's registration routes the document to them. */
    public function destinationUser()
    {
        return $this->belongsTo(User::class, 'destination_user_id', 'id');
    }

    public function linkedDocument()
    {
        return $this->belongsTo(Document::class, 'linked_document_id', 'document_id');
    }

    public function routingSlips()
    {
        return $this->hasMany(RoutingSlip::class, 'document_id', 'document_id');
    }

    public function auditTrails()
    {
        return $this->hasMany(AuditTrail::class, 'document_id', 'document_id');
    }

    public function escalations()
    {
        return $this->hasMany(ArtaEscalation::class, 'document_id', 'document_id');
    }

    public function signatures()
    {
        return $this->hasMany(DigitalSignature::class, 'document_id', 'document_id');
    }

    /** People the document goes through, in order (route_based documents); see App\Services\Document\DocumentRoute. */
    public function routeStops()
    {
        return $this->hasMany(DocumentRouteStop::class, 'document_id', 'document_id')->orderBy('position');
    }

    /** Required signatories chosen by the sender, in signing order. */
    public function signatories()
    {
        return $this->hasMany(DocumentSignatory::class, 'document_id', 'document_id')->orderBy('sign_order');
    }

    public function smsNotifications()
    {
        return $this->hasMany(SmsNotification::class, 'document_id', 'document_id');
    }

    public function comments()
    {
        return $this->hasMany(DocumentComment::class, 'document_id', 'document_id');
    }

    public function attachments()
    {
        return $this->hasMany(DocumentAttachment::class, 'document_id', 'document_id');
    }

    /** The one extension of the processing period (RA 11032) */
    public function extension()
    {
        return $this->hasOne(DocumentExtension::class, 'document_id', 'document_id');
    }

    /** Signed / vetoed by the Mayor (ordinances and resolutions), oldest first */
    public function mayoralActions()
    {
        return $this->hasMany(MayoralAction::class, 'document_id', 'document_id')->orderBy('id');
    }

    /** Paper-only document: who scanned the paper in at its current stop (the holder, someone in their office or their OIC) */
    public function paperReceiver()
    {
        return $this->belongsTo(User::class, 'paper_received_by', 'id');
    }

    /** The absent official an Officer-in-Charge holds the document for (LGC Sec. 46) */
    public function heldFor()
    {
        return $this->belongsTo(User::class, 'held_for_user_id', 'id');
    }

    /** Where the paper original is kept, newest first */
    public function physicalLocations()
    {
        return $this->hasMany(DocumentPhysicalLocation::class, 'document_id', 'document_id')->orderByDesc('id');
    }

    /** External client registered by the Receiving Clerk (null for internal / staff-filed documents). */
    public function client()
    {
        return $this->hasOne(DocumentClient::class, 'document_id', 'document_id');
    }

    /** Versions of the main file, Version 1 (the original) first; the newest is the current file. */
    public function revisions()
    {
        return $this->hasMany(DocumentRevision::class, 'document_id', 'document_id')->orderBy('version_number');
    }

    public function currentRevision()
    {
        return $this->hasOne(DocumentRevision::class, 'document_id', 'document_id')->ofMany('version_number', 'max');
    }

    /** 1 until a corrected file has been uploaded */
    public function currentVersionNumber(): int
    {
        return (int) ($this->revisions()->max('version_number') ?: 1);
    }

    /**
     * The document is with this user: the assigned holder, or anyone in the holding office while it is
     * unassigned. Mirrors resources/js/lib/document-holder.ts.
     */
    /**
     * Internal documents belong to the offices handling them: the Receiving Clerk sees their record only (reference
     * and tracking number, type, office, sender, dates, status, who holds it and the progress bar), never the file,
     * discussion, audit trail, signatories, routing slip, deadline or paper location, unless it is with the clerk.
     */
    public function isRecordOnlyFor(?User $user): bool
    {
        if (!$user || !$this->is_internal || !$user->hasRole('Receiving Clerk') || (int) $this->submitted_by === (int) $user->id) {
            return false;
        }
        $withClerk = $this->current_holder_id
            ? (int) $this->current_holder_id === (int) $user->id
            : $this->current_holder_department_id && (int) $this->current_holder_department_id === (int) $user->department_id;

        return !$withClerk;
    }

    /**
     * The open document waits in the user's office without a named person, and reached that office while the user's
     * account existed: an office's queue belongs to the staff who were there when it arrived, so an account made later
     * starts empty (the same rule as scopePersonallyInvolving).
     */
    public function waitsInOfficeOf(User $user): bool
    {
        if (!$user->department_id || $this->current_holder_id || $this->isClosed()
            || (int) $this->current_holder_department_id !== (int) $user->department_id) {
            return false;
        }
        if (!$user->created_at || ($this->created_at && $this->created_at->gte($user->created_at))) {
            return true;
        }

        return $this->routingSlips()
            ->where('routing_slips.target_department_id', $user->department_id)
            ->where('routing_slips.created_at', '>=', $user->created_at)
            ->exists();
    }

    public function isHeldBy(User $user): bool
    {
        $held = $this->current_holder_id
            ? (int) $this->current_holder_id === (int) $user->id
            : (!$this->current_holder_department_id || $this->waitsInOfficeOf($user));

        // At the Mayor's step the Mayor and the Executive Assistants share it (App\Services\Document\MayorDesk)
        return $held || app(\App\Services\Document\MayorDesk::class)->canAct($this, $user);
    }

    /**
     * Who may record where the paper original is kept: the Receiving Clerk for an external document; for an internal
     * document, which never passes through the clerk, whoever has it now (the sender once it is closed).
     */
    public function paperLocationRecordableBy(User $user): bool
    {
        if ($user->hasRole('Receiving Clerk') && !$this->isRecordOnlyFor($user)) {
            return true;
        }
        if (!$this->is_internal) {
            return false;
        }

        return $this->isClosed()
            ? (int) $this->submitted_by === (int) $user->id
            : $this->isHeldBy($user);
    }

    public function isClosed(): bool
    {
        return in_array(strtolower((string) $this->status), self::CLOSED_STATUSES, true);
    }


    /** Ordinances and resolutions: the Mayor must sign or veto within 10 calendar days of receipt (LGC Sec. 54) */
    public function requiresMayoralAction(): bool
    {
        return (bool) $this->type?->requiresMayoralAction();
    }

    /** Filed, but nobody has received or registered it yet (its filer may still fix what they entered). */
    public function awaitingFirstReceipt(): bool
    {
        return strtolower((string) $this->status) !== 'returned'
            && $this->routingSlips()->count() <= 1
            && !$this->auditTrails()->where('action', 'Accepted')->exists();
    }

    /** Someone has signed the current version of the file */
    public function hasSignaturesOnCurrentVersion(): bool
    {
        return $this->signatories()->whereNotNull('signed_at')->exists();
    }
}
