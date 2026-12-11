import { AlertCircle, FilePlus2, Highlighter } from 'lucide-react';
import { useState } from 'react';
import { cn } from '@/lib/utils';
import { BaseModal } from './BaseModal';

/** Why a document goes back: 'content' (what the returner annotated) or 'supporting' (a supporting document is missing) */
export type ReturnKind = 'content' | 'supporting';

/** One of the returner's own open anchored comments, and the file it is on (only those files go back to be corrected) */
export type ReturnAnnotation = { quoted_text: string; comment: string; file?: string };

type ReturnModalProps = {
    open: boolean;
    onClose: () => void;
    onConfirm: (reason: string, type: ReturnKind) => void;
    identifier?: string;
    /** The uploader: every return goes back to them (DocumentWorkflowService::uploaderFor) */
    returnTo?: { name: string; is_you: boolean } | null;
    /** The returner's open (not Fixed) anchored comments: a content return needs at least one */
    annotations?: ReturnAnnotation[];
    /** Paper-only: nothing to annotate, the content is corrected on paper */
    isPaper?: boolean;
    error?: string;
    isLoading?: boolean;
};

export function ReturnModal({ open, onClose, onConfirm, identifier, returnTo, annotations = [], isPaper = false, error, isLoading = false }: ReturnModalProps) {
    const [reason, setReason] = useState('');
    const [type, setType] = useState<ReturnKind | null>(null);
    const canReturnContent = isPaper || annotations.length > 0;

    // Opened again: start over; content is preselected once there is something annotated
    const [wasOpen, setWasOpen] = useState(open);

    if (open !== wasOpen) {
        setWasOpen(open);

        if (open) {
            setReason('');
            setType(canReturnContent && !isPaper ? 'content' : null);
        }
    }

    const ready = Boolean(type) && reason.trim() !== '' && (type !== 'content' || canReturnContent) && !isLoading;

    const choice = (value: ReturnKind, title: string, detail: string, Icon: typeof Highlighter, disabled = false) => (
        <button
            type="button"
            role="radio"
            aria-checked={type === value}
            disabled={disabled}
            onClick={() => setType(value)}
            className={cn(
                'flex items-start gap-3 rounded-xl border p-3 text-left transition-colors',
                type === value ? 'border-orange-500 bg-orange-50 ring-1 ring-orange-500' : 'border-slate-200 bg-white hover:border-slate-300',
                disabled && 'cursor-not-allowed opacity-55 hover:border-slate-200',
            )}
        >
            <span className={cn('mt-0.5 rounded-lg p-1.5', type === value ? 'bg-orange-100 text-orange-700' : 'bg-slate-100 text-slate-500')}>
                <Icon className="h-4 w-4" />
            </span>
            <span className="min-w-0">
                <span className="block text-sm font-semibold text-slate-900">{title}</span>
                <span className="mt-0.5 block text-xs text-slate-500">{detail}</span>
            </span>
        </button>
    );

    const annotationCount = `${annotations.length} annotation${annotations.length === 1 ? '' : 's'} by you`;
    // Only the annotated files go back to be corrected; the other files stay as they are
    const files = [...new Set(annotations.map((a) => a.file).filter((f): f is string => Boolean(f)))];

    return (
        <BaseModal
            isOpen={open}
            onClose={onClose}
            title="Return Document"
            identifier={identifier}
            description="Choose why it goes back to the uploader."
            icon={<AlertCircle className="h-5 w-5" />}
            maxWidth="max-w-lg"
            headerClassName="bg-orange-50 rounded-t-2xl"
            iconContainerClassName="bg-orange-100 text-orange-600"
            footer={
                <>
                    <button
                        onClick={onClose}
                        className="rounded-lg px-4 py-2 text-sm font-medium text-slate-600 transition-colors hover:bg-slate-200"
                    >
                        Cancel
                    </button>
                    <button
                        onClick={() => ready && type && onConfirm(reason.trim(), type)}
                        disabled={!ready}
                        className={cn(
                            'flex items-center gap-2 rounded-lg px-6 py-2.5 text-sm font-medium text-white transition-all',
                            ready ? 'bg-orange-600 shadow-md shadow-orange-600/25 hover:bg-orange-700' : 'cursor-not-allowed bg-slate-300',
                        )}
                    >
                        {isLoading ? 'Returning…' : 'Confirm Return'}
                    </button>
                </>
            }
        >
            <div className="space-y-5">
                {returnTo && (
                    <p className="text-sm text-slate-600">
                        Returns to <span className="font-semibold text-slate-900">{returnTo.is_you ? 'you' : returnTo.name}</span> (uploader)
                    </p>
                )}

                <div>
                    <p className="mb-1.5 text-sm font-medium text-slate-700">
                        Reason for Return <span className="text-red-500">*</span>
                    </p>
                    <div role="radiogroup" aria-label="Reason for return" className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                        {choice(
                            'content',
                            'Content correction',
                            isPaper ? 'Corrected on paper' : canReturnContent ? annotationCount : 'Annotate the document first',
                            Highlighter,
                            !canReturnContent,
                        )}
                        {choice('supporting', 'Missing supporting document', 'The uploader attaches it', FilePlus2)}
                    </div>
                </div>

                {type === 'content' && annotations.length > 0 && (
                    <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2">
                        {files.length > 0 && (
                            <p className="flex flex-wrap items-center gap-1.5 text-xs text-slate-600">
                                Files to correct:
                                {files.map((name) => (
                                    <span key={name} className="max-w-full truncate rounded-md bg-white px-1.5 py-0.5 font-medium text-slate-800 ring-1 ring-slate-200">
                                        {name}
                                    </span>
                                ))}
                            </p>
                        )}
                        <ul className={cn('max-h-28 space-y-1 overflow-y-auto', files.length > 0 && 'mt-2 border-t border-slate-200 pt-2')}>
                            {annotations.map((a, i) => (
                                <li key={i} className="truncate text-xs text-slate-600">
                                    {files.length > 1 && a.file && <span className="text-slate-400">{a.file} · </span>}
                                    <span className="font-medium text-slate-800">“{a.quoted_text}”</span> — {a.comment}
                                </li>
                            ))}
                        </ul>
                    </div>
                )}

                <div>
                    <label htmlFor="return-remarks" className="mb-1.5 block text-sm font-medium text-slate-700">
                        Remarks <span className="text-red-500">*</span>
                    </label>
                    <textarea
                        id="return-remarks"
                        value={reason}
                        onChange={(e) => setReason(e.target.value)}
                        placeholder={type === 'supporting' ? 'Which supporting document is missing?' : 'Summarize the corrections needed...'}
                        rows={4}
                        className="w-full rounded-lg border border-slate-200 bg-white p-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-orange-500 focus:outline-none focus:ring-1 focus:ring-orange-500"
                    />
                </div>

                {error && <p className="text-sm text-red-600">{error}</p>}
            </div>
        </BaseModal>
    );
}
