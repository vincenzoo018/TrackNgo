import { router } from '@inertiajs/react';
import { Send } from 'lucide-react';
import { useState } from 'react';
import { BaseModal } from '@/components/trackngo/BaseModal';

/**
 * Resubmit a returned document whose files were edited in the system: the drafts become the new versions (the main
 * document a new version, each supporting file a new version of itself) and it goes back along its route.
 */
export function ResubmitEditsModal({
    open,
    onClose,
    doc,
    fileNames,
    onSent,
}: {
    open: boolean;
    onClose: () => void;
    doc: any;
    /** The edited files (drafts) */
    fileNames: string[];
    onSent: (message: string) => void;
}) {
    const [note, setNote] = useState('');
    const [sending, setSending] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const submit = (e?: React.FormEvent) => {
        e?.preventDefault();

        if (note.trim().length < 5) {
            setError('Describe the correction in a few words.');

            return;
        }

        setSending(true);
        setError(null);
        router.post(`/documents/${doc.document_id}/resubmit`, { mode: 'edits', note: note.trim() }, {
            preserveScroll: true,
            onSuccess: (pageProps: any) => {
                setNote('');
                onClose();
                onSent(pageProps?.props?.flash?.success || 'Correction resent for re-check.');
            },
            onError: (errors) => setError((Object.values(errors)[0] as string) || 'The correction could not be resubmitted.'),
            onFinish: () => setSending(false),
        });
    };

    return (
        <BaseModal
            isOpen={open}
            onClose={sending ? () => {} : onClose}
            title="Resubmit Corrections"
            identifier={doc.reference_number}
            icon={<Send className="h-5 w-5" />}
            maxWidth="max-w-lg"
            formProps={{ onSubmit: submit }}
            footer={
                <>
                    <button type="button" onClick={onClose} disabled={sending} className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50">
                        Cancel
                    </button>
                    <button type="submit" disabled={sending} className="rounded-lg bg-[var(--tng-blue-600)] px-4 py-2 text-sm font-medium text-white hover:bg-[var(--tng-blue-700)] disabled:opacity-50">
                        {sending ? 'Resubmitting…' : 'Resubmit'}
                    </button>
                </>
            }
        >
            <div className="space-y-3">
                <div>
                    <p className="mb-1.5 text-[13px] font-medium text-slate-800">Edited files</p>
                    <ul className="space-y-1 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-[13px] text-slate-700">
                        {fileNames.map((name) => <li key={name} className="truncate">{name}</li>)}
                    </ul>
                </div>
                <label className="block">
                    <span className="mb-1.5 block text-[13px] font-medium text-slate-800">What did you correct? <span className="text-red-500">*</span></span>
                    <textarea
                        value={note}
                        onChange={(e) => setNote(e.target.value)}
                        rows={3}
                        maxLength={500}
                        className="block w-full rounded-lg border border-slate-300 px-3 py-2 text-[14px] outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-500/15"
                        placeholder="e.g. Corrected the lot number and the total amount"
                    />
                </label>
                {error && <p className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-[13px] font-medium text-red-700">{error}</p>}
            </div>
        </BaseModal>
    );
}
