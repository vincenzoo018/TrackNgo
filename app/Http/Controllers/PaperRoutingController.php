<?php

namespace App\Http\Controllers;

use App\Models\Document;
use App\Services\Document\PaperRoutingService;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\RedirectResponse;
use Illuminate\Http\Request;
use Inertia\Inertia;
use Inertia\Response;

/**
 * Paper-only documents (see PaperRoutingService): the in-app QR scanner, "Document Received", and the printable
 * routing slip / QR sticker that travel with the paper.
 */
class PaperRoutingController extends Controller
{
    public function __construct(
        protected PaperRoutingService $paper
    ) {}

    /** What the scanner read (the QR link or a tracking number): the document and whether this user may receive it */
    public function lookup(Request $request): JsonResponse
    {
        $request->validate(['code' => 'required|string|max:500']);
        $code = PaperRoutingService::codeFrom((string) $request->input('code'));
        $document = $code ? $this->paper->find($code) : null;

        if (!$document) {
            return response()->json([
                'message' => 'This QR code is not a TrackNgo routing slip, or the document could not be found.',
            ], 404);
        }

        return response()->json(['document' => $this->paper->lookup($document, $request->user())]);
    }

    /** "Document Received": the paper was scanned in at its current stop */
    public function receive(Request $request, $id): JsonResponse|RedirectResponse
    {
        $document = $this->paper->receive(Document::findOrFail($id), $request->user(), $request->ip());

        if ($request->wantsJson()) {
            return response()->json([
                'message'  => 'Document received.',
                'document' => $this->paper->lookup($document, $request->user()),
            ]);
        }

        return redirect()->back()->with('success', 'Document received.');
    }

    /** The A4 routing slip (QR, details, route with blank signature rows) and the QR sticker for the folder */
    public function print(Request $request, $id): Response
    {
        $user = $request->user();
        $document = Document::with(['submitter.department', 'department', 'type', 'client', 'routeStops.user.department', 'routeStops.user.role'])
            ->findOrFail($id);
        abort_unless($document->contentsVisibleTo($user) && !$document->isRecordOnlyFor($user), 403, 'Only the people handling this document can print its routing slip.');

        $firstSlip = $document->routingSlips()->orderBy('slip_id')->first();

        return Inertia::render('routing-slips/Print', [
            'sticker' => $request->boolean('sticker'),
            'slip'    => [
                'document_id'      => $document->document_id,
                'tracking_number'  => $document->tracking_number,
                'reference_number' => $document->reference_number,
                'title'            => $document->title,
                'type'             => $document->type?->type_name,
                'classification'   => $document->classification,
                'is_internal'      => (bool) $document->is_internal,
                'is_physical'      => (bool) $document->is_physical,
                'paper_contents'   => $document->paper_contents,
                'date_filed'       => ($document->date_filed ?? $document->created_at)?->toIso8601String(),
                'due_date'         => $document->arta_due_date?->toDateString(),
                'created_by'       => $document->submitter?->name,
                'created_by_office'=> $document->submitter?->department?->department_name,
                'office'           => $document->department?->department_name,
                'client'           => $document->client ? [
                    'name'    => $document->client->full_name,
                    'contact' => $document->client->contact_number,
                    'purpose' => $document->client->purpose,
                ] : null,
                'instruction'      => $firstSlip?->instruction,
                'ends_with'        => $document->is_internal ? 'complete' : 'release',
                'route'            => $document->routeStops->map(fn ($stop) => [
                    'position' => $stop->position,
                    'name'     => $stop->user?->name,
                    'office'   => $stop->user?->department?->department_name,
                    'role'     => $stop->user?->role?->role_name,
                ])->values()->all(),
            ],
        ]);
    }
}
