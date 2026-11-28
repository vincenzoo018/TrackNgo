import { Head } from '@inertiajs/react';
import { Printer } from 'lucide-react';
import { useEffect } from 'react';
import { qrDataUrl, useTrackingLink } from '@/lib/qr';

type RouteRow = {
    position: number;
    name: string | null;
    office: string | null;
    role: string | null;
};

type Slip = {
    document_id: number;
    tracking_number: string | null;
    reference_number: string | null;
    title: string;
    type: string | null;
    classification: string | null;
    is_internal: boolean;
    is_physical: boolean;
    paper_contents: string | null;
    date_filed: string | null;
    due_date: string | null;
    created_by: string | null;
    created_by_office: string | null;
    office: string | null;
    client: {
        name: string | null;
        contact: string | null;
        purpose: string | null;
    } | null;
    instruction: string | null;
    ends_with: 'release' | 'complete';
    route: RouteRow[];
};

const formatDateTime = (iso: string | null) =>
    iso
        ? new Date(iso).toLocaleString('en-PH', {
              month: 'short',
              day: 'numeric',
              year: 'numeric',
              hour: 'numeric',
              minute: '2-digit',
          })
        : '—';
const formatDate = (day: string | null) =>
    day
        ? new Date(`${day}T00:00:00`).toLocaleDateString('en-PH', {
              month: 'short',
              day: 'numeric',
              year: 'numeric',
          })
        : '—';

/**
 * The paper that travels with a paper-only document: an A4 routing slip (QR, details and the route with blank
 * rows to sign on receipt), or with ?sticker=1 a small QR label for the folder cover in case the slip comes off.
 */
export default function RoutingSlipPrint({
    slip,
    sticker = false,
}: {
    slip: Slip;
    sticker?: boolean;
}) {
    const trackingLinkFor = useTrackingLink();
    const code = slip.tracking_number || slip.reference_number || '';
    const qr = qrDataUrl(trackingLinkFor(code));
    const confidential =
        String(slip.classification || '').toLowerCase() === 'confidential';

    // The print dialog opens once the page has drawn
    useEffect(() => {
        const timer = window.setTimeout(() => window.print(), 400);

        return () => window.clearTimeout(timer);
    }, []);

    const toolbar = (
        <div className="sticky top-0 z-10 flex items-center justify-between gap-3 border-b border-slate-200 bg-white/95 px-6 py-3 print:hidden">
            <p className="text-sm font-medium text-slate-700">
                {sticker ? 'QR Sticker' : 'Routing Slip'} · {code}
            </p>
            <button
                type="button"
                onClick={() => window.print()}
                className="inline-flex items-center gap-2 rounded-lg bg-[#0066cc] px-4 py-2 text-sm font-medium text-white hover:bg-[#005bb5]"
            >
                <Printer className="h-4 w-4" />
                Print
            </button>
        </div>
    );

    if (sticker) {
        return (
            <div className="min-h-screen bg-slate-100 print:bg-white">
                <Head title={`QR Sticker ${code}`} />
                <style>{'@page { size: auto; margin: 8mm; }'}</style>
                {toolbar}
                <div className="p-6 print:p-0">
                    <div className="flex w-[90mm] items-center gap-3 rounded-md border-2 border-black bg-white p-3 text-black">
                        <img
                            src={qr}
                            alt={`QR code for ${code}`}
                            className="h-[30mm] w-[30mm] shrink-0"
                        />
                        <div className="min-w-0">
                            <p className="text-[9px] font-bold tracking-wider uppercase">
                                TrackNGo · Paper Document
                            </p>
                            <p className="mt-0.5 text-[15px] leading-tight font-bold">
                                {code}
                            </p>
                            <p className="mt-1 line-clamp-2 text-[10px] leading-snug">
                                {confidential ? 'CONFIDENTIAL' : slip.title}
                            </p>
                            <p className="mt-1.5 text-[9px] leading-snug">
                                Scan in TrackNGo when this reaches you.
                            </p>
                        </div>
                    </div>
                </div>
            </div>
        );
    }

    const finalRow =
        slip.ends_with === 'release'
            ? 'Receiving — release to the client'
            : 'Back to the sender — completed';
    const rows: { label: string; sub: string | null }[] = [
        ...slip.route.map((stop) => ({
            label: `${stop.position}. ${stop.name ?? 'Unassigned'}`,
            sub: [stop.office, stop.role].filter(Boolean).join(' · ') || null,
        })),
        { label: `${slip.route.length + 1}. ${finalRow}`, sub: null },
    ];

    return (
        <div className="min-h-screen bg-slate-100 print:bg-white">
            <Head title={`Routing Slip ${code}`} />
            <style>{'@page { size: A4; margin: 12mm; }'}</style>
            {toolbar}

            <div className="mx-auto my-6 w-[186mm] bg-white p-[8mm] text-black shadow-sm print:my-0 print:w-auto print:p-0 print:shadow-none">
                {/* Header */}
                <div className="flex items-start justify-between gap-6 border-b-2 border-black pb-4">
                    <div className="min-w-0">
                        <p className="text-[11px] font-bold tracking-[0.2em] uppercase">
                            TrackNGo Mati
                        </p>
                        <h1 className="mt-1 text-[22px] leading-tight font-bold">
                            Document Routing Slip
                        </h1>
                        <p className="mt-1 text-[12px]">
                            Paper-only document · scan the QR in TrackNGo
                            (Routing Slips → Scan QR) when it reaches you
                        </p>
                        {confidential && (
                            <p className="mt-2 inline-block border-2 border-black px-2 py-0.5 text-[12px] font-bold tracking-wider uppercase">
                                Confidential
                            </p>
                        )}
                    </div>
                    <div className="shrink-0 text-center">
                        <img
                            src={qr}
                            alt={`QR code for ${code}`}
                            className="h-[34mm] w-[34mm]"
                        />
                        <p className="mt-1 text-[14px] font-bold">{code}</p>
                        {slip.reference_number &&
                            slip.reference_number !== code && (
                                <p className="text-[10px]">
                                    Ref: {slip.reference_number}
                                </p>
                            )}
                    </div>
                </div>

                {/* Details */}
                <table className="mt-4 w-full border-collapse text-[12px]">
                    <tbody>
                        <DetailRow label="Title" value={slip.title} />
                        <DetailRow label="Document Type" value={slip.type} />
                        <DetailRow
                            label="Paper Contents"
                            value={slip.paper_contents}
                            strong
                        />
                        <DetailRow
                            label={slip.is_internal ? 'Sender' : 'Received By'}
                            value={[slip.created_by, slip.created_by_office]
                                .filter(Boolean)
                                .join(' · ')}
                        />
                        {slip.client && (
                            <DetailRow
                                label="Client"
                                value={[slip.client.name, slip.client.contact]
                                    .filter(Boolean)
                                    .join(' · ')}
                            />
                        )}
                        {slip.client?.purpose && (
                            <DetailRow
                                label="Purpose"
                                value={slip.client.purpose}
                            />
                        )}
                        <DetailRow
                            label="Date Created"
                            value={formatDateTime(slip.date_filed)}
                        />
                        <DetailRow
                            label="Due Date"
                            value={formatDate(slip.due_date)}
                        />
                        {slip.instruction && (
                            <DetailRow
                                label="Instructions"
                                value={slip.instruction}
                            />
                        )}
                    </tbody>
                </table>

                {/* Route: one row per stop, filled in by hand as the paper moves */}
                <h2 className="mt-6 text-[13px] font-bold tracking-wider uppercase">
                    Route
                </h2>
                <table className="mt-2 w-full border-collapse text-[11px]">
                    <thead>
                        <tr className="bg-slate-100 print:bg-transparent">
                            <th className="w-[34%] border border-black px-2 py-1.5 text-left">
                                Office / Person
                            </th>
                            <th className="w-[16%] border border-black px-2 py-1.5 text-left">
                                Date &amp; Time Received
                            </th>
                            <th className="w-[18%] border border-black px-2 py-1.5 text-left">
                                Signature
                            </th>
                            <th className="w-[16%] border border-black px-2 py-1.5 text-left">
                                Date Released
                            </th>
                            <th className="border border-black px-2 py-1.5 text-left">
                                Remarks
                            </th>
                        </tr>
                    </thead>
                    <tbody>
                        {rows.map((row) => (
                            <tr key={row.label} className="h-[16mm] align-top">
                                <td className="border border-black px-2 py-1.5">
                                    <p className="font-semibold">{row.label}</p>
                                    {row.sub && (
                                        <p className="mt-0.5 text-[10px]">
                                            {row.sub}
                                        </p>
                                    )}
                                </td>
                                <td className="border border-black" />
                                <td className="border border-black" />
                                <td className="border border-black" />
                                <td className="border border-black" />
                            </tr>
                        ))}
                    </tbody>
                </table>

                <p className="mt-4 text-[10px] leading-snug">
                    Keep this slip with the paper. Each office scans the QR on
                    receipt, checks the contents above, and taps Forward when
                    done. Track it any time at the address in the QR.
                </p>
            </div>
        </div>
    );
}

function DetailRow({
    label,
    value,
    strong = false,
}: {
    label: string;
    value: string | null | undefined;
    strong?: boolean;
}) {
    return (
        <tr>
            <th className="w-[32mm] border border-black bg-slate-50 px-2 py-1.5 text-left align-top font-semibold print:bg-transparent">
                {label}
            </th>
            <td
                className={`border border-black px-2 py-1.5 align-top ${strong ? 'font-semibold' : ''}`}
            >
                {value || '—'}
            </td>
        </tr>
    );
}
