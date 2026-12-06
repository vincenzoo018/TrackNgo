import { router, usePage } from '@inertiajs/react';
import { AlertCircle, CheckCircle2, Clock, QrCode, Send } from 'lucide-react';
import { useState } from 'react';
import { BaseModal } from '@/components/trackngo/BaseModal';
import { actionButton } from '@/components/trackngo/DocumentDetailView';
import { HolderStatusCard } from '@/components/trackngo/HolderStatusCard';
import { LazyScanQrModal as ScanQrModal } from '@/components/trackngo/LazyScanQrModal';
import type { DocumentPage } from '@/hooks/use-document-page';
import { describeHolder } from '@/lib/document-holder';

const CLOSED_STATUSES = ['completed', 'released', 'archived', 'vetoed'];

type PaperAction = 'forward' | 'release' | 'resend';

const ACTION_COPY: Record<
    PaperAction,
    {
        title: string;
        confirm: string;
        url: (id: number) => string;
        body: (remarks: string) => Record<string, string>;
    }
> = {
    forward: {
        title: 'Forward',
        confirm: 'Forward',
        url: (id) => `/documents/${id}/approve-next`,
        body: (remarks) => ({ remarks }),
    },
    release: {
        title: 'Release to Applicant',
        confirm: 'Release',
        url: (id) => `/documents/${id}/release`,
        body: (remarks) => ({ remarks }),
    },
    resend: {
        title: 'Resend Paper',
        confirm: 'Resend',
        url: (id) => `/documents/${id}/resubmit`,
        body: (remarks) => ({ mode: 'paper', note: remarks }),
    },
};

const formatWhen = (iso?: string | null) =>
    iso
        ? new Date(iso).toLocaleString('en-PH', {
              month: 'short',
              day: 'numeric',
              hour: 'numeric',
              minute: '2-digit',
          })
        : '';

/**
 * Actions on a paper-only document (see PaperRoutingService). The paper is received by scanning the QR on its routing
 * slip; with the paper in hand the holder forwards it to the next person (or completes / releases it at the end), or
 * returns it to its creator, each with remarks. Returned paper is resent by its creator once it is back with them.
 */
export function PaperRouteActions({
    page,
    isHolder,
}: {
    page: DocumentPage;
    isHolder: boolean;
}) {
    const { doc, users } = page;
    const { errors } = usePage<any>().props;
    const info = doc.route_info ?? {};
    const paper = doc.paper_routing ?? {};
    const status = String(doc.status || '').toLowerCase();
    const [scanOpen, setScanOpen] = useState(false);
    const [action, setAction] = useState<PaperAction | null>(null);
    const [remarks, setRemarks] = useState('');
    const [sending, setSending] = useState(false);

    const reload = () =>
        router.reload({ only: ['dbDocument', 'dbAuditTrail'] });

    const next: string | null = info.next_name ?? null;
    const forwardLabel = next
        ? `Forward to ${next}`
        : info.ends_with === 'release'
          ? 'Forward to Receiving for Release'
          : 'Complete';

    const open = (kind: PaperAction) => {
        setRemarks('');
        setAction(kind);
    };

    const submit = () => {
        if (!action) {
            return;
        }

        const copy = ACTION_COPY[action];
        setSending(true);
        router.post(copy.url(doc.document_id), copy.body(remarks.trim()), {
            preserveState: true,
            preserveScroll: true,
            onSuccess: () => {
                ['tng:fsm-refresh', 'tng:document-sent'].forEach((name) =>
                    window.dispatchEvent(new CustomEvent(name)),
                );
                setAction(null);
                page.setSuccessState({
                    isOpen: true,
                    title: 'Successfully',
                    message:
                        action === 'resend'
                            ? 'Paper resent along its route. The first person scans it when it reaches them.'
                            : action === 'release'
                              ? 'Paper document released to the applicant.'
                              : next
                                ? `Paper forwarded to ${next}. They scan the QR when it reaches them.`
                                : info.ends_with === 'release'
                                  ? 'Paper forwarded to Receiving for release.'
                                  : 'Paper document completed.',
                });
            },
            onError: () => setAction(null),
            onFinish: () => setSending(false),
        });
    };

    const errorNote = (errors?.paper || errors?.route || errors?.files) && (
        <p
            role="alert"
            className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 p-3 text-[13px] text-red-700"
        >
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{errors.paper || errors.route || errors.files}</span>
        </p>
    );

    const scanModal = (
        <ScanQrModal
            isOpen={scanOpen}
            onClose={() => setScanOpen(false)}
            onReceived={reload}
        />
    );

    // Returns always go back to the creator (the page's Return dialog names them)
    const returnButton = (
        <button
            type="button"
            onClick={() => page.setReturnModalOpen(true)}
            className={actionButton.secondary}
        >
            Return Document
        </button>
    );

    if (CLOSED_STATUSES.includes(status)) {
        return (
            <p className="rounded-lg border border-slate-200 bg-slate-50 px-4 py-3 text-center text-[14px] font-medium text-slate-600">
                {status === 'vetoed'
                    ? 'Vetoed — returned to the filer'
                    : info.ends_with === 'release'
                      ? 'Released / Completed'
                      : 'Completed'}
            </p>
        );
    }

    // The paper is (or should be) coming to this viewer: scan it in
    if (paper.can_receive) {
        return (
            <>
                {errorNote}
                <div
                    className="rounded-[8px] border border-amber-200 bg-amber-50 p-4 text-center"
                    role="status"
                >
                    <p className="flex items-center justify-center gap-1.5 text-[14px] font-semibold text-amber-800">
                        <Clock className="h-4 w-4" />
                        {status === 'returned'
                            ? 'Returned · paper on the way back'
                            : 'Paper on the way'}
                    </p>
                    {paper.receive_note && (
                        <p className="mt-1 text-[12px] text-amber-700">
                            {paper.receive_note}
                        </p>
                    )}
                </div>
                <button
                    type="button"
                    onClick={() => setScanOpen(true)}
                    className={actionButton.primary}
                >
                    <span className="inline-flex items-center justify-center gap-2">
                        <QrCode className="h-4 w-4" />
                        Scan QR to Receive
                    </span>
                </button>
                {scanModal}
            </>
        );
    }

    if (!isHolder || !paper.in_hand) {
        return (
            <HolderStatusCard
                variant={status === 'returned' ? 'waiting' : 'forwarded'}
                title={
                    status === 'returned'
                        ? 'Returned for Correction'
                        : 'On its route'
                }
                holder={describeHolder(doc, users)}
                message={
                    paper.in_hand
                        ? `Paper received${paper.received_by ? ` by ${paper.received_by}` : ''}${paper.received_at ? ` · ${formatWhen(paper.received_at)}` : ''}`
                        : 'Paper on the way · not scanned in yet'
                }
            />
        );
    }

    const modalCopy = action ? ACTION_COPY[action] : null;
    const modalTitle = action === 'forward' ? forwardLabel : modalCopy?.title;

    return (
        <>
            {errorNote}
            {status === 'returned' ? (
                <button
                    type="button"
                    onClick={() => open('resend')}
                    className={actionButton.danger}
                >
                    <span className="inline-flex items-center justify-center gap-2">
                        <Send className="h-4 w-4" />
                        Resend Paper
                    </span>
                </button>
            ) : status === 'approved' && info.ends_with === 'release' ? (
                <>
                    <button
                        type="button"
                        onClick={() => open('release')}
                        className={actionButton.primary}
                    >
                        Release to Applicant
                    </button>
                    {returnButton}
                </>
            ) : (
                <>
                    <button
                        type="button"
                        onClick={() => open('forward')}
                        className={actionButton.primary}
                    >
                        <span className="inline-flex items-center justify-center gap-2">
                            {next || info.ends_with === 'release' ? (
                                <Send className="h-4 w-4" />
                            ) : (
                                <CheckCircle2 className="h-4 w-4" />
                            )}
                            {forwardLabel}
                        </span>
                    </button>
                    {returnButton}
                </>
            )}

            <BaseModal
                isOpen={action !== null}
                onClose={() => setAction(null)}
                title={modalTitle}
                identifier={doc.reference_number}
                icon={
                    action === 'resend' ? (
                        <Send className="h-5 w-5" />
                    ) : (
                        <CheckCircle2 className="h-5 w-5" />
                    )
                }
                maxWidth="max-w-lg"
                footer={
                    <>
                        <button
                            type="button"
                            onClick={() => setAction(null)}
                            className="rounded-lg px-4 py-2 text-sm font-medium text-slate-600 transition-colors hover:bg-slate-200"
                        >
                            Cancel
                        </button>
                        <button
                            type="button"
                            onClick={submit}
                            disabled={sending}
                            className="rounded-lg bg-[#0066cc] px-6 py-2.5 text-sm font-medium text-white shadow-md shadow-blue-600/25 transition-all hover:bg-[#005bb5] disabled:opacity-60"
                        >
                            {sending ? 'Saving…' : modalCopy?.confirm}
                        </button>
                    </>
                }
            >
                <div className="space-y-3">
                    {action === 'forward' && next && (
                        <p className="text-sm text-slate-600">
                            Hand the paper to{' '}
                            <span className="font-semibold text-slate-900">
                                {next}
                            </span>
                            . They scan the QR when it reaches them.
                        </p>
                    )}
                    {action === 'resend' && (
                        <p className="text-sm text-slate-600">
                            The corrected paper goes along its route again,
                            starting with the first person.
                        </p>
                    )}
                    <div>
                        <label className="mb-1.5 block text-sm font-medium text-slate-700">
                            Remarks
                        </label>
                        <textarea
                            value={remarks}
                            onChange={(e) => setRemarks(e.target.value)}
                            maxLength={500}
                            rows={4}
                            placeholder="Notes for the next person (optional)..."
                            className="w-full rounded-lg border border-slate-200 bg-white p-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-[#0066cc] focus:ring-1 focus:ring-[#0066cc] focus:outline-none"
                        />
                    </div>
                </div>
            </BaseModal>
        </>
    );
}
