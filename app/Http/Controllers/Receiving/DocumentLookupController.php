<?php

namespace App\Http\Controllers\Receiving;

use App\Contracts\AuditTrailServiceInterface;
use App\Http\Controllers\Controller;
use App\Models\Department;
use App\Models\Document;
use App\Models\DocumentPhysicalLocation;
use App\Services\Cart\ArtaClock;
use App\Services\Cart\CartMonitoringService;
use App\Services\Document\DocumentRoute;
use Illuminate\Http\RedirectResponse;
use Illuminate\Http\Request;
use Inertia\Inertia;
use Inertia\Response;

/**
 * Receiving → Location Map, opened from a document's page or found by tracking / reference number.
 * It shows record data only (never the file). Internal documents are left out: their paper location belongs to the
 * offices handling them (Document::isRecordOnlyFor).
 *
 * The clerk's separate "ARTA Timeline" page was removed (Dec 2026): a document's deadline is on its own page
 * (DocumentCompliancePanel), and the clerk's overdue documents are the Overdue tab of My Documents.
 */
class DocumentLookupController extends Controller
{
    public function __construct(
        protected CartMonitoringService $monitoring
    ) {}

    /** ?q=<tracking or reference number> opens that document's Location Map; without q, the search page */
    public function search(Request $request): Response|RedirectResponse
    {
        $q = strtoupper(trim((string) $request->query('q', '')));
        if ($q !== '') {
            $document = Document::where('tracking_number', $q)->orWhere('reference_number', preg_replace('/^PENDING-/', '', $q))->first();
            if ($document && !$document->isRecordOnlyFor($request->user())) {
                return redirect("/receiving/documents/{$document->document_id}/location-map");
            }
        }

        return $this->searchPage($q, $q !== '', isset($document) && $document !== null);
    }

    /** The search page; $internal when the number belongs to an internal document the clerk may not look into */
    private function searchPage(string $q, bool $notFound, bool $internal = false): Response
    {
        return Inertia::render('receiving/documents/LocationMap', [
            'document' => null,
            'query'    => $q,
            'notFound' => $notFound,
            'internal' => $internal,
            'recent'   => $this->recent(),
        ]);
    }

    public function locationMap(Request $request, int $id): Response
    {
        $document = Document::with(['currentHolder.role', 'currentHolderDepartment', 'heldFor', 'department', 'type', 'physicalLocations.department', 'physicalLocations.recorder'])->findOrFail($id);
        if ($document->isRecordOnlyFor($request->user())) {
            return $this->searchPage((string) ($document->tracking_number ?: $document->reference_number), true, true);
        }
        $hops = $this->monitoring->hops(collect([$document]))->get($document->document_id, collect())->values();
        $current = null;
        if ($document->route_based && !$document->isClosed()) {
            $current = collect(app(DocumentRoute::class)->steps($document))->firstWhere('status', DocumentRoute::CURRENT);
        }

        return Inertia::render('receiving/documents/LocationMap', [
            'document'    => $this->summary($document) + [
                'holder'          => $document->currentHolder?->name,
                'holder_role'     => $document->currentHolder?->role?->role_name,
                'holder_office'   => $document->currentHolderDepartment?->department_name,
                'held_for'        => $document->heldFor?->name,
                'since'           => $hops->last()['arrived_at'] ?? ($document->date_filed ?? $document->created_at)?->toIso8601String(),
                'live_status'     => $current['detail'] ?? null,
                'closed'          => $document->isClosed(),
                'completed_at'    => $document->completed_at?->toIso8601String(),
            ],
            'path'        => $hops,
            'physical'    => $document->physicalLocations->map(fn (DocumentPhysicalLocation $l) => [
                'id'          => $l->id,
                'office'      => $l->department?->department_name,
                'cabinet'     => $l->cabinet,
                'box'         => $l->box,
                'remarks'     => $l->remarks,
                'recorded_by' => $l->recorder?->name,
                'recorded_at' => $l->created_at?->toIso8601String(),
            ])->values(),
            'departments' => Department::where('is_active', true)->orderBy('department_name')->get(['department_id', 'department_name']),
            'query'       => '',
            'notFound'    => false,
            'recent'      => [],
        ]);
    }

    /**
     * Record where the paper original is kept now (each change is kept as history). Also posted from the document
     * page by the holder of an internal document (see Document::paperLocationRecordableBy).
     */
    public function storePhysicalLocation(Request $request, int $id, AuditTrailServiceInterface $auditTrail): RedirectResponse
    {
        $document = Document::findOrFail($id);
        abort_unless($document->paperLocationRecordableBy($request->user()), 403, 'Only the Receiving Clerk (external documents) or the person who has this document can record where its paper original is kept.');
        $data = $request->validate([
            'department_id' => 'required|integer|exists:departments,department_id',
            'cabinet'       => 'required|string|max:100',
            'box'           => 'nullable|string|max:100',
            'remarks'       => 'nullable|string|max:255',
        ], [
            'cabinet.required' => 'Enter the cabinet / shelf where the original is kept.',
        ]);

        $location = DocumentPhysicalLocation::create($data + ['document_id' => $document->document_id, 'recorded_by' => $request->user()->id]);
        $office = Department::find($data['department_id'])?->department_name;
        $auditTrail->logDocumentAction(
            document: $document,
            action: 'Physical Location Updated',
            description: "Paper original kept at {$office}, {$location->cabinet}" . ($location->box ? ", {$location->box}" : '') . ($location->remarks ? " ({$location->remarks})" : '') . '.',
            actor: $request->user(),
            ipAddress: $request->ip()
        );

        return redirect()->back()->with('success', 'Location of the paper original saved.');
    }

    private function summary(Document $document): array
    {
        return [
            'document_id'      => $document->document_id,
            'reference_number' => $document->reference_number,
            'tracking_number'  => $document->tracking_number,
            'title'            => $document->visibleTitle(),
            'type'             => $document->type?->type_name,
            'status'           => $document->status,
            'office'           => $document->department?->department_name,
            'is_internal'      => (bool) $document->is_internal,
        ];
    }

    /** External documents still in process, nearest deadline first (shown on the Location Map search page) */
    private function recent(): array
    {
        return Document::with('type')
            ->where('is_internal', false)
            ->whereRaw('LOWER(status) NOT IN (' . ArtaClock::placeholders() . ')', ArtaClock::CLOSED_STATUSES)
            ->orderBy('arta_due_date')
            ->limit(8)
            ->get()
            ->map(fn (Document $d) => [
                'document_id'      => $d->document_id,
                'reference_number' => $d->reference_number,
                'tracking_number'  => $d->tracking_number,
                'title'            => $d->visibleTitle(),
                'type'             => $d->type?->type_name,
                'due_date'         => $d->arta_due_date?->toDateString(),
            ])
            ->all();
    }
}
