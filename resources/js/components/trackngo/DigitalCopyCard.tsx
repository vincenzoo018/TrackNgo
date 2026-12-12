import { ChevronDown, ChevronUp, Download, Eye, FileSignature, FileType2, Printer, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { ConfirmActionModal } from '@/components/trackngo/ConfirmActionModal';
import { ExportPasswordModal } from '@/components/trackngo/ExportPasswordModal';
import { csrfHeaders } from '@/lib/csrf';

export type DigitalCopyInfo = {
    attachment_id: number;
    /** The supporting file it was made from (null: the main file) */
    source_attachment_id?: number | null;
    source_name?: string | null;
    /** A signer signed it: locked (no page is saved, moved or removed any more) */
    signed?: boolean;
    /** Page numbers, in the copy's order */
    pages: number[];
    /** The same pages with the first words of each, to tell them apart */
    items?: { page: number; preview: string }[];
    updated_at: string | null;
    updated_by: string | null;
};

const actionButton = 'inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-[13px] font-medium text-slate-700 hover:bg-slate-50';
const iconButton = 'inline-flex h-7 w-7 items-center justify-center rounded-md text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-800 disabled:pointer-events-none disabled:opacity-30';

/**
 * A file's ONE digital copy (Word): the main file's, or a scanned supporting file's. It is built from the file's pages
 * read with Area OCR and saved with "Save to document", one page at a time. The pages are listed in the copy's order: people handling the document can
 * move a page up or down or take it out (the Word file is rebuilt). View it in the viewer; downloading and printing ask
 * for the document PIN like every other file. Once a signer has signed it, it is locked and View, Download and Print use
 * its signed copy.
 */
export function DigitalCopyCard({
    documentId,
    reference,
    copy,
    onView,
    canEdit = false,
    onChanged,
    signedCopy = false,
}: {
    documentId: number;
    reference: string;
    copy: DigitalCopyInfo;
    onView: () => void;
    /** May change the order of the pages and remove them */
    canEdit?: boolean;
    /** After a page was moved or removed: reload the document */
    onChanged?: () => void;
    /** Its stamped copy is kept beside the unsigned file: Download and Print give that copy */
    signedCopy?: boolean;
}) {
    const [gate, setGate] = useState<'download' | 'print' | null>(null);
    const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
    const [busyPage, setBusyPage] = useState<number | null>(null);
    const [removing, setRemoving] = useState<number | null>(null);
    const saved = copy.updated_at
        ? new Date(copy.updated_at).toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' })
        : null;
    const items = copy.items ?? copy.pages.map((page) => ({ page, preview: '' }));
    const sourceId = copy.source_attachment_id ?? null;
    const identifier = sourceId && copy.source_name ? `${reference} — Digital copy of ${copy.source_name}` : `${reference} — Digital copy`;

    const change = async (page: number, request: { method: 'POST' | 'DELETE'; path: string; body?: object }) => {
        setBusyPage(page);
        setMessage(null);

        try {
            const res = await fetch(`/documents/${documentId}/digital-copy/pages/${page}${request.path}`, {
                method: request.method,
                headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...csrfHeaders() },
                credentials: 'same-origin',
                body: request.body ? JSON.stringify(request.body) : undefined,
            });
            const body = await res.json().catch(() => ({}));

            if (!res.ok) {
                setMessage({ ok: false, text: body?.message || 'The digital copy could not be changed. Try again.' });

                return false;
            }

            onChanged?.();

            return true;
        } catch {
            setMessage({ ok: false, text: 'The digital copy could not be changed. Check your connection and try again.' });

            return false;
        } finally {
            setBusyPage(null);
        }
    };

    const move = (page: number, direction: 'up' | 'down') => change(page, { method: 'POST', path: '/move', body: { direction, attachment_id: sourceId } });
    const remove = async () => {
        if (removing === null) {
            return;
        }

        // Closed either way, so a failure message on the card is visible
        await change(removing, { method: 'DELETE', path: '', body: { attachment_id: sourceId } });
        setRemoving(null);
    };

    return (
        <section className="rounded-lg border border-slate-200 bg-white">
            <div className="flex items-center gap-2 border-b border-slate-200 px-5 py-3.5">
                <FileType2 className="h-4 w-4 text-[var(--tng-blue-600)]" />
                <h2 className="shrink-0 text-[15px] font-semibold text-slate-900">Digital Copy</h2>
                {sourceId !== null && copy.source_name && (
                    <span className="min-w-0 truncate text-[13px] text-slate-500" title={copy.source_name}>· {copy.source_name}</span>
                )}
            </div>
            <div className="space-y-3 p-5">
                <div>
                    <p className="flex items-center gap-2 text-[14px] font-medium text-slate-900">
                        Word copy · {copy.pages.length} page{copy.pages.length === 1 ? '' : 's'}
                        {copy.signed && (
                            <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-semibold text-emerald-700">
                                <FileSignature className="h-3 w-3" />
                                Signed
                            </span>
                        )}
                    </p>
                    {(copy.updated_by || saved) && (
                        <p className="mt-0.5 text-[12px] text-slate-500">
                            Last saved{copy.updated_by ? ` by ${copy.updated_by}` : ''}{saved ? ` · ${saved}` : ''}
                        </p>
                    )}
                </div>

                <ol className="max-h-72 divide-y divide-slate-100 overflow-y-auto rounded-lg border border-slate-200" aria-label="Pages in the digital copy, in order">
                    {items.map((item, index) => (
                        <li key={item.page} className="flex items-center gap-2 py-1.5 pr-1.5 pl-3">
                            <span className="w-5 shrink-0 text-right text-[12px] tabular-nums text-slate-400">{index + 1}.</span>
                            <div className="min-w-0 flex-1">
                                <p className="text-[13px] font-medium text-slate-800">Page {item.page}</p>
                                {item.preview && <p className="truncate text-[12px] text-slate-500" title={item.preview}>{item.preview}</p>}
                            </div>
                            {canEdit && (
                                <div className="flex shrink-0 items-center">
                                    <button
                                        type="button"
                                        onClick={() => move(item.page, 'up')}
                                        disabled={index === 0 || busyPage !== null}
                                        className={iconButton}
                                        aria-label={`Move page ${item.page} up`}
                                        title="Move up"
                                    >
                                        <ChevronUp className="h-4 w-4" />
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => move(item.page, 'down')}
                                        disabled={index === items.length - 1 || busyPage !== null}
                                        className={iconButton}
                                        aria-label={`Move page ${item.page} down`}
                                        title="Move down"
                                    >
                                        <ChevronDown className="h-4 w-4" />
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => setRemoving(item.page)}
                                        disabled={busyPage !== null}
                                        className={`${iconButton} hover:bg-red-50 hover:text-red-600`}
                                        aria-label={`Remove page ${item.page} from the digital copy`}
                                        title="Remove"
                                    >
                                        <Trash2 className="h-4 w-4" />
                                    </button>
                                </div>
                            )}
                        </li>
                    ))}
                </ol>

                <div className="flex flex-wrap gap-2">
                    <button type="button" onClick={onView} className={actionButton}>
                        <Eye className="h-4 w-4" />
                        View
                    </button>
                    <button type="button" onClick={() => setGate('download')} className={actionButton} title="Asks for your document PIN">
                        <Download className="h-4 w-4" />
                        Download
                    </button>
                    <button type="button" onClick={() => setGate('print')} className={actionButton} title="Asks for your document PIN">
                        <Printer className="h-4 w-4" />
                        Print
                    </button>
                </div>
                {message && <p className={`text-[12px] ${message.ok ? 'text-emerald-700' : 'text-red-600'}`}>{message.text}</p>}
            </div>

            <ExportPasswordModal
                isOpen={gate !== null}
                onClose={() => setGate(null)}
                documentId={documentId}
                attachmentId={copy.attachment_id}
                variant={signedCopy ? 'signed' : null}
                mode={gate ?? 'download'}
                identifier={identifier}
                onSuccess={(msg) => setMessage({ ok: true, text: msg })}
            />

            <ConfirmActionModal
                isOpen={removing !== null}
                onClose={() => setRemoving(null)}
                onConfirm={remove}
                title="Remove Page"
                message={copy.pages.length === 1
                    ? `Remove page ${removing} from the digital copy? It is the only page, so the digital copy will be removed.`
                    : `Remove page ${removing} from the digital copy?`}
                identifier={identifier}
                confirmText="Remove"
                isDestructive
                isLoading={busyPage !== null}
            />
        </section>
    );
}
