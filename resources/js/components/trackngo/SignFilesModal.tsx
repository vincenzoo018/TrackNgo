import { FileSignature, FileText, Image as ImageIcon, Lock } from 'lucide-react';
import { BaseModal } from '@/components/trackngo/BaseModal';
import type { SignableAttachment } from '@/lib/signature-layout';

const fileIcon = (name: string) => (/\.(png|jpe?g)$/i.test(name) ? ImageIcon : FileText);

/**
 * "Sign & Approve" on a document with supporting files: the signer ticks which files get their signature. The main
 * document is always signed (ticked and locked); the supporting files start ticked when an earlier signer chose them.
 */
export function SignFilesModal({
    isOpen,
    onClose,
    onConfirm,
    identifier,
    mainLabel,
    files,
    selected,
    onChange,
    message,
    confirmText,
    isLoading = false,
}: {
    isOpen: boolean;
    onClose: () => void;
    onConfirm: () => void;
    identifier?: string;
    /** The main document's name */
    mainLabel: string;
    /** The supporting files that can be signed */
    files: SignableAttachment[];
    selected: number[];
    onChange: (selected: number[]) => void;
    /** Where it goes next */
    message?: string;
    confirmText: string;
    isLoading?: boolean;
}) {
    const toggle = (id: number) => onChange(selected.includes(id) ? selected.filter((s) => s !== id) : [...selected, id]);
    const allTicked = files.length > 0 && files.every((f) => selected.includes(f.attachment_id));
    const count = 1 + selected.length;
    const row = 'flex items-center gap-3 rounded-lg border px-3 py-2.5';

    return (
        <BaseModal
            isOpen={isOpen}
            onClose={isLoading ? () => {} : onClose}
            title="Sign & Approve"
            identifier={identifier}
            icon={<FileSignature className="h-5 w-5" />}
            maxWidth="max-w-lg"
            footer={
                <>
                    <button
                        type="button"
                        onClick={onClose}
                        disabled={isLoading}
                        className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                    >
                        Cancel
                    </button>
                    <button
                        type="button"
                        onClick={onConfirm}
                        disabled={isLoading}
                        className="rounded-lg bg-[var(--tng-blue-600)] px-4 py-2 text-sm font-medium text-white shadow-sm hover:bg-[var(--tng-blue-700)] disabled:opacity-50"
                    >
                        {isLoading ? 'Signing…' : `${confirmText} (${count} file${count === 1 ? '' : 's'})`}
                    </button>
                </>
            }
        >
            <div className="space-y-3">
                <div className="flex items-center justify-between gap-3">
                    <p className="text-[14px] font-medium text-slate-800">Stamp my signature on:</p>
                    <button
                        type="button"
                        onClick={() => onChange(allTicked ? [] : files.map((f) => f.attachment_id))}
                        disabled={isLoading}
                        className="text-[13px] font-medium text-[var(--tng-blue-600)] hover:underline disabled:opacity-50"
                    >
                        {allTicked ? 'Clear supporting files' : 'Select all'}
                    </button>
                </div>

                <ul className="space-y-2" aria-label="Files to sign">
                    <li className={`${row} border-slate-200 bg-slate-50`}>
                        <input type="checkbox" checked disabled aria-label={`${mainLabel} (always signed)`} className="h-4 w-4 accent-[var(--tng-blue-600)]" />
                        <FileText className="h-4 w-4 shrink-0 text-slate-500" />
                        <span className="min-w-0 flex-1 truncate text-[14px] font-medium text-slate-900" title={mainLabel}>{mainLabel}</span>
                        <span className="flex shrink-0 items-center gap-1 text-[12px] text-slate-500">
                            <Lock className="h-3 w-3" />
                            Main document
                        </span>
                    </li>
                    {files.map((file) => {
                        const Icon = fileIcon(file.file_name);
                        const checked = selected.includes(file.attachment_id);

                        return (
                            <li key={file.attachment_id}>
                                <label className={`${row} cursor-pointer transition-colors ${checked ? 'border-blue-200 bg-blue-50/60' : 'border-slate-200 hover:bg-slate-50'}`}>
                                    <input
                                        type="checkbox"
                                        checked={checked}
                                        onChange={() => toggle(file.attachment_id)}
                                        disabled={isLoading}
                                        className="h-4 w-4 accent-[var(--tng-blue-600)]"
                                    />
                                    <Icon className="h-4 w-4 shrink-0 text-slate-500" />
                                    <span className="min-w-0 flex-1 truncate text-[14px] text-slate-800" title={file.file_name}>{file.file_name}</span>
                                    {(file.signature_ids?.length ?? 0) > 0 && (
                                        <span className="shrink-0 text-[12px] text-slate-500">
                                            {file.signature_ids!.length} signed
                                        </span>
                                    )}
                                </label>
                            </li>
                        );
                    })}
                </ul>

                {message && <p className="text-[13px] text-slate-600">{message}</p>}
            </div>
        </BaseModal>
    );
}
