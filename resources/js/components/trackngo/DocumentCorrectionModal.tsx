import { router } from '@inertiajs/react';
import { AlertCircle, CheckCircle2, FileText, Loader2, UploadCloud, X } from 'lucide-react';
import React, { useRef, useState } from 'react';
import { fileKey, useSupportingFileText } from '@/hooks/use-supporting-file-text';
import { ACCEPTED_FILE_TYPES, acceptFiles, useUploadLimits } from '@/lib/upload-files';
import { cn } from '@/lib/utils';
import { BaseModal } from './BaseModal';
import { ResignNotice, VersionFileField, useVersionFile } from './DocumentRevisionModal';

type DocumentCorrectionModalProps = {
    open: boolean;
    onClose: () => void;
    document: any;
    returnReason?: string;
    /** The document's comments: the open notes on each annotated file are counted */
    comments?: any[];
    onSuccess?: () => void;
};

/** A file sent back for content correction (DocumentEditService::correctionFiles) */
type CorrectionFile = { target: string; attachment_id: number | null; name: string; is_main: boolean; can_change: boolean };

/** version: the corrected main file becomes a new version; files: supporting files next to the main file */
type CorrectionMode = 'files' | 'version';

function formatBytes(bytes?: number): string {
    if (!bytes) {
        return '0 B';
    }

    const k = 1024;
    const sizes = ['B', 'KB', 'MB', 'GB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));

    return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + ' ' + sizes[i];
}

/** Who returned the document: the latest "return" routing slip (falls back to the holder's office). */
export function findReturner(doc: any): string {
    const slip = [...(doc?.routing_slips || [])].reverse().find((s: any) => s.action === 'return');

    return slip?.from_user?.name || slip?.sender_name || 'the office that returned it';
}

/** Where the correction goes next, and the submit button's words */
function correctionDestination(doc: any): { destination: string; submitLabel: string; sent: string } {
    const returner = findReturner(doc);
    // A routed document goes through its route again from the first person who approved it (re-check);
    // the older fixed flow goes straight back to whoever returned it
    const routed = Boolean(doc?.route_info);
    const recheckBy: string = doc?.route_info?.next_name ?? (doc?.route_info?.ends_with === 'release' ? 'Receiving' : returner);

    return {
        destination: routed ? `will be resent to ${recheckBy} for re-check` : `will be sent back to ${returner}`,
        submitLabel: routed ? `Submit & Resend to ${recheckBy}` : `Submit & Send Back to ${returner}`,
        sent: routed ? `Correction resent to ${recheckBy} for re-check.` : `Correction submitted and sent back to ${returner}.`,
    };
}

/** The message once the correction is sent (read from the document as it was before sending) */
export function correctionSentMessage(doc: any): string {
    return correctionDestination(doc).sent;
}

/**
 * Returned document (always with its uploader) → the uploader sends the correction on (POST /documents/{id}/resubmit):
 * a routed document goes through its route again for re-check, a fixed-flow one back to whoever returned it.
 * Returned for content correction, only the files the returner annotated are corrected (AnnotatedCorrectionModal);
 * for a missing supporting document, the missing files and/or a new main document (MissingFilesModal); a return from
 * before return reasons: supporting files, or the corrected main file as a new version (FilesCorrectionModal).
 */
export function DocumentCorrectionModal(props: DocumentCorrectionModalProps) {
    if (props.document?.return_type === 'content' && Array.isArray(props.document?.correction_files)) {
        return <AnnotatedCorrectionModal {...props} />;
    }

    return props.document?.return_type === 'supporting' ? <MissingFilesModal {...props} /> : <FilesCorrectionModal {...props} />;
}

/** Picked supporting files: a drop zone, then each file with its size and whether it is still being read */
function SupportingFilesField({ files, onAdd, onRemove, fileText, uploadLimits, label }: {
    files: File[];
    onAdd: (files: File[]) => void;
    onRemove: (index: number) => void;
    fileText: ReturnType<typeof useSupportingFileText>;
    uploadLimits: ReturnType<typeof useUploadLimits>;
    label: React.ReactNode;
}) {
    const inputRef = useRef<HTMLInputElement>(null);
    const [dragActive, setDragActive] = useState(false);
    const add = (list: FileList | null) => {
        // Copy the files first: clearing the input empties its FileList in place (Chrome / Edge)
        const picked = list ? Array.from(list) : [];

        if (inputRef.current) {
            inputRef.current.value = '';
        }

        if (picked.length) {
            onAdd(picked);
        }
    };

    return (
        <div>
            <label className="mb-1.5 block text-[13px] font-medium text-slate-800">{label}</label>
            <input ref={inputRef} type="file" multiple accept={ACCEPTED_FILE_TYPES} className="hidden" onChange={(e) => add(e.target.files)} />
            <div
                onClick={() => inputRef.current?.click()}
                onDragOver={(e) => {
                    e.preventDefault();
                    setDragActive(true);
                }}
                onDragLeave={() => setDragActive(false)}
                onDrop={(e) => {
                    e.preventDefault();
                    setDragActive(false);
                    add(e.dataTransfer.files);
                }}
                className={cn(
                    'flex cursor-pointer flex-col items-center justify-center rounded-lg border-2 border-dashed p-6 text-center transition-colors',
                    dragActive ? 'border-rose-400 bg-rose-50' : 'border-slate-200 bg-slate-50 hover:border-rose-300 hover:bg-rose-50/40',
                )}
            >
                <UploadCloud className="mb-2 h-6 w-6 text-rose-500" />
                <p className="text-[14px] font-medium text-slate-800">Click to choose files or drag them here</p>
                <p className="mt-1 text-[12px] text-slate-500">
                    PDF, Word (.docx), PNG or JPG · up to {uploadLimits.maxFiles} files, max. {uploadLimits.maxLabel} each
                    {files.length > 0 && files.length < uploadLimits.maxFiles && ` · ${uploadLimits.maxFiles - files.length} more allowed`}
                </p>
            </div>

            {files.length > 0 && (
                <ul className="mt-3 space-y-2">
                    {files.map((file, idx) => (
                        <li key={`${file.name}-${idx}`} className="flex items-center justify-between gap-3 rounded-lg border border-slate-200 bg-white px-3 py-2">
                            <div className="min-w-0">
                                <p className="truncate text-[13px] font-medium text-slate-800">{file.name}</p>
                                <p className="flex items-center gap-1 text-[12px] text-slate-500">
                                    {formatBytes(file.size)}
                                    {fileText.isReading(file)
                                        ? <><span aria-hidden="true">·</span><Loader2 className="h-3 w-3 animate-spin text-rose-500" /> Reading text…</>
                                        : fileText.convertedFor(file) && ' · Converted to a searchable PDF'}
                                </p>
                            </div>
                            <button
                                type="button"
                                onClick={() => onRemove(idx)}
                                className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                                aria-label={`Remove ${file.name}`}
                            >
                                <X className="h-4 w-4" />
                            </button>
                        </li>
                    ))}
                </ul>
            )}
        </div>
    );
}

/**
 * Returned for a missing supporting document: from the reason given, the uploader attaches the missing file(s), uploads
 * a new main document (it becomes the next version and is signed again), or both. No existing supporting file changes.
 */
function MissingFilesModal({ open, onClose, document: doc, returnReason, onSuccess }: DocumentCorrectionModalProps) {
    const [addFilesOn, setAddFilesOn] = useState(true);
    const [replaceMainOn, setReplaceMainOn] = useState(false);
    const [files, setFiles] = useState<File[]>([]);
    const [note, setNote] = useState('');
    const [isUploading, setIsUploading] = useState(false);
    const [errorMessage, setErrorMessage] = useState<string | null>(null);
    const uploadLimits = useUploadLimits();
    const fileText = useSupportingFileText(uploadLimits.maxBytes);
    const mainFile = useVersionFile();
    const canReplaceMain = Boolean(doc?.abilities?.create_revision);
    const nextVersion = (Number(doc?.revision_info?.current) || 1) + 1;
    const docRef = doc?.reference_number ?? doc?.tracking_number ?? 'Document';
    const reasonText = returnReason || doc?.return_reason || 'A supporting document is missing.';
    const { destination, submitLabel } = correctionDestination(doc);
    const replacing = canReplaceMain && replaceMainOn;
    const filesReady = !addFilesOn || (files.length > 0 && fileText.reading.length === 0);
    const mainReady = !replacing || (Boolean(mainFile.file) && !mainFile.reading && note.trim().length >= 5);
    const ready = (addFilesOn || replacing) && filesReady && mainReady;

    const addFiles = (picked: File[]) => {
        const { accepted, problems } = acceptFiles(files, picked, uploadLimits);
        setErrorMessage(problems.length ? problems.join(' ') : null);

        if (accepted.length) {
            setFiles((prev) => [...prev, ...accepted]);
            fileText.read(accepted, (original, converted) => setFiles((prev) => prev.map((f) => (fileKey(f) === fileKey(original) ? converted : f))));
        }
    };

    const reset = () => {
        setFiles([]);
        fileText.clear();
        setNote('');
        setErrorMessage(null);
        setAddFilesOn(true);
        setReplaceMainOn(false);
        mainFile.reset();
    };

    const handleSubmit = (e?: React.FormEvent) => {
        e?.preventDefault();

        if (!ready) {
            setErrorMessage(!addFilesOn && !replacing
                ? 'Choose what you are sending: the missing files, a new main document, or both.'
                : !filesReady
                    ? (files.length > 0 ? 'Please wait until the files are read.' : 'Attach the missing file.')
                    : 'Choose the new main document and give the reason for it.');

            return;
        }

        setIsUploading(true);
        setErrorMessage(null);
        router.post(`/documents/${doc.document_id}/resubmit`, {
            mode: 'missing',
            note,
            ...(addFilesOn ? { files, files_ocr_text: files.map((f) => fileText.textFor(f)) } : {}),
            ...(replacing ? { main_file: mainFile.file, ...(mainFile.ocrText ? { ocr_text: mainFile.ocrText } : {}) } : {}),
        }, {
            forceFormData: true,
            preserveScroll: true,
            onSuccess: () => {
                reset();
                onSuccess?.();
                onClose();
            },
            onError: (errors) => setErrorMessage(Object.values(errors)[0] || 'The correction could not be submitted.'),
            onFinish: () => setIsUploading(false),
        });
    };

    const options: [boolean, (on: boolean) => void, string, string][] = [
        [addFilesOn, setAddFilesOn, 'Add supporting files', 'Attach the missing file(s) next to the main document'],
        ...(canReplaceMain
            ? [[replaceMainOn, setReplaceMainOn, 'Replace main document', `Upload a new main document as Version ${nextVersion}; it is signed again`] as [boolean, (on: boolean) => void, string, string]]
            : []),
    ];

    return (
        <BaseModal
            isOpen={open}
            onClose={isUploading ? () => {} : onClose}
            title="Attach Missing Document"
            identifier={docRef}
            description={`Send what was asked for. ${docRef} ${destination}.`}
            icon={<AlertCircle className="h-5 w-5 text-rose-600" />}
            maxWidth="max-w-xl"
            headerClassName="bg-rose-50/70 rounded-t-[8px]"
            iconContainerClassName="bg-rose-100 text-rose-600"
            formProps={{ onSubmit: handleSubmit }}
            footer={
                <>
                    <button type="button" onClick={onClose} disabled={isUploading} className="rounded-lg px-4 py-2 text-[14px] font-medium text-slate-600 transition-colors hover:bg-slate-100">
                        Cancel
                    </button>
                    <button
                        type="submit"
                        disabled={!ready || isUploading}
                        className="rounded-lg bg-rose-600 px-5 py-2 text-[14px] font-medium text-white transition-colors hover:bg-rose-700 disabled:opacity-60"
                    >
                        {isUploading ? 'Submitting...' : replacing && mainFile.reading ? 'Reading file...' : submitLabel}
                    </button>
                </>
            }
        >
            <div className="space-y-4">
                <div className="rounded-lg border border-rose-200 bg-rose-50/60 p-3.5">
                    <p className="text-[12px] font-medium text-rose-700">Missing supporting document</p>
                    <p className="mt-0.5 text-[14px] text-slate-900">{reasonText}</p>
                </div>

                {errorMessage && <div role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-[13px] text-red-700">{errorMessage}</div>}

                <div role="group" aria-label="What are you sending back?" className={cn('grid grid-cols-1 gap-2', options.length > 1 && 'sm:grid-cols-2')}>
                    {options.map(([on, setOn, label, hint]) => (
                        <label
                            key={label}
                            className={cn(
                                'flex cursor-pointer items-start gap-2.5 rounded-lg border p-3 transition-colors',
                                on ? 'border-rose-400 bg-rose-50 ring-1 ring-rose-400' : 'border-slate-200 bg-white hover:bg-slate-50',
                            )}
                        >
                            <input
                                type="checkbox"
                                checked={on}
                                onChange={(e) => {
                                    setOn(e.target.checked);
                                    setErrorMessage(null);
                                }}
                                className="mt-0.5 h-4 w-4 accent-rose-600"
                            />
                            <span>
                                <span className="block text-[13px] font-semibold text-slate-900">{label}</span>
                                <span className="mt-0.5 block text-[12px] text-slate-500">{hint}</span>
                            </span>
                        </label>
                    ))}
                </div>

                {addFilesOn && (
                    <SupportingFilesField
                        files={files}
                        onAdd={addFiles}
                        onRemove={(idx) => setFiles((prev) => prev.filter((_, i) => i !== idx))}
                        fileText={fileText}
                        uploadLimits={uploadLimits}
                        label={<>Missing Files <span className="text-rose-500">*</span></>}
                    />
                )}

                {replacing && (
                    <>
                        <ResignNotice doc={doc} sendsBack />
                        <VersionFileField picker={mainFile} tone="rose" />
                    </>
                )}

                <div>
                    <label htmlFor="missing-note" className="mb-1.5 block text-[13px] font-medium text-slate-800">
                        {replacing
                            ? <>What Was Changed <span className="text-rose-500">*</span></>
                            : <>Notes <span className="font-normal text-slate-400">(Optional)</span></>}
                    </label>
                    <textarea
                        id="missing-note"
                        rows={3}
                        maxLength={500}
                        value={note}
                        onChange={(e) => setNote(e.target.value)}
                        placeholder={replacing ? 'e.g. Uploaded the signed application form.' : 'e.g. Attached the missing barangay clearance.'}
                        className="w-full rounded-lg border border-slate-200 p-3 text-[14px] focus:border-rose-500 focus:outline-none focus:ring-1 focus:ring-rose-500"
                    />
                </div>
            </div>
        </BaseModal>
    );
}

/**
 * Content correction: one row per annotated file (the only files that may change). Each gets its corrected file
 * (the main one becomes a new version, a supporting one replaces the earlier file, which is kept as its earlier
 * version) unless it was already edited in the system; the other files stay as they are, with their signatures.
 */
function AnnotatedCorrectionModal({ open, onClose, document: doc, returnReason, comments = [], onSuccess }: DocumentCorrectionModalProps) {
    const files: CorrectionFile[] = doc?.correction_files ?? [];
    const edited = new Set<string>((doc?.edit_info?.drafts ?? []).map((d: any) => String(d.target)));
    const [chosen, setChosen] = useState<Record<string, File>>({});
    const [note, setNote] = useState('');
    const [isUploading, setIsUploading] = useState(false);
    const [errorMessage, setErrorMessage] = useState<string | null>(null);
    const inputs = useRef<Record<string, HTMLInputElement | null>>({});
    const uploadLimits = useUploadLimits();
    // Each file is read like at filing (text, and a searchable PDF for a scan or photo)
    const fileText = useSupportingFileText(uploadLimits.maxBytes);
    const { destination, submitLabel } = correctionDestination(doc);
    const docRef = doc?.reference_number ?? doc?.tracking_number ?? 'Document';
    const reasonText = returnReason || doc?.return_reason || '';
    const nextVersion = (Number(doc?.revision_info?.current) || 1) + 1;

    const chosenCount = Object.keys(chosen).length;
    const editedCount = files.filter((f) => edited.has(f.target)).length;
    const ready = (chosenCount > 0 || editedCount > 0) && fileText.reading.length === 0 && note.trim().length >= 5 && !isUploading;

    // The open notes on each file (older notes without a file are about the main document)
    // Only the open notes on the file as it is now (a main-file note on an earlier version is history)
    const currentVersion = Number(doc?.revision_info?.current) || 1;
    const notesOn = (file: CorrectionFile) => comments.filter((c: any) => c.is_anchored && c.quoted_text && !c.fixed_at
        && (file.is_main
            ? !c.attachment_id && (!c.version_number || Number(c.version_number) === currentVersion)
            : Number(c.attachment_id) === file.attachment_id)).length;

    const pick = (target: string, list: FileList | null) => {
        // Copy the files first: clearing the input empties its FileList in place (Chrome / Edge)
        const picked = Array.from(list ?? []).slice(0, 1);
        const input = inputs.current[target];

        if (input) {
            input.value = '';
        }

        if (!picked.length) {
            return;
        }

        const others = Object.entries(chosen).filter(([key]) => key !== target).map(([, file]) => file);
        const { accepted, problems } = acceptFiles(others, picked, uploadLimits);
        setErrorMessage(problems.length ? problems.join(' ') : null);

        if (accepted.length) {
            setChosen((prev) => ({ ...prev, [target]: accepted[0] }));
            fileText.read(accepted, (original, converted) => setChosen((prev) => (
                prev[target] && fileKey(prev[target]) === fileKey(original) ? { ...prev, [target]: converted } : prev
            )));
        }
    };

    const remove = (target: string) => setChosen((prev) => {
        const next = { ...prev };
        delete next[target];

        return next;
    });

    const reset = () => {
        setChosen({});
        fileText.clear();
        setNote('');
        setErrorMessage(null);
    };

    const handleSubmit = (e?: React.FormEvent) => {
        e?.preventDefault();

        if (!ready) {
            setErrorMessage(chosenCount + editedCount === 0
                ? 'Choose the corrected file for at least one annotated file, or edit it in the system.'
                : fileText.reading.length > 0 ? 'Please wait until the files are read.' : 'Describe what you corrected.');

            return;
        }

        const main = chosen.main;
        const replacements: Record<string, File> = {};
        const texts: Record<string, string> = {};
        Object.entries(chosen).forEach(([target, file]) => {
            if (target !== 'main') {
                replacements[target] = file;
                texts[target] = fileText.textFor(file);
            }
        });

        setIsUploading(true);
        setErrorMessage(null);
        router.post(`/documents/${doc.document_id}/resubmit`, {
            mode: 'correct',
            note,
            ...(main ? { main_file: main, ocr_text: fileText.textFor(main) } : {}),
            replacements,
            replacements_ocr_text: texts,
        }, {
            forceFormData: true,
            preserveScroll: true,
            onSuccess: () => {
                reset();
                onSuccess?.();
                onClose();
            },
            onError: (errors) => {
                setErrorMessage(Object.values(errors)[0] || 'The correction could not be submitted.');
            },
            onFinish: () => setIsUploading(false),
        });
    };

    return (
        <BaseModal
            isOpen={open}
            onClose={isUploading ? () => {} : onClose}
            title="Correct Annotated Files"
            identifier={docRef}
            description={`Upload the corrected file for each annotated file. ${docRef} ${destination}.`}
            icon={<AlertCircle className="h-5 w-5 text-rose-600" />}
            maxWidth="max-w-xl"
            headerClassName="bg-rose-50/70 rounded-t-[8px]"
            iconContainerClassName="bg-rose-100 text-rose-600"
            formProps={{ onSubmit: handleSubmit }}
            footer={
                <>
                    <button
                        type="button"
                        onClick={onClose}
                        disabled={isUploading}
                        className="rounded-lg px-4 py-2 text-[14px] font-medium text-slate-600 transition-colors hover:bg-slate-100"
                    >
                        Cancel
                    </button>
                    <button
                        type="submit"
                        disabled={!ready}
                        className="rounded-lg bg-rose-600 px-5 py-2 text-[14px] font-medium text-white transition-colors hover:bg-rose-700 disabled:opacity-60"
                    >
                        {isUploading ? 'Submitting...' : fileText.reading.length > 0 ? 'Reading file...' : submitLabel}
                    </button>
                </>
            }
        >
            <div className="space-y-4">
                {reasonText && (
                    <div className="rounded-lg border border-rose-200 bg-rose-50/60 p-3.5">
                        <p className="text-[12px] font-medium text-rose-700">Reason for return</p>
                        <p className="mt-0.5 text-[14px] text-slate-900">{reasonText}</p>
                    </div>
                )}

                {errorMessage && (
                    <div role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-[13px] text-red-700">{errorMessage}</div>
                )}

                <div>
                    <p className="mb-1.5 text-[13px] font-medium text-slate-800">
                        Files to Correct <span className="text-rose-500">*</span>
                    </p>
                    <ul className="space-y-2">
                        {files.map((file) => {
                            const picked = chosen[file.target];
                            const notes = notesOn(file);

                            return (
                                <li key={file.target} className="flex items-center gap-3 rounded-lg border border-slate-200 bg-white px-3 py-2.5">
                                    <FileText className="h-4 w-4 shrink-0 text-rose-500" />
                                    <div className="min-w-0 flex-1">
                                        <p className="truncate text-[13px] font-medium text-slate-800">{file.name}</p>
                                        <p className="flex min-w-0 items-center gap-1 text-[12px] text-slate-500">
                                            {picked ? (
                                                <>
                                                    <span className="truncate">New: {picked.name} · {formatBytes(picked.size)}</span>
                                                    {fileText.isReading(picked)
                                                        ? <><Loader2 className="h-3 w-3 shrink-0 animate-spin text-rose-500" /> Reading…</>
                                                        : fileText.convertedFor(picked) && <span className="shrink-0">· Searchable PDF</span>}
                                                </>
                                            ) : (
                                                <span className="truncate">
                                                    {file.is_main ? `Main document · becomes Version ${nextVersion}` : 'Supporting file'}
                                                    {notes > 0 && ` · ${notes} note${notes === 1 ? '' : 's'}`}
                                                </span>
                                            )}
                                        </p>
                                    </div>
                                    {edited.has(file.target) ? (
                                        <span className="inline-flex shrink-0 items-center gap-1 rounded-md bg-emerald-50 px-2 py-1 text-[12px] font-medium text-emerald-700">
                                            <CheckCircle2 className="h-3.5 w-3.5" /> Edited
                                        </span>
                                    ) : picked ? (
                                        <button
                                            type="button"
                                            onClick={() => remove(file.target)}
                                            className="shrink-0 rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                                            aria-label={`Remove the corrected file for ${file.name}`}
                                        >
                                            <X className="h-4 w-4" />
                                        </button>
                                    ) : file.can_change ? (
                                        <button
                                            type="button"
                                            onClick={() => inputs.current[file.target]?.click()}
                                            className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-rose-200 px-2.5 py-1.5 text-[12px] font-medium text-rose-700 transition-colors hover:bg-rose-50"
                                        >
                                            <UploadCloud className="h-3.5 w-3.5" /> Choose file
                                        </button>
                                    ) : (
                                        <span className="shrink-0 text-[12px] text-slate-400">Uploaded by someone else</span>
                                    )}
                                    <input
                                        ref={(el) => {
                                            inputs.current[file.target] = el;
                                        }}
                                        type="file"
                                        accept={ACCEPTED_FILE_TYPES}
                                        className="hidden"
                                        onChange={(e) => pick(file.target, e.target.files)}
                                    />
                                </li>
                            );
                        })}
                    </ul>
                </div>

                {(chosen.main || edited.has('main')) && <ResignNotice doc={doc} sendsBack />}

                <div>
                    <label htmlFor="correction-note" className="mb-1.5 block text-[13px] font-medium text-slate-800">
                        What Was Corrected <span className="text-rose-500">*</span>
                    </label>
                    <textarea
                        id="correction-note"
                        rows={3}
                        maxLength={500}
                        value={note}
                        onChange={(e) => setNote(e.target.value)}
                        placeholder="e.g. Corrected the lot number and the budget total."
                        className="w-full rounded-lg border border-slate-200 p-3 text-[14px] focus:border-rose-500 focus:outline-none focus:ring-1 focus:ring-rose-500"
                    />
                </div>
            </div>
        </BaseModal>
    );
}

/** Missing / corrected supporting files kept next to the main file, or the corrected main file as a new version */
function FilesCorrectionModal({ open, onClose, document: doc, returnReason, onSuccess }: DocumentCorrectionModalProps) {
    const fileInputRef = useRef<HTMLInputElement>(null);
    const [files, setFiles] = useState<File[]>([]);
    const [note, setNote] = useState('');
    const [isUploading, setIsUploading] = useState(false);
    const [errorMessage, setErrorMessage] = useState<string | null>(null);
    const [dragActive, setDragActive] = useState(false);
    const uploadLimits = useUploadLimits();
    // Each file is read like the main document (text, and a searchable PDF for a scan or photo)
    const fileText = useSupportingFileText(uploadLimits.maxBytes);
    const canUploadVersion = Boolean(doc?.abilities?.create_revision);
    const [mode, setMode] = useState<CorrectionMode>('files');
    const versionMode = canUploadVersion && mode === 'version';
    const mainFile = useVersionFile();
    const nextVersion = (Number(doc?.revision_info?.current) || 1) + 1;

    const docRef = doc?.reference_number ?? doc?.tracking_number ?? 'Document';
    const reasonText = returnReason || doc?.return_reason || 'Document requires remediation or missing files.';
    const { destination, submitLabel } = correctionDestination(doc);
    const ready = versionMode
        ? Boolean(mainFile.file) && !mainFile.reading && note.trim().length >= 5
        : files.length > 0 && fileText.reading.length === 0;

    // Several files at once (picker or drop); wrong types, oversized files and files past the limit are refused with the reason
    const addFiles = (list: FileList | null) => {
        // Copy the files first: clearing the input empties its FileList in place (Chrome / Edge), which left nothing to add
        const picked = Array.from(list ?? []);

        if (fileInputRef.current) {
            fileInputRef.current.value = '';
        }

        if (!picked.length) {
            return;
        }

        const { accepted, problems } = acceptFiles(files, picked, uploadLimits);
        setErrorMessage(problems.length ? problems.join(' ') : null);

        if (accepted.length) {
            setFiles(prev => [...prev, ...accepted]);
            fileText.read(accepted, (original, converted) => setFiles(prev => prev.map(f => (fileKey(f) === fileKey(original) ? converted : f))));
        }
    };

    const reset = () => {
        setFiles([]);
        fileText.clear();
        setNote('');
        setErrorMessage(null);
        setMode('files');
        mainFile.reset();
    };

    const handleSubmit = (e?: React.FormEvent) => {
        e?.preventDefault();

        if (!ready) {
            setErrorMessage(versionMode
                ? 'Choose the corrected file and describe the correction.'
                : files.length > 0 ? 'Please wait until the files are read.' : 'Attach at least one corrected or missing file.');

            return;
        }

        setIsUploading(true);
        setErrorMessage(null);
        const payload = versionMode
            ? { mode: 'version', main_file: mainFile.file, note, ...(mainFile.ocrText ? { ocr_text: mainFile.ocrText } : {}) }
            : { files, files_ocr_text: files.map(f => fileText.textFor(f)), note };
        router.post(`/documents/${doc.document_id}/resubmit`, payload, {
            forceFormData: true,
            preserveScroll: true,
            onSuccess: () => {
                reset();
                onSuccess?.();
                onClose();
            },
            onError: (errors) => {
                setErrorMessage(Object.values(errors)[0] || 'The correction could not be submitted.');
            },
            onFinish: () => setIsUploading(false),
        });
    };

    return (
        <BaseModal
            isOpen={open}
            onClose={isUploading ? () => {} : onClose}
            title="Upload Document Correction"
            identifier={docRef}
            description={versionMode
                ? `Upload the corrected document as Version ${nextVersion}. ${docRef} ${destination}.`
                : `Attach the missing or corrected files. ${docRef} ${destination}.`}
            icon={<AlertCircle className="h-5 w-5 text-rose-600" />}
            maxWidth="max-w-xl"
            headerClassName="bg-rose-50/70 rounded-t-[8px]"
            iconContainerClassName="bg-rose-100 text-rose-600"
            formProps={{ onSubmit: handleSubmit }}
            footer={
                <>
                    <button
                        type="button"
                        onClick={onClose}
                        disabled={isUploading}
                        className="rounded-lg px-4 py-2 text-[14px] font-medium text-slate-600 transition-colors hover:bg-slate-100"
                    >
                        Cancel
                    </button>
                    <button
                        type="submit"
                        disabled={!ready || isUploading}
                        className="rounded-lg bg-rose-600 px-5 py-2 text-[14px] font-medium text-white transition-colors hover:bg-rose-700 disabled:opacity-60"
                    >
                        {isUploading ? 'Submitting...' : versionMode && mainFile.reading ? 'Reading file...' : submitLabel}
                    </button>
                </>
            }
        >
            <div className="space-y-4">
                <div className="rounded-lg border border-rose-200 bg-rose-50/60 p-3.5">
                    <p className="text-[12px] font-medium text-rose-700">Reason for return</p>
                    <p className="mt-0.5 text-[14px] text-slate-900">{reasonText}</p>
                </div>

                {errorMessage && (
                    <div role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-[13px] text-red-700">{errorMessage}</div>
                )}

                {canUploadVersion && (
                    <div role="radiogroup" aria-label="What are you sending back?" className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                        {([
                            ['version', 'Corrected main document', `Replaces the file as Version ${nextVersion}; earlier versions are kept`],
                            ['files', 'Supporting files', 'Missing or extra files attached next to the main document'],
                        ] as const).map(([value, label, hint]) => (
                            <button
                                key={value}
                                type="button"
                                role="radio"
                                aria-checked={mode === value}
                                onClick={() => {
                                    setMode(value);
                                    setErrorMessage(null);
                                }}
                                className={cn(
                                    'rounded-lg border p-3 text-left transition-colors',
                                    mode === value ? 'border-rose-400 bg-rose-50 ring-1 ring-rose-400' : 'border-slate-200 bg-white hover:bg-slate-50',
                                )}
                            >
                                <span className="block text-[13px] font-semibold text-slate-900">{label}</span>
                                <span className="mt-0.5 block text-[12px] text-slate-500">{hint}</span>
                            </button>
                        ))}
                    </div>
                )}

                {versionMode ? (
                    <>
                        <ResignNotice doc={doc} sendsBack />
                        <VersionFileField picker={mainFile} tone="rose" />
                    </>
                ) : (
                <div>
                    <label className="mb-1.5 block text-[13px] font-medium text-slate-800">
                        Corrected / Missing Files <span className="text-rose-500">*</span>
                    </label>
                    <input ref={fileInputRef} type="file" multiple accept={ACCEPTED_FILE_TYPES} className="hidden" onChange={(e) => addFiles(e.target.files)} />
                    <div
                        onClick={() => fileInputRef.current?.click()}
                        onDragOver={(e) => {
 e.preventDefault(); setDragActive(true); 
}}
                        onDragLeave={() => setDragActive(false)}
                        onDrop={(e) => {
 e.preventDefault(); setDragActive(false); addFiles(e.dataTransfer.files); 
}}
                        className={cn(
                            'flex cursor-pointer flex-col items-center justify-center rounded-lg border-2 border-dashed p-6 text-center transition-colors',
                            dragActive ? 'border-rose-400 bg-rose-50' : 'border-slate-200 bg-slate-50 hover:border-rose-300 hover:bg-rose-50/40'
                        )}
                    >
                        <UploadCloud className="mb-2 h-6 w-6 text-rose-500" />
                        <p className="text-[14px] font-medium text-slate-800">Click to choose files or drag them here</p>
                        <p className="mt-1 text-[12px] text-slate-500">
                            PDF, Word (.docx), PNG or JPG · up to {uploadLimits.maxFiles} files, max. {uploadLimits.maxLabel} each
                            {files.length > 0 && files.length < uploadLimits.maxFiles && ` · ${uploadLimits.maxFiles - files.length} more allowed`}
                        </p>
                    </div>

                    {files.length > 0 && (
                        <ul className="mt-3 space-y-2">
                            {files.map((file, idx) => (
                                <li key={`${file.name}-${idx}`} className="flex items-center justify-between gap-3 rounded-lg border border-slate-200 bg-white px-3 py-2">
                                    <div className="min-w-0">
                                        <p className="truncate text-[13px] font-medium text-slate-800">{file.name}</p>
                                        <p className="flex items-center gap-1 text-[12px] text-slate-500">
                                            {formatBytes(file.size)}
                                            {fileText.isReading(file)
                                                ? <><span aria-hidden="true">·</span><Loader2 className="h-3 w-3 animate-spin text-rose-500" /> Reading text…</>
                                                : fileText.convertedFor(file) && ' · Converted to a searchable PDF'}
                                        </p>
                                    </div>
                                    <button
                                        type="button"
                                        onClick={() => setFiles(prev => prev.filter((_, i) => i !== idx))}
                                        className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                                        aria-label={`Remove ${file.name}`}
                                    >
                                        <X className="h-4 w-4" />
                                    </button>
                                </li>
                            ))}
                        </ul>
                    )}
                </div>
                )}

                <div>
                    <label className="mb-1.5 block text-[13px] font-medium text-slate-800">
                        {versionMode
                            ? <>What Was Corrected <span className="text-rose-500">*</span></>
                            : <>Correction Notes <span className="font-normal text-slate-400">(Optional)</span></>}
                    </label>
                    <textarea
                        rows={3}
                        maxLength={500}
                        value={note}
                        onChange={(e) => setNote(e.target.value)}
                        placeholder={versionMode
                            ? 'e.g. Corrected the lot number and the applicant\'s name.'
                            : 'e.g. Attached the missing barangay clearance and updated application form.'}
                        className="w-full rounded-lg border border-slate-200 p-3 text-[14px] focus:border-rose-500 focus:outline-none focus:ring-1 focus:ring-rose-500"
                    />
                </div>
            </div>
        </BaseModal>
    );
}
