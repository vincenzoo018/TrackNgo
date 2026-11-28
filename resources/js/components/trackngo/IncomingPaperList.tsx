import { Link } from '@inertiajs/react';
import { ExternalLink, Inbox, Package, QrCode } from 'lucide-react';

/** A paper-only document on its way to the viewer (RoutingSlipService::incomingPaper) */
export type IncomingPaper = {
    document_id: number;
    tracking_number: string | null;
    reference_number: string | null;
    title: string;
    type: string | null;
    paper_contents: string | null;
    status: string;
    is_returned: boolean;
    from_name: string | null;
    from_office: string | null;
    sent_at: string | null;
    for_name: string | null;
    arta_due_date: string | null;
};

const formatWhen = (iso: string | null) =>
    iso
        ? new Date(iso).toLocaleString('en-PH', {
              month: 'short',
              day: 'numeric',
              year: 'numeric',
              hour: 'numeric',
              minute: '2-digit',
          })
        : '—';

/** Routing Slips → Incoming: paper sent to the viewer (or their office) that has not been scanned in yet */
export function IncomingPaperList({
    items,
    currentRole,
    onScan,
}: {
    items: IncomingPaper[];
    currentRole: string;
    onScan: () => void;
}) {
    if (items.length === 0) {
        return (
            <div className="tng-snap flex flex-col items-center justify-center rounded-xl border border-[var(--tng-slate-200)] bg-white px-6 py-14 text-center">
                <div className="rounded-full bg-[var(--tng-slate-100)] p-3 text-[var(--tng-slate-400)]">
                    <Inbox className="h-6 w-6" />
                </div>
                <p className="mt-2 text-[14px] font-semibold text-[var(--tng-slate-700)]">
                    No paper on the way to you
                </p>
            </div>
        );
    }

    return (
        <div className="tng-snap w-full overflow-hidden rounded-xl border border-[var(--tng-slate-200)] bg-white shadow-xs">
            <div className="w-full overflow-x-auto">
                <table className="w-full border-collapse text-left text-[13px] text-slate-700">
                    <thead className="border-b border-[var(--tng-slate-200)] bg-[var(--tng-slate-50)]">
                        <tr>
                            <th className="px-4 py-3 text-[14px] font-normal text-slate-600">
                                Tracking No.
                            </th>
                            <th className="px-4 py-3 text-[14px] font-normal text-slate-600">
                                Document
                            </th>
                            <th className="px-4 py-3 text-[14px] font-normal text-slate-600">
                                Paper Contents
                            </th>
                            <th className="px-4 py-3 text-[14px] font-normal text-slate-600">
                                From
                            </th>
                            <th className="px-4 py-3 text-[14px] font-normal text-slate-600">
                                Sent
                            </th>
                            <th className="px-4 py-3 text-right text-[14px] font-normal text-slate-600">
                                Actions
                            </th>
                        </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--tng-slate-100)]">
                        {items.map((item) => (
                            <tr
                                key={item.document_id}
                                className="odd:bg-white even:bg-slate-50/75 hover:bg-blue-50/40"
                            >
                                <td className="px-4 py-3">
                                    <span className="inline-block rounded border border-blue-200 bg-blue-50 px-2 py-0.5 font-mono text-[13px] text-[#0066cc]">
                                        {item.tracking_number ||
                                            item.reference_number}
                                    </span>
                                    <div className="mt-1">
                                        <span
                                            className={`inline-block rounded-full border px-2 py-0.5 text-[11px] font-medium ${item.is_returned ? 'border-amber-200 bg-amber-50 text-amber-700' : 'border-indigo-200 bg-indigo-50 text-indigo-700'}`}
                                        >
                                            {item.is_returned
                                                ? 'Returned to you'
                                                : 'Paper on the way'}
                                        </span>
                                    </div>
                                </td>
                                <td className="max-w-[280px] px-4 py-3">
                                    <p
                                        className="truncate font-medium text-slate-900"
                                        title={item.title}
                                    >
                                        {item.title}
                                    </p>
                                    <p className="mt-0.5 truncate text-[12px] text-slate-500">
                                        {item.type}
                                        {item.for_name
                                            ? ` · for ${item.for_name}`
                                            : ''}
                                    </p>
                                </td>
                                <td className="max-w-[220px] px-4 py-3">
                                    <p className="flex items-start gap-1.5 text-[12px] text-slate-700">
                                        <Package className="mt-0.5 h-3.5 w-3.5 shrink-0 text-slate-400" />
                                        <span className="line-clamp-2">
                                            {item.paper_contents || '—'}
                                        </span>
                                    </p>
                                </td>
                                <td className="px-4 py-3">
                                    <p className="text-slate-900">
                                        {item.from_name || '—'}
                                    </p>
                                    {item.from_office && (
                                        <p className="mt-0.5 text-[12px] text-slate-500">
                                            {item.from_office}
                                        </p>
                                    )}
                                </td>
                                <td className="px-4 py-3 text-[12px] whitespace-nowrap text-slate-600">
                                    {formatWhen(item.sent_at)}
                                </td>
                                <td className="px-4 py-3 text-right whitespace-nowrap">
                                    <div className="inline-flex items-center gap-2">
                                        <button
                                            type="button"
                                            onClick={onScan}
                                            className="inline-flex items-center gap-1.5 rounded-lg bg-[#0066cc] px-3 py-1.5 text-[13px] font-medium text-white hover:bg-[#005bb5]"
                                        >
                                            <QrCode className="h-4 w-4" />
                                            Scan to Receive
                                        </button>
                                        <Link
                                            href={`/${currentRole}/documents/${item.document_id}`}
                                            className="rounded p-1.5 text-slate-400 hover:bg-slate-100 hover:text-[#0066cc]"
                                            title="View Document"
                                            aria-label="View Document"
                                        >
                                            <ExternalLink className="h-4 w-4" />
                                        </Link>
                                    </div>
                                </td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            </div>
        </div>
    );
}
