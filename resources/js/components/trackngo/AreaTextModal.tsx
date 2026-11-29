import { Check, Copy, FileDown, MessageSquareQuote, ScanText } from 'lucide-react';
import { useState } from 'react';
import { BaseModal } from '@/components/trackngo/BaseModal';
import { docxFromText } from '@/lib/docx-text';

/**
 * The text Area OCR read from the box drawn on the page, as paragraphs, in an editable box: corrected here, then
 * copied, downloaded as a Word file, or quoted in a comment.
 */
export function AreaTextModal({
    text,
    fileName,
    pageNumber,
    onClose,
    onComment,
    onDownloaded,
}: {
    /** null: closed */
    text: string | null;
    fileName: string;
    pageNumber: number;
    onClose: () => void;
    onComment?: (text: string) => void;
    /** After the Word file was saved (recorded in the audit trail) */
    onDownloaded?: () => void;
}) {
    // A new result remounts this dialog (the viewer keys it per run), so the box starts from the text read
    const [value, setValue] = useState(text ?? '');
    const [copied, setCopied] = useState(false);
    const [saving, setSaving] = useState(false);

    const copy = async () => {
        await navigator.clipboard.writeText(value);
        setCopied(true);
        setTimeout(() => setCopied(false), 2000);
    };

    const download = async () => {
        setSaving(true);

        try {
            const blob = await docxFromText(value);
            const url = URL.createObjectURL(blob);
            const link = document.createElement('a');
            link.href = url;
            link.download = `${fileName.replace(/\.[^.]+$/, '').replace(/[^a-z0-9]+/gi, '_')}_page${pageNumber}_text.docx`;
            link.click();
            URL.revokeObjectURL(url);
            onDownloaded?.();
        } finally {
            setSaving(false);
        }
    };

    const words = value.split(/\s+/).filter(Boolean).length;
    const button = 'inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-[13px] font-medium text-slate-700 transition-colors hover:bg-slate-50 disabled:opacity-50';

    return (
        <BaseModal
            isOpen={text !== null}
            onClose={onClose}
            title="Extracted Text"
            description={`Page ${pageNumber} · ${words.toLocaleString()} word${words === 1 ? '' : 's'}`}
            icon={<ScanText className="h-5 w-5" />}
            maxWidth="max-w-3xl"
            footer={
                <div className="flex w-full flex-wrap items-center justify-end gap-2">
                    <button type="button" onClick={copy} disabled={!value.trim()} className={button}>
                        {copied ? <Check className="h-4 w-4 text-emerald-600" /> : <Copy className="h-4 w-4" />}
                        {copied ? 'Copied' : 'Copy'}
                    </button>
                    <button type="button" onClick={download} disabled={!value.trim() || saving} className={button}>
                        <FileDown className="h-4 w-4" />
                        {saving ? 'Preparing…' : 'Download Word'}
                    </button>
                    {onComment && (
                        <button
                            type="button"
                            onClick={() => onComment(value)}
                            disabled={!value.trim()}
                            className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--tng-blue-600)] px-3 py-2 text-[13px] font-medium text-white transition-colors hover:bg-[var(--tng-blue-700)] disabled:opacity-50"
                        >
                            <MessageSquareQuote className="h-4 w-4" />
                            Comment
                        </button>
                    )}
                </div>
            }
        >
            <textarea
                value={value}
                onChange={(e) => setValue(e.target.value)}
                rows={16}
                spellCheck
                aria-label="Extracted text"
                className="block max-h-[60vh] min-h-[220px] w-full resize-y rounded-lg border border-slate-200 bg-white px-4 py-3 font-serif text-[15px] leading-relaxed text-slate-800 outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-500/15"
            />
        </BaseModal>
    );
}
