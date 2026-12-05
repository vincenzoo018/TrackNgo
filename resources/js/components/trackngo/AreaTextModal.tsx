import { Check, Copy, FileCheck2, FileDown, MessageSquareQuote, ScanText } from 'lucide-react';
import { useState } from 'react';
import { BaseModal } from '@/components/trackngo/BaseModal';

/** new: the page is not in the digital copy yet · append: below its saved text · replace: instead of it */
export type DigitalCopySaveMode = 'new' | 'append' | 'replace';

/** exists: the page is already in the digital copy (saved as "new"), so the person chooses Add below or Replace */
export type DigitalCopySaveResult = { status: 'saved' | 'exists'; message: string };

/**
 * The text Area OCR read from the box drawn on the page, as paragraphs, in an editable box: corrected here, then
 * copied, downloaded as a Word file, quoted in a comment, or saved to the document's digital copy (one Word copy for
 * the whole document, built page by page).
 */
export function AreaTextModal({
    text,
    fileName,
    pageNumber,
    pageSaved = false,
    onClose,
    onComment,
    onDownloaded,
    onSaveToDocument,
}: {
    /** null: closed */
    text: string | null;
    fileName: string;
    pageNumber: number;
    /** This page is already in the digital copy: saving asks Add below or Replace */
    pageSaved?: boolean;
    onClose: () => void;
    onComment?: (text: string) => void;
    /** After the Word file was saved (recorded in the audit trail) */
    onDownloaded?: () => void;
    /**
     * Keeps the checked text as this page of the document's digital copy (Word) inside the system; resolves with the
     * outcome, rejects with the reason. Omitted where saving is not allowed.
     */
    onSaveToDocument?: (text: string, mode: DigitalCopySaveMode) => Promise<DigitalCopySaveResult>;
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
            // The Word writer (JSZip) is loaded only when a Word file is made
            const { docxFromText } = await import('@/lib/docx-text');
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

    // "Save to document": the checked text becomes this page of the document's digital copy (no download / re-upload).
    // A page already in the copy (saved before, or just now from this dialog) asks first: add below or replace.
    const [storing, setStoring] = useState(false);
    const [savedHere, setSavedHere] = useState(false);
    const [choosing, setChoosing] = useState(false);
    const [saveResult, setSaveResult] = useState<{ ok: boolean; message: string } | null>(null);
    const saveToDocument = async (mode: DigitalCopySaveMode) => {
        if (!onSaveToDocument) {
            return;
        }

        setSaveResult(null);

        if (mode === 'new' && (pageSaved || savedHere)) {
            setChoosing(true);

            return;
        }

        setChoosing(false);
        setStoring(true);

        try {
            const result = await onSaveToDocument(value, mode);

            if (result.status === 'exists') {
                // Saved by someone else meanwhile
                setChoosing(true);
            } else {
                setSavedHere(true);
                setSaveResult({ ok: true, message: result.message });
            }
        } catch (err) {
            setSaveResult({ ok: false, message: err instanceof Error ? err.message : 'The text could not be saved. Try again.' });
        } finally {
            setStoring(false);
        }
    };

    const words = value.split(/\s+/).filter(Boolean).length;
    const button = 'inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-[13px] font-medium text-slate-700 transition-colors hover:bg-slate-50 disabled:opacity-50';
    const choiceButton = 'rounded-md border border-amber-300 bg-white px-2.5 py-1 text-[12px] font-semibold text-amber-900 transition-colors hover:bg-amber-100 disabled:opacity-50';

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
                        <button type="button" onClick={() => onComment(value)} disabled={!value.trim()} className={button}>
                            <MessageSquareQuote className="h-4 w-4" />
                            Comment
                        </button>
                    )}
                    {onSaveToDocument && (
                        <button
                            type="button"
                            onClick={() => saveToDocument('new')}
                            disabled={!value.trim() || storing || choosing}
                            title="Add this page's text to the document's digital copy (Word), kept with the document"
                            className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--tng-blue-600)] px-3 py-2 text-[13px] font-medium text-white transition-colors hover:bg-[var(--tng-blue-700)] disabled:opacity-50"
                        >
                            <FileCheck2 className="h-4 w-4" />
                            {storing ? 'Saving…' : 'Save to document'}
                        </button>
                    )}
                </div>
            }
        >
            {choosing && (
                <div role="alertdialog" aria-label={`Page ${pageNumber} is already in the digital copy`} className="mb-3 flex flex-wrap items-center gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2">
                    <p className="mr-auto text-[13px] font-medium text-amber-900">Page {pageNumber} is already in the digital copy.</p>
                    <button type="button" onClick={() => saveToDocument('append')} disabled={storing} className={choiceButton}>
                        Add below
                    </button>
                    <button type="button" onClick={() => saveToDocument('replace')} disabled={storing} className={choiceButton}>
                        Replace
                    </button>
                    <button type="button" onClick={() => setChoosing(false)} disabled={storing} className="rounded-md px-2.5 py-1 text-[12px] font-medium text-amber-800 hover:underline disabled:opacity-50">
                        Cancel
                    </button>
                </div>
            )}
            {saveResult && (
                <p
                    role="status"
                    className={`mb-3 rounded-lg border px-3 py-2 text-[13px] font-medium ${saveResult.ok ? 'border-emerald-200 bg-emerald-50 text-emerald-800' : 'border-red-200 bg-red-50 text-red-700'}`}
                >
                    {saveResult.message}
                </p>
            )}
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
