<?php

namespace App\Services\QrCode;

use App\Contracts\QrCodeServiceInterface;
use App\Models\Department;
use App\Models\DocumentType;
use App\Models\RoutingSlip;
use App\Models\User;
use App\Services\Document\DocumentConfidentiality;
use App\Services\RoutingSlip\RoutingSlipHopEnds;
use App\Services\RoutingSlip\RoutingSlipLabels;
use App\Services\RoutingSlip\RoutingSlipRepository;
use Carbon\Carbon;

class QrCodeService implements QrCodeServiceInterface
{
    public function __construct(
        protected RoutingSlipRepository $repository,
        protected RoutingSlipHopEnds $hopEnds
    ) {}

    public function getQrCodesPayload(User $user): array
    {
        $isFullAccess = $user->hasFullAccess();

        // One QR per routing slip, only for documents the user personally takes part in (the Admin sees all), with the
        // same Active / Completed / Returned as the Routing Slips page: a slip is Active only while it is its
        // document's latest move (the raw slip status stays "pending" after it moved on)
        $slips = $this->repository->getSlipsOfInvolvedDocuments($user);
        $this->hopEnds->mark($slips);

        // Which stop of its document each slip is (counted over all of the document's slips, not only those listed)
        $stops = [];
        RoutingSlip::whereIn('document_id', $slips->pluck('document_id')->filter()->unique()->values())
            ->orderBy('slip_id')
            ->get(['slip_id', 'document_id'])
            ->groupBy('document_id')
            ->each(function ($documentSlips) use (&$stops) {
                foreach ($documentSlips->values() as $i => $documentSlip) {
                    $stops[$documentSlip->slip_id] = $i + 1;
                }
            });

        $qrItems = $slips->map(function ($slip) use ($stops) {
            $doc = $slip->document;
            $trackingNum = $slip->tracking_number ?: ($doc ? $doc->tracking_number : 'RS-' . str_pad($slip->slip_id, 4, '0', STR_PAD_LEFT));
            $createdAt = $slip->created_at ? Carbon::parse($slip->created_at) : now();
            $senderOffice = RoutingSlipLabels::senderDepartment($slip, $doc);

            return [
                'qr_id'               => 'QR-' . str_pad($slip->slip_id, 4, '0', STR_PAD_LEFT),
                'slip_id'             => $slip->slip_id,
                'numeric_slip_id'     => $slip->slip_id,
                'routing_slip_id'     => 'RS-' . str_pad($slip->slip_id, 4, '0', STR_PAD_LEFT),
                'stop_number'         => 'Stop #' . ($stops[$slip->slip_id] ?? 1),
                'document_id'         => $slip->document_id,
                'tracking_number'     => $trackingNum,
                'document_ref'        => $doc ? $doc->reference_number : 'DOC-' . $slip->document_id,
                'document_title'      => $doc ? $doc->visibleTitle() : 'Document #' . $slip->document_id,
                'document_type'       => $doc?->type?->type_name ?? 'Document',
                'document_status'     => $doc ? $doc->status : 'Ongoing',
                'raw_document_status' => $doc?->status,
                'classification'      => $doc ? $doc->classification : 'normal',
                'qr_value'            => $trackingNum,
                // The office that sent this slip (the page's Department column and filter, "From" in the QR details)
                'department'          => $senderOffice,
                'department_code'     => $slip->fromDepartment?->code ?? $slip->fromUser?->department?->code ?? $doc?->department?->code,
                'from_department'     => $senderOffice,
                'to_department'       => RoutingSlipLabels::recipientDepartment($slip),
                'from_name'           => $slip->sender_name ?: ($slip->fromUser ? $slip->fromUser->name : 'Staff Submitter'),
                'to_name'             => RoutingSlipLabels::recipientName($slip),
                'action'              => ucfirst(strtolower($slip->action ?? 'forward')),
                'instruction'         => $doc && !$doc->contentsVisibleTo()
                    ? DocumentConfidentiality::HIDDEN_REMARKS
                    : ($slip->instruction ?: 'For review and appropriate action.'),
                'status'              => RoutingSlipLabels::status($slip->status, $slip->getAttribute('hop_ended_at') !== null),
                'date_generated'      => $createdAt->toIso8601String(),
                'date_iso'            => $createdAt->toIso8601String(),
                'formatted_date'      => $createdAt->format('M d, Y h:i A'),
            ];
        })->toArray();

        $departments = Department::where('is_active', true)->orderBy('department_name')->get(['department_id', 'department_name', 'code']);

        return [
            'qrCodes'       => $qrItems,
            'departments'   => $departments,
            // The page's Document Type filter
            'documentTypes' => DocumentType::where('is_active', true)->orderBy('type_name')->get(['type_id', 'type_name']),
            'isFullAccess'  => $isFullAccess,
            'currentRole'   => $user->roleSlug(),
            'userRoleName'  => $user->role->role_name ?? 'User',
            'userName'      => $user->name,
            'metrics'       => [
                'total_generated' => count($qrItems),
                'active_codes'    => count(array_filter($qrItems, fn ($i) => $i['status'] === 'Active')),
            ],
        ];
    }
}
