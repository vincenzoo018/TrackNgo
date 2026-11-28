import { Package, Printer, Tag } from 'lucide-react';

const CLOSED_STATUSES = ['completed', 'released', 'archived', 'vetoed'];

const formatWhen = (iso?: string | null) =>
    iso
        ? new Date(iso).toLocaleString('en-PH', {
              month: 'short',
              day: 'numeric',
              hour: 'numeric',
              minute: '2-digit',
          })
        : '';

/** Shown in place of the file viewer on a paper-only document: what the bundle holds, where the paper is, and the printouts */
export function PaperCopyCard({ doc }: { doc: any }) {
    const paper = doc.paper_routing ?? {};
    const closed = CLOSED_STATUSES.includes(
        String(doc.status || '').toLowerCase(),
    );
    const hidden = Boolean(doc.is_confidential_hidden);

    return (
        <div className="space-y-4 p-5">
            <div className="flex items-start gap-3">
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-slate-100">
                    <Package className="h-5 w-5 text-slate-600" />
                </div>
                <div className="min-w-0">
                    <p className="text-[15px] font-semibold text-slate-900">
                        Paper-only document
                    </p>
                    <p className="mt-0.5 text-[13px] text-slate-600">
                        {hidden
                            ? 'Contents are confidential.'
                            : paper.contents || doc.paper_contents || '—'}
                    </p>
                </div>
            </div>
            {!closed && (
                <p
                    className={`rounded-lg border px-3 py-2 text-[13px] ${paper.in_hand ? 'border-emerald-200 bg-emerald-50 text-emerald-800' : 'border-amber-200 bg-amber-50 text-amber-800'}`}
                >
                    {paper.in_hand
                        ? `Received${paper.received_by ? ` by ${paper.received_by}` : ''}${paper.received_at ? ` · ${formatWhen(paper.received_at)}` : ''}`
                        : 'On the way · not scanned in yet'}
                </p>
            )}
            {!hidden && (
                <div className="flex flex-wrap gap-2">
                    <a
                        href={`/documents/${doc.document_id}/routing-slip/print`}
                        target="_blank"
                        rel="noopener"
                        className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-[13px] font-medium text-slate-700 hover:bg-slate-50"
                    >
                        <Printer className="h-4 w-4" />
                        Print Routing Slip
                    </a>
                    <a
                        href={`/documents/${doc.document_id}/routing-slip/print?sticker=1`}
                        target="_blank"
                        rel="noopener"
                        className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-[13px] font-medium text-slate-700 hover:bg-slate-50"
                    >
                        <Tag className="h-4 w-4" />
                        Print QR Sticker
                    </a>
                </div>
            )}
        </div>
    );
}
