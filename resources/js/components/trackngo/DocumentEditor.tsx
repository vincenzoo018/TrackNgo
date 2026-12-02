import { router } from '@inertiajs/react';
import { Check, ChevronLeft, ChevronRight, Eraser, FileText, Loader2, MessageSquareQuote, MousePointer2, RotateCcw, Trash2, Type, X, ZoomIn, ZoomOut } from 'lucide-react';
import type { MutableRefObject } from 'react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ConfirmActionModal } from '@/components/trackngo/ConfirmActionModal';
import { csrfHeaders } from '@/lib/csrf';
import { documentFileUrl } from '@/lib/document-files';
import { applyDocxEdits, markedDocx, renderedParagraph, renderedText } from '@/lib/docx-edit';
import type { DocxParagraphInfo } from '@/lib/docx-edit';
import { digitizeDocument } from '@/lib/ocr';
import { applyImageEdits, applyPdfEdits, changesFromOps, drawOps, measureAddedText, PDF_LOAD_OPTIONS } from '@/lib/pdf-edit';
import type { EditOp, EditTool } from '@/lib/pdf-edit';
import * as pdfjsLib from '@/lib/pdfjs';

/** A file the uploader may edit (DocumentEditService::editableFiles) */
export type EditableFile = { target: string; name: string; type: string; attachment_id: number | null };
export type FileDraft = { draft_id: number; target: string; operations: any; changes: any; updated_at: string | null };
export type AnchoredComment = {
    id: number;
    user_id: number;
    user_name?: string;
    user_role?: string;
    comment: string;
    quoted_text: string;
    attachment_id: number | null;
    page_number: number | null;
    fixed_at: string | null;
    fixed_by: number | null;
    fixed_by_name?: string | null;
    created_at?: string;
};

type Built = { file: Blob; ext: string; operations: unknown; changes: unknown; text: string | null };
type SurfaceApi = { build: (readText: boolean, onProgress: (message: string) => void) => Promise<Built | null> };
type Focus = { comment: AnchoredComment; nonce: number } | null;

const compact = (value: string) => value.toLowerCase().replace(/\s+/g, '');
const newId = () => Math.random().toString(36).slice(2, 10);

/** The current version of a supporting file (an edited file replaces its earlier version) */
export function currentAttachmentId(attachments: any[], attachmentId: number): number {
    let id = attachmentId;

    for (let guard = 0; guard < 50; guard++) {
        const next = attachments.find((a) => Number(a.previous_attachment_id) === id);

        if (!next) {
            break;
        }

        id = Number(next.attachment_id);
    }

    return id;
}

/** Which file (editor target) an anchored comment is about */
export function commentTarget(attachments: any[], comment: { attachment_id: number | null }): string {
    return comment.attachment_id ? String(currentAttachmentId(attachments, Number(comment.attachment_id))) : 'main';
}

async function fetchBytes(url: string): Promise<ArrayBuffer> {
    const res = await fetch(url, { credentials: 'same-origin' });

    if (!res.ok) {
        throw new Error(res.status === 404 ? 'The file is missing from storage.' : `The file could not be opened (HTTP ${res.status}).`);
    }

    return res.arrayBuffer();
}

// ── PDF / photo: replace text, add text, white-out ────────────────────────────────────────────────────────────

type TextItem = { str: string; x: number; y: number; w: number; h: number };
type Box = { x: number; y: number; w: number; h: number };
type Popover = { mode: 'replace' | 'text' | 'edit'; box: Box; text: string; opId?: string };

const SIZES_PT = [8, 9, 10, 11, 12, 14, 16, 18, 20, 24, 28];

function rectsForQuote(items: TextItem[], quote: string): Box[] {
    const needle = compact(quote);

    if (needle.length < 3) {
        return [];
    }

    let full = '';
    const ranges: [number, number, TextItem][] = [];
    items.forEach((item) => {
        const text = compact(item.str);
        ranges.push([full.length, full.length + text.length, item]);
        full += text;
    });

    const found: Box[] = [];

    for (let at = full.indexOf(needle); at !== -1; at = full.indexOf(needle, at + needle.length)) {
        ranges.forEach(([start, end, item]) => {
            if (start < at + needle.length && end > at && item.str.trim()) {
                found.push(item);
            }
        });
    }

    return found;
}

function PdfSurface({ url, kind, initialOps, comments, focus, apiRef, onDirty }: {
    url: string;
    kind: 'pdf' | 'image';
    initialOps: EditOp[];
    comments: AnchoredComment[];
    focus: Focus;
    apiRef: MutableRefObject<SurfaceApi | null>;
    onDirty: () => void;
}) {
    const [ops, setOps] = useState<EditOp[]>(initialOps);
    const [page, setPage] = useState(1);
    const [numPages, setNumPages] = useState(1);
    const [tool, setTool] = useState<EditTool | 'select'>('replace');
    const [font, setFont] = useState<'sans' | 'serif'>('sans');
    const [sizePt, setSizePt] = useState(11);
    const [zoom, setZoom] = useState(1);
    const [size, setSize] = useState({ width: 0, height: 0 });
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [drag, setDrag] = useState<{ start: { x: number; y: number }; box: Box } | null>(null);
    const [popover, setPopover] = useState<Popover | null>(null);
    const [selectedId, setSelectedId] = useState<string | null>(null);
    const [items, setItems] = useState<TextItem[]>([]);
    const [focusedQuote, setFocusedQuote] = useState<string | null>(null);

    const originalRef = useRef<ArrayBuffer | null>(null);
    const pdfRef = useRef<any>(null);
    const imageRef = useRef<HTMLImageElement | null>(null);
    const pageHeightPtRef = useRef(842);
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const overlayRef = useRef<HTMLCanvasElement>(null);
    const stageRef = useRef<HTMLDivElement>(null);
    const imageType = /\.png$/i.test(url.split(/[?#]/)[0]) ? 'image/png' : 'image/jpeg';

    const changeOps = (next: EditOp[]) => {
        setOps(next);
        onDirty();
    };

    // What "Save draft" builds: the original file with every edit applied
    useEffect(() => {
        apiRef.current = { build: async (readText, onProgress) => {
            if (ops.length === 0 || !originalRef.current) {
                return null;
            }

            if (kind === 'image') {
                const bytes = await applyImageEdits(originalRef.current, imageType, ops);

                return { file: new Blob([bytes as BlobPart], { type: imageType }), ext: imageType === 'image/png' ? 'png' : 'jpg', operations: ops, changes: changesFromOps('image', ops), text: null };
            }

            const { bytes, text } = await applyPdfEdits(originalRef.current, ops, { onProgress, readText });

            return { file: new Blob([bytes as BlobPart], { type: 'application/pdf' }), ext: 'pdf', operations: ops, changes: changesFromOps('pdf', ops), text };
        } };
    }, [apiRef, ops, kind, imageType]);

    // Load the original file once
    useEffect(() => {
        let cancelled = false;
        let task: any = null;
        let objectUrl: string | null = null;

        (async () => {
            try {
                const bytes = await fetchBytes(url);
                originalRef.current = bytes;

                if (kind === 'pdf') {
                    task = pdfjsLib.getDocument({ data: new Uint8Array(bytes.slice(0)), ...PDF_LOAD_OPTIONS });
                    const pdf = await task.promise;

                    if (cancelled) {
                        return;
                    }

                    pdfRef.current = pdf;
                    setNumPages(pdf.numPages);
                } else {
                    objectUrl = URL.createObjectURL(new Blob([bytes], { type: imageType }));
                    const img = new Image();
                    img.src = objectUrl;
                    await img.decode();
                    imageRef.current = img;
                }

                if (!cancelled) {
                    setLoading(false);
                }
            } catch (err) {
                if (!cancelled) {
                    setError(err instanceof Error ? err.message : 'The file could not be opened.');
                    setLoading(false);
                }
            }
        })();

        return () => {
            cancelled = true;
            task?.destroy();

            if (objectUrl) {
                URL.revokeObjectURL(objectUrl);
            }
        };
    }, [url, kind, imageType]);

    // Draw the page (fitted to the stage width)
    useEffect(() => {
        if (loading || error) {
            return;
        }

        let cancelled = false;
        let renderTask: any = null;

        (async () => {
            const stageWidth = Math.max(320, (stageRef.current?.clientWidth ?? 900) - 48);
            const canvas = canvasRef.current;

            if (!canvas) {
                return;
            }

            if (kind === 'pdf' && pdfRef.current) {
                const pdfPage = await pdfRef.current.getPage(page);
                const base = pdfPage.getViewport({ scale: 1 });
                pageHeightPtRef.current = base.height;
                const viewport = pdfPage.getViewport({ scale: (Math.min(stageWidth, 1100) / base.width) * zoom });
                const dpr = window.devicePixelRatio || 1;
                canvas.width = Math.round(viewport.width * dpr);
                canvas.height = Math.round(viewport.height * dpr);
                canvas.style.width = `${viewport.width}px`;
                canvas.style.height = `${viewport.height}px`;
                renderTask = pdfPage.render({ canvas, viewport: pdfPage.getViewport({ scale: viewport.scale * dpr }) });
                await renderTask.promise;

                if (cancelled) {
                    return;
                }

                setSize({ width: viewport.width, height: viewport.height });

                // Where each piece of text is (to fill in "replace" and to find the commented passages)
                const content = await pdfPage.getTextContent();
                setItems(content.items.filter((item: any) => typeof item.str === 'string').map((item: any) => {
                    const tx = pdfjsLib.Util.transform(viewport.transform, item.transform);
                    const height = Math.hypot(tx[2], tx[3]);

                    return {
                        str: item.str,
                        x: tx[4] / viewport.width,
                        y: (tx[5] - height) / viewport.height,
                        w: (item.width * viewport.scale) / viewport.width,
                        h: height / viewport.height,
                    };
                }));
            } else if (kind === 'image' && imageRef.current) {
                const img = imageRef.current;
                const width = Math.min(stageWidth, 1100) * zoom;
                const height = (img.naturalHeight / img.naturalWidth) * width;
                const dpr = window.devicePixelRatio || 1;
                canvas.width = Math.round(width * dpr);
                canvas.height = Math.round(height * dpr);
                canvas.style.width = `${width}px`;
                canvas.style.height = `${height}px`;
                canvas.getContext('2d')!.drawImage(img, 0, 0, canvas.width, canvas.height);
                setSize({ width, height });
                setItems([]);
            }
        })().catch(() => {
            // A cancelled render
        });

        return () => {
            cancelled = true;
            renderTask?.cancel?.();
        };
    }, [loading, error, kind, page, zoom]);

    const pageOps = ops.filter((op) => op.page === page);
    const quoteBoxes = useMemo(() => comments.filter((c) => !c.fixed_at).flatMap((c) => rectsForQuote(items, c.quoted_text)), [comments, items]);
    const focusBoxes = useMemo(() => (focusedQuote ? rectsForQuote(items, focusedQuote) : []), [focusedQuote, items]);

    // The edits as they will be saved, the commented passages and the box being drawn
    useEffect(() => {
        const canvas = overlayRef.current;

        if (!canvas || !size.width) {
            return;
        }

        const dpr = window.devicePixelRatio || 1;
        canvas.width = Math.round(size.width * dpr);
        canvas.height = Math.round(size.height * dpr);
        canvas.style.width = `${size.width}px`;
        canvas.style.height = `${size.height}px`;
        const ctx = canvas.getContext('2d')!;
        ctx.scale(dpr, dpr);
        const fill = (boxes: Box[], color: string) => {
            ctx.fillStyle = color;
            boxes.forEach((b) => ctx.fillRect(b.x * size.width, b.y * size.height, b.w * size.width, b.h * size.height));
        };

        fill(quoteBoxes, 'rgba(250, 204, 21, 0.35)');
        fill(focusBoxes, 'rgba(234, 88, 12, 0.45)');
        drawOps(ctx, pageOps, size.width, size.height);

        const outline = (b: Box, color: string) => {
            ctx.strokeStyle = color;
            ctx.setLineDash([5, 3]);
            ctx.lineWidth = 1.5;
            ctx.strokeRect(b.x * size.width, b.y * size.height, b.w * size.width, b.h * size.height);
            ctx.setLineDash([]);
        };
        pageOps.forEach((op) => outline(op, op.id === selectedId ? '#2563eb' : 'rgba(37, 99, 235, 0.35)'));

        if (drag) {
            outline(drag.box, '#2563eb');
        }
    }, [size, pageOps, quoteBoxes, focusBoxes, drag, selectedId]);

    // A comment was chosen: its page, with the passage picked out
    useEffect(() => {
        if (!focus || loading || error) {
            return;
        }

        (async () => {
            setFocusedQuote(focus.comment.quoted_text);

            if (kind !== 'pdf' || !pdfRef.current) {
                return;
            }

            if (focus.comment.page_number && focus.comment.page_number <= pdfRef.current.numPages) {
                setPage(focus.comment.page_number);

                return;
            }

            const needle = compact(focus.comment.quoted_text);

            for (let p = 1; p <= pdfRef.current.numPages; p++) {
                const content = await (await pdfRef.current.getPage(p)).getTextContent();

                if (compact(content.items.map((i: any) => i.str ?? '').join('')).includes(needle)) {
                    setPage(p);

                    return;
                }
            }
        })();
    }, [focus, loading, error, kind]);

    const point = (e: React.MouseEvent) => {
        const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();

        return { x: Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width)), y: Math.min(1, Math.max(0, (e.clientY - rect.top) / rect.height)) };
    };

    const textUnder = (box: Box) => items
        .filter((i) => i.str.trim() && i.x + i.w / 2 >= box.x && i.x + i.w / 2 <= box.x + box.w && i.y + i.h / 2 >= box.y && i.y + i.h / 2 <= box.y + box.h)
        .sort((a, b) => (Math.abs(a.y - b.y) > 0.005 ? a.y - b.y : a.x - b.x))
        .map((i) => i.str.trim())
        .join(' ');

    const onMouseDown = (e: React.MouseEvent) => {
        if (popover) {
            return;
        }

        const p = point(e);

        if (tool === 'select') {
            const hit = [...pageOps].reverse().find((op) => p.x >= op.x && p.x <= op.x + op.w && p.y >= op.y && p.y <= op.y + op.h);
            setSelectedId(hit?.id ?? null);

            if (hit && hit.type !== 'whiteout') {
                setPopover({ mode: 'edit', box: hit, text: hit.text ?? '', opId: hit.id });
            }

            return;
        }

        if (tool === 'text') {
            setPopover({ mode: 'text', box: { x: p.x, y: p.y, w: 0, h: 0 }, text: '' });

            return;
        }

        setDrag({ start: p, box: { x: p.x, y: p.y, w: 0, h: 0 } });
    };

    const onMouseMove = (e: React.MouseEvent) => {
        if (!drag) {
            return;
        }

        const p = point(e);
        setDrag({ start: drag.start, box: { x: Math.min(p.x, drag.start.x), y: Math.min(p.y, drag.start.y), w: Math.abs(p.x - drag.start.x), h: Math.abs(p.y - drag.start.y) } });
    };

    const onMouseUp = () => {
        if (!drag) {
            return;
        }

        const box = drag.box;
        setDrag(null);

        if (box.w < 0.005 || box.h < 0.004) {
            return;
        }

        if (tool === 'whiteout') {
            changeOps([...ops, { id: newId(), type: 'whiteout', page, ...box }]);
        } else if (tool === 'replace') {
            setPopover({ mode: 'replace', box, text: textUnder(box) });
        }
    };

    const sizeFraction = () => sizePt / (kind === 'pdf' ? pageHeightPtRef.current : 842);

    const applyPopover = () => {
        if (!popover) {
            return;
        }

        const text = popover.text.replace(/\s+$/, '');

        if (popover.mode === 'replace') {
            if (text) {
                // The new words start the size of the old line and shrink to fit the box
                changeOps([...ops, { id: newId(), type: 'replace', page, ...popover.box, text, font, size: Math.min(popover.box.h * 0.75, sizeFraction() * 2) }]);
            }
        } else if (popover.mode === 'text') {
            if (text) {
                const op: EditOp = { id: newId(), type: 'text', page, x: popover.box.x, y: popover.box.y, w: 0, h: 0, text, font, size: sizeFraction() };
                changeOps([...ops, { ...op, ...measureAddedText(op, size.width, size.height) }]);
            }
        } else if (popover.opId) {
            changeOps(ops.map((op) => {
                if (op.id !== popover.opId) {
                    return op;
                }

                const next = { ...op, text, font };

                return op.type === 'text' ? { ...next, ...measureAddedText(next, size.width, size.height) } : next;
            }));
        }

        setPopover(null);
    };

    const removeSelected = () => {
        if (selectedId) {
            changeOps(ops.filter((op) => op.id !== selectedId));
            setSelectedId(null);
            setPopover(null);
        }
    };

    const toolButton = (value: EditTool | 'select', label: string, Icon: typeof Type) => (
        <button
            type="button"
            onClick={() => {
                setTool(value);
                setPopover(null);
                setSelectedId(null);
            }}
            aria-pressed={tool === value}
            className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-[13px] font-medium ${tool === value ? 'bg-[var(--tng-blue-600)] text-white' : 'text-slate-700 hover:bg-slate-100'}`}
        >
            <Icon className="h-4 w-4" />
            {label}
        </button>
    );

    if (error) {
        return <p className="m-6 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-[14px] text-red-700">{error}</p>;
    }

    return (
        <div className="flex h-full min-h-0 flex-col">
            <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 bg-white px-4 py-2">
                <div className="flex items-center gap-1 rounded-lg border border-slate-200 p-0.5" role="toolbar" aria-label="Editing tools">
                    {toolButton('replace', 'Replace text', Type)}
                    {toolButton('text', 'Add text', MessageSquareQuote)}
                    {toolButton('whiteout', 'White-out', Eraser)}
                    {toolButton('select', 'Select', MousePointer2)}
                </div>
                <select value={font} onChange={(e) => setFont(e.target.value as 'sans' | 'serif')} aria-label="Font" className="rounded-md border border-slate-200 px-2 py-1.5 text-[13px]">
                    <option value="sans">Sans (Arial)</option>
                    <option value="serif">Serif (Times)</option>
                </select>
                <select value={sizePt} onChange={(e) => setSizePt(Number(e.target.value))} aria-label="Text size" title="Text size for Add text" className="rounded-md border border-slate-200 px-2 py-1.5 text-[13px]">
                    {SIZES_PT.map((s) => <option key={s} value={s}>{s} pt</option>)}
                </select>
                <button type="button" onClick={() => changeOps(ops.slice(0, -1))} disabled={ops.length === 0} className="inline-flex items-center gap-1 rounded-md px-2 py-1.5 text-[13px] text-slate-700 hover:bg-slate-100 disabled:opacity-40" title="Undo the last edit">
                    <RotateCcw className="h-4 w-4" /> Undo
                </button>
                {selectedId && (
                    <button type="button" onClick={removeSelected} className="inline-flex items-center gap-1 rounded-md px-2 py-1.5 text-[13px] text-red-600 hover:bg-red-50">
                        <Trash2 className="h-4 w-4" /> Remove edit
                    </button>
                )}
                <div className="ml-auto flex items-center gap-1">
                    {kind === 'pdf' && (
                        <>
                            <button type="button" onClick={() => setPage((p) => Math.max(1, p - 1))} disabled={page <= 1} className="rounded-md p-1.5 hover:bg-slate-100 disabled:opacity-40" title="Previous Page"><ChevronLeft className="h-4 w-4" /></button>
                            <span className="min-w-[64px] text-center text-[13px] tabular-nums text-slate-700">{page} / {numPages}</span>
                            <button type="button" onClick={() => setPage((p) => Math.min(numPages, p + 1))} disabled={page >= numPages} className="rounded-md p-1.5 hover:bg-slate-100 disabled:opacity-40" title="Next Page"><ChevronRight className="h-4 w-4" /></button>
                        </>
                    )}
                    <button type="button" onClick={() => setZoom((z) => Math.max(0.5, z - 0.15))} className="rounded-md p-1.5 hover:bg-slate-100" title="Zoom Out"><ZoomOut className="h-4 w-4" /></button>
                    <button type="button" onClick={() => setZoom((z) => Math.min(2.5, z + 0.15))} className="rounded-md p-1.5 hover:bg-slate-100" title="Zoom In"><ZoomIn className="h-4 w-4" /></button>
                </div>
            </div>

            <div ref={stageRef} className="min-h-0 flex-1 overflow-auto bg-slate-100 p-6">
                {loading ? (
                    <p className="flex items-center justify-center gap-2 py-20 text-[14px] text-slate-500"><Loader2 className="h-4 w-4 animate-spin" /> Opening the file…</p>
                ) : (
                    <div className="relative mx-auto w-fit bg-white shadow-xl" style={{ width: size.width || undefined }}>
                        <canvas ref={canvasRef} className="block" />
                        <div
                            className={`absolute inset-0 ${tool === 'select' ? 'cursor-pointer' : tool === 'text' ? 'cursor-text' : 'cursor-crosshair'}`}
                            onMouseDown={onMouseDown}
                            onMouseMove={onMouseMove}
                            onMouseUp={onMouseUp}
                            onMouseLeave={onMouseUp}
                            data-edit-surface
                        >
                            <canvas ref={overlayRef} className="pointer-events-none block" />
                        </div>

                        {popover && (
                            <div
                                className="absolute z-20 w-[320px] rounded-lg border border-slate-200 bg-white p-3 shadow-2xl"
                                style={{
                                    left: Math.min(Math.max(0, popover.box.x * size.width), Math.max(0, size.width - 320)),
                                    top: Math.min((popover.box.y + popover.box.h) * size.height + 8, Math.max(0, size.height - 170)),
                                }}
                                onMouseDown={(e) => e.stopPropagation()}
                            >
                                <label className="mb-1 block text-[12px] font-semibold text-slate-600">
                                    {popover.mode === 'replace' ? 'Replace with' : popover.mode === 'text' ? 'Text to add' : 'Edit text'}
                                </label>
                                <textarea
                                    autoFocus
                                    value={popover.text}
                                    onChange={(e) => setPopover({ ...popover, text: e.target.value })}
                                    onKeyDown={(e) => {
                                        if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                                            applyPopover();
                                        } else if (e.key === 'Escape') {
                                            setPopover(null);
                                        }
                                    }}
                                    rows={3}
                                    aria-label="Text"
                                    className="block w-full resize-y rounded-md border border-slate-300 px-2.5 py-1.5 text-[14px] outline-none focus:border-blue-500"
                                />
                                <div className="mt-2 flex items-center justify-end gap-2">
                                    {popover.mode === 'edit' && (
                                        <button type="button" onClick={removeSelected} className="mr-auto text-[13px] font-medium text-red-600 hover:underline">Remove</button>
                                    )}
                                    <button type="button" onClick={() => setPopover(null)} className="rounded-md px-2.5 py-1 text-[13px] text-slate-600 hover:bg-slate-100">Cancel</button>
                                    <button type="button" onClick={applyPopover} className="rounded-md bg-[var(--tng-blue-600)] px-3 py-1 text-[13px] font-medium text-white hover:bg-[var(--tng-blue-700)]">
                                        {popover.mode === 'edit' ? 'Update' : 'Apply'}
                                    </button>
                                </div>
                            </div>
                        )}
                    </div>
                )}
            </div>
        </div>
    );
}

// ── Word: type in the document ────────────────────────────────────────────────────────────────────────────────

function DocxSurface({ url, initialEdits, comments, focus, apiRef, onDirty }: {
    url: string;
    initialEdits: { index: number; text: string }[];
    comments: AnchoredComment[];
    focus: Focus;
    apiRef: MutableRefObject<SurfaceApi | null>;
    onDirty: () => void;
}) {
    const containerRef = useRef<HTMLDivElement>(null);
    const originalRef = useRef<ArrayBuffer | null>(null);
    const infoRef = useRef<DocxParagraphInfo[]>([]);
    // Each paragraph's text as rendered from the original file (before any draft edits)
    const initialRef = useRef<Map<number, string>>(new Map());
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const onDirtyRef = useRef(onDirty);
    const initialEditsRef = useRef(initialEdits);

    useEffect(() => {
        onDirtyRef.current = onDirty;
    }, [onDirty]);

    // What "Save draft" builds: the original file with the changed paragraphs written in
    useEffect(() => {
        apiRef.current = { build: async (readText) => {
            const container = containerRef.current;

            if (!container || !originalRef.current) {
                return null;
            }

            const edits: Record<number, string> = {};
            infoRef.current.forEach((info) => {
                const p = renderedParagraph(container, info.index);

                if (p && info.editable) {
                    const now = renderedText(p);

                    if (now !== initialRef.current.get(info.index)) {
                        edits[info.index] = now;
                    }
                }
            });

            if (Object.keys(edits).length === 0) {
                return null;
            }

            const { bytes, changes } = await applyDocxEdits(originalRef.current, edits);
            const file = new Blob([bytes as BlobPart], { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' });
            const text = readText ? (await digitizeDocument(new File([file], 'edited.docx'), { makeSearchable: false })).text : null;

            return {
                file,
                ext: 'docx',
                operations: Object.entries(edits).map(([index, value]) => ({ index: Number(index), text: value })),
                changes,
                text,
            };
        } };
    }, [apiRef]);

    useEffect(() => {
        let cancelled = false;

        (async () => {
            try {
                const bytes = await fetchBytes(url);
                originalRef.current = bytes;
                const { blob, paragraphs } = await markedDocx(bytes);
                const { renderAsync } = await import('docx-preview');
                const container = containerRef.current;

                if (cancelled || !container) {
                    return;
                }

                container.innerHTML = '';
                await renderAsync(blob, container, undefined, { inWrapper: true, breakPages: false, ignoreLastRenderedPageBreak: true });
                infoRef.current = paragraphs;
                initialRef.current = new Map();

                paragraphs.forEach((info) => {
                    const p = renderedParagraph(container, info.index);

                    if (!p) {
                        return;
                    }

                    initialRef.current.set(info.index, renderedText(p));

                    if (!info.editable) {
                        p.classList.add('tng-locked');
                        p.title = 'Contains a picture, link or field: upload a corrected file to change this part';

                        return;
                    }

                    p.contentEditable = 'true';
                    p.spellcheck = true;
                    p.classList.add('tng-editable');
                    p.dataset.paragraph = String(info.index);
                    p.addEventListener('input', () => onDirtyRef.current());
                    p.addEventListener('keydown', (e) => {
                        // Enter keeps the paragraph (a line break inside it), so every paragraph stays where it is
                        if (e.key === 'Enter') {
                            e.preventDefault();
                            document.execCommand('insertLineBreak');
                        }
                    });
                    p.addEventListener('paste', (e) => {
                        e.preventDefault();
                        document.execCommand('insertText', false, e.clipboardData?.getData('text/plain') ?? '');
                    });
                });

                // The saved draft's edits on top of the original
                initialEditsRef.current.forEach(({ index, text }) => {
                    const p = renderedParagraph(container, index);

                    if (p && p.isContentEditable) {
                        p.innerText = text.replace(/\t/g, '\u2003');
                        p.classList.add('tng-edited');
                    }
                });

                setLoading(false);
            } catch (err) {
                if (!cancelled) {
                    setError(err instanceof Error ? err.message : 'The Word file could not be opened.');
                    setLoading(false);
                }
            }
        })();

        return () => {
            cancelled = true;
        };
    }, [url]);

    // The commented passages, picked out in the text
    useEffect(() => {
        const container = containerRef.current;

        if (loading || !container) {
            return;
        }

        container.querySelectorAll('p.tng-commented').forEach((p) => p.classList.remove('tng-commented', 'tng-focused'));
        const paragraphs = Array.from(container.querySelectorAll<HTMLElement>('p'));
        comments.filter((c) => !c.fixed_at).forEach((c) => {
            const needle = compact(c.quoted_text);
            paragraphs.filter((p) => needle.length >= 3 && compact(p.innerText).includes(needle)).forEach((p) => p.classList.add('tng-commented'));
        });
    }, [comments, loading]);

    useEffect(() => {
        const container = containerRef.current;

        if (!focus || loading || !container) {
            return;
        }

        container.querySelectorAll('p.tng-focused').forEach((p) => p.classList.remove('tng-focused'));
        const needle = compact(focus.comment.quoted_text);
        const target = Array.from(container.querySelectorAll<HTMLElement>('p')).find((p) => compact(p.innerText).includes(needle));

        if (target) {
            target.classList.add('tng-focused');
            target.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
    }, [focus, loading]);

    if (error) {
        return <p className="m-6 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-[14px] text-red-700">{error}</p>;
    }

    return (
        <div className="flex h-full min-h-0 flex-col">
            <div className="border-b border-slate-200 bg-white px-4 py-2.5 text-[13px] text-slate-600">
                Click into the text and type. Grey parts (pictures, links, fields) can't be changed here.
            </div>
            <div className="min-h-0 flex-1 overflow-auto bg-slate-100 py-6">
                {loading && <p className="flex items-center justify-center gap-2 py-20 text-[14px] text-slate-500"><Loader2 className="h-4 w-4 animate-spin" /> Opening the Word file…</p>}
                <div ref={containerRef} className="tng-docx-editor" />
            </div>
        </div>
    );
}

// ── The editor ────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Edit a returned document in the system: the uploader edits only the files they uploaded (Word: type in it; PDF and
 * photos: replace text, add text, white-out). "Save draft" keeps a private draft (re-editable or discarded);
 * Resubmit (on the document page) turns the drafts into the new versions. The reviewers' anchored comments are listed
 * beside the file: clicking one opens its place in the file, and the uploader marks it Fixed.
 */
export function DocumentEditor({
    isOpen,
    onClose,
    doc,
    files,
    drafts,
    attachments,
    comments,
    currentUserId,
    isUploader,
    onChanged,
}: {
    isOpen: boolean;
    onClose: () => void;
    doc: any;
    files: EditableFile[];
    drafts: FileDraft[];
    attachments: any[];
    comments: AnchoredComment[];
    currentUserId: number;
    isUploader: boolean;
    onChanged: () => void;
}) {
    const [target, setTarget] = useState<string>(files[0]?.target ?? 'main');
    const [dirty, setDirty] = useState(false);
    const [busy, setBusy] = useState<string | null>(null);
    const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
    const [resetNonce, setResetNonce] = useState(0);
    const [focus, setFocus] = useState<Focus>(null);
    const [leaving, setLeaving] = useState<(() => void) | null>(null);
    const [discarding, setDiscarding] = useState(false);
    const apiRef = useRef<SurfaceApi | null>(null);

    const file = files.find((f) => f.target === target) ?? files[0];
    const draft = drafts.find((d) => d.target === file?.target) ?? null;
    const attachment = file?.attachment_id ? attachments.find((a) => Number(a.attachment_id) === file.attachment_id) : null;
    const url = !file ? null : file.target === 'main'
        ? documentFileUrl(doc.document_id, 'main', doc.attachment_path)
        : attachment ? documentFileUrl(doc.document_id, 'attachment', attachment.file_path, attachment.attachment_id) : null;
    const type = (file?.type ?? '').toLowerCase();

    // The reviewers' anchored comments (not the uploader's own), open ones first
    const toFix = useMemo(() => comments
        .filter((c) => c.quoted_text && Number(c.user_id) !== Number(currentUserId))
        .sort((a, b) => Number(Boolean(a.fixed_at)) - Number(Boolean(b.fixed_at))), [comments, currentUserId]);
    const fileComments = toFix.filter((c) => commentTarget(attachments, c) === file?.target);
    const fileLabel = (c: AnchoredComment) => {
        const name = c.attachment_id ? attachments.find((a) => Number(a.attachment_id) === Number(c.attachment_id))?.file_name ?? 'Supporting file' : 'Main document';

        return `${name}${c.page_number ? ` · page ${c.page_number}` : ''}`;
    };

    // A file that can no longer be edited falls back to the first one (see `file` above)
    const guard = (action: () => void) => (dirty ? setLeaving(() => action) : action());
    const close = () => guard(() => {
        setDirty(false);
        onClose();
    });

    const switchTo = (next: string) => guard(() => {
        setTarget(next);
        setDirty(false);
        setNotice(null);
        setFocus(null);
    });

    const openComment = (c: AnchoredComment) => {
        const where = commentTarget(attachments, c);

        if (!files.some((f) => f.target === where)) {
            setNotice({ ok: false, text: 'That comment is about a file you did not upload, so you cannot edit it here.' });

            return;
        }

        const show = () => {
            setTarget(where);
            setFocus({ comment: c, nonce: Date.now() });
        };

        if (where === file?.target) {
            show();
        } else {
            guard(() => {
                setDirty(false);
                show();
            });
        }
    };

    const save = async () => {
        if (!file || !apiRef.current) {
            return;
        }

        setNotice(null);
        setBusy('Applying your edits…');

        try {
            const built = await apiRef.current.build(file.target === 'main', (message) => setBusy(message));

            if (!built) {
                setNotice({ ok: false, text: draft ? 'Nothing is changed compared with the original. Use Discard draft to drop the draft.' : 'Make an edit first.' });

                return;
            }

            setBusy('Saving the draft…');
            const form = new FormData();
            form.append('target', file.target);
            form.append('file', new File([built.file], `edited.${built.ext}`, { type: built.file.type }));
            form.append('operations', JSON.stringify(built.operations));
            form.append('changes', JSON.stringify(built.changes));

            if (built.text) {
                form.append('ocr_text', built.text);
            }

            const res = await fetch(`/documents/${doc.document_id}/drafts`, {
                method: 'POST',
                headers: { ...csrfHeaders(), Accept: 'application/json' },
                credentials: 'same-origin',
                body: form,
            });
            const body = await res.json().catch(() => ({}));

            if (!res.ok) {
                throw new Error((body?.errors && (Object.values(body.errors).flat()[0] as string)) || body?.message || 'The draft could not be saved.');
            }

            setDirty(false);
            setNotice({ ok: true, text: 'Draft saved. Only you can see it until you resubmit.' });
            onChanged();
        } catch (err) {
            setNotice({ ok: false, text: err instanceof Error ? err.message : 'The draft could not be saved.' });
        } finally {
            setBusy(null);
        }
    };

    const discard = async () => {
        if (!file) {
            return;
        }

        setDiscarding(false);
        setBusy('Discarding the draft…');

        try {
            const res = await fetch(`/documents/${doc.document_id}/drafts/${file.target}`, {
                method: 'DELETE',
                headers: { ...csrfHeaders(), Accept: 'application/json' },
                credentials: 'same-origin',
            });

            if (!res.ok) {
                throw new Error('The draft could not be discarded.');
            }

            setDirty(false);
            setNotice({ ok: true, text: 'Draft discarded. The file is as it was.' });
            setResetNonce((n) => n + 1);
            onChanged();
        } catch (err) {
            setNotice({ ok: false, text: err instanceof Error ? err.message : 'The draft could not be discarded.' });
        } finally {
            setBusy(null);
        }
    };

    const setFixed = async (c: AnchoredComment, fixed: boolean) => {
        const res = await fetch(`/documents/${doc.document_id}/comments/${c.id}/fixed`, {
            method: fixed ? 'POST' : 'DELETE',
            headers: { ...csrfHeaders(), Accept: 'application/json' },
            credentials: 'same-origin',
        });

        if (res.ok) {
            onChanged();
        } else {
            setNotice({ ok: false, text: (await res.json().catch(() => ({})))?.message || 'The comment could not be updated.' });
        }
    };

    if (!isOpen) {
        return null;
    }

    const draftOps = draft && Array.isArray(draft.operations) ? draft.operations : [];
    const surfaceKey = `${file?.target}|${resetNonce}`;

    // On the page body: the whole screen, whatever the page layout around the actions panel does
    return createPortal(
        <div className="fixed inset-0 z-50 flex flex-col bg-white" role="dialog" aria-modal="true" aria-label="Edit document">
            <header className="flex flex-wrap items-center gap-3 border-b border-slate-200 px-4 py-2.5">
                <div className="min-w-0">
                    <h2 className="text-[16px] font-semibold text-slate-900">Edit Document</h2>
                    <p className="text-[12px] text-slate-500">{doc.reference_number} · drafts stay private until you resubmit</p>
                </div>
                <nav className="flex min-w-0 flex-1 flex-wrap items-center gap-1" aria-label="Files you can edit">
                    {files.map((f) => {
                        const hasDraft = drafts.some((d) => d.target === f.target);

                        return (
                            <button
                                key={f.target}
                                type="button"
                                onClick={() => f.target !== file?.target && switchTo(f.target)}
                                className={`inline-flex max-w-[240px] items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-[13px] ${f.target === file?.target ? 'border-[var(--tng-blue-600)] bg-blue-50 font-semibold text-[var(--tng-blue-700)]' : 'border-slate-200 text-slate-700 hover:bg-slate-50'}`}
                                title={f.name}
                            >
                                <FileText className="h-3.5 w-3.5 shrink-0" />
                                <span className="truncate">{f.target === 'main' ? `Main: ${f.name}` : f.name}</span>
                                {hasDraft && <span className="rounded bg-amber-100 px-1 text-[11px] font-semibold text-amber-800">Draft</span>}
                            </button>
                        );
                    })}
                </nav>
                <div className="flex items-center gap-2">
                    {busy && <span className="flex items-center gap-1.5 text-[13px] text-slate-600"><Loader2 className="h-4 w-4 animate-spin" /> {busy}</span>}
                    {!busy && dirty && <span className="text-[13px] font-medium text-amber-700">Unsaved edits</span>}
                    {draft && (
                        <button type="button" onClick={() => setDiscarding(true)} disabled={Boolean(busy)} className="rounded-lg border border-slate-200 px-3 py-1.5 text-[13px] font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50">
                            Discard draft
                        </button>
                    )}
                    <button type="button" onClick={save} disabled={Boolean(busy)} className="rounded-lg bg-[var(--tng-blue-600)] px-3.5 py-1.5 text-[13px] font-semibold text-white hover:bg-[var(--tng-blue-700)] disabled:opacity-50">
                        Save draft
                    </button>
                    <button type="button" onClick={close} disabled={Boolean(busy)} className="rounded-md p-1.5 text-slate-500 hover:bg-slate-100 disabled:opacity-50" aria-label="Close the editor">
                        <X className="h-5 w-5" />
                    </button>
                </div>
            </header>

            {notice && (
                <p role="status" className={`border-b px-4 py-2 text-[13px] font-medium ${notice.ok ? 'border-emerald-200 bg-emerald-50 text-emerald-800' : 'border-red-200 bg-red-50 text-red-700'}`}>
                    {notice.text}
                </p>
            )}

            <div className="flex min-h-0 flex-1">
                <aside className="hidden w-80 shrink-0 flex-col border-r border-slate-200 bg-slate-50 md:flex" aria-label="Comments to fix">
                    <div className="border-b border-slate-200 px-4 py-2.5">
                        <h3 className="text-[14px] font-semibold text-slate-900">Comments to fix</h3>
                        <p className="text-[12px] text-slate-500">{toFix.filter((c) => !c.fixed_at).length} open · {toFix.filter((c) => c.fixed_at).length} fixed</p>
                    </div>
                    <ul className="min-h-0 flex-1 space-y-2 overflow-y-auto p-3">
                        {toFix.length === 0 && <li className="px-1 py-6 text-center text-[13px] text-slate-500">No anchored comments on this document.</li>}
                        {toFix.map((c) => {
                            const fixed = Boolean(c.fixed_at);
                            const mine = Number(c.user_id) === Number(currentUserId) || Number(c.fixed_by) === Number(currentUserId);

                            return (
                                <li key={c.id} className={`rounded-lg border bg-white p-3 ${focus?.comment.id === c.id ? 'border-orange-300 ring-1 ring-orange-300' : 'border-slate-200'} ${fixed ? 'opacity-70' : ''}`}>
                                    <button type="button" onClick={() => openComment(c)} className="block w-full text-left" title="Show it in the file">
                                        <span className="block truncate text-[12px] font-semibold text-slate-800">{c.user_name || 'Reviewer'}</span>
                                        <span className="block truncate text-[12px] text-slate-500" title={fileLabel(c)}>{fileLabel(c)}</span>
                                        <span className="mt-1.5 block border-l-4 border-violet-400 bg-violet-50/70 px-2 py-1 text-[13px] italic text-violet-900">"{c.quoted_text}"</span>
                                        <span className="mt-1.5 block whitespace-pre-wrap text-[13px] text-slate-800">{c.comment}</span>
                                    </button>
                                    <div className="mt-2 flex items-center justify-between gap-2">
                                        {fixed ? (
                                            <span className="inline-flex items-center gap-1 text-[12px] font-semibold text-emerald-700">
                                                <Check className="h-3.5 w-3.5" /> Fixed{c.fixed_by_name ? ` by ${c.fixed_by_name}` : ''}
                                            </span>
                                        ) : <span className="text-[12px] font-medium text-amber-700">Open</span>}
                                        {!fixed && isUploader && (
                                            <button type="button" onClick={() => setFixed(c, true)} className="rounded-md border border-emerald-300 px-2 py-0.5 text-[12px] font-semibold text-emerald-700 hover:bg-emerald-50">
                                                Mark fixed
                                            </button>
                                        )}
                                        {fixed && mine && (
                                            <button type="button" onClick={() => setFixed(c, false)} className="text-[12px] font-medium text-slate-600 hover:underline">
                                                Undo
                                            </button>
                                        )}
                                    </div>
                                </li>
                            );
                        })}
                    </ul>
                </aside>

                <main className="min-w-0 flex-1">
                    {!file || !url ? (
                        <p className="m-6 text-[14px] text-slate-600">There is no file you can edit on this document.</p>
                    ) : type === 'docx' ? (
                        <DocxSurface
                            key={surfaceKey}
                            url={url}
                            initialEdits={draftOps}
                            comments={fileComments}
                            focus={focus}
                            apiRef={apiRef}
                            onDirty={() => setDirty(true)}
                        />
                    ) : (
                        <PdfSurface
                            key={surfaceKey}
                            url={url}
                            kind={type === 'pdf' ? 'pdf' : 'image'}
                            initialOps={draftOps}
                            comments={fileComments}
                            focus={focus}
                            apiRef={apiRef}
                            onDirty={() => setDirty(true)}
                        />
                    )}
                </main>
            </div>

            <ConfirmActionModal
                isOpen={leaving !== null}
                onClose={() => setLeaving(null)}
                onConfirm={() => {
                    const action = leaving;
                    setLeaving(null);
                    action?.();
                }}
                title="Unsaved Edits"
                message="Your edits to this file are not saved. Leave without saving them?"
                confirmText="Leave"
                isDestructive
            />
            <ConfirmActionModal
                isOpen={discarding}
                onClose={() => setDiscarding(false)}
                onConfirm={discard}
                title="Discard Draft"
                message="Discard your saved edits to this file? The file stays as it was."
                confirmText="Discard"
                isDestructive
            />

            <style>{`
                .tng-docx-editor .docx-wrapper { background: transparent; padding: 0; }
                .tng-docx-editor p.tng-editable { outline: none; border-radius: 2px; cursor: text; }
                .tng-docx-editor p.tng-editable:hover { background: rgba(37, 99, 235, 0.05); }
                .tng-docx-editor p.tng-editable:focus { background: rgba(37, 99, 235, 0.08); box-shadow: 0 0 0 1px rgba(37, 99, 235, 0.35); }
                .tng-docx-editor p.tng-locked { opacity: 0.55; cursor: not-allowed; }
                .tng-docx-editor p.tng-edited { background: rgba(34, 197, 94, 0.08); }
                .tng-docx-editor p.tng-commented { background: rgba(250, 204, 21, 0.28); }
                .tng-docx-editor p.tng-focused { background: rgba(234, 88, 12, 0.22); box-shadow: 0 0 0 2px rgba(234, 88, 12, 0.5); }
            `}</style>
        </div>,
        document.body,
    );
}

/** After the draft is saved or discarded, the page's data is refreshed */
export const reloadEditInfo = () => router.reload({ only: ['dbDocument', 'dbComments', 'dbAuditTrail', 'dbAttachments'] });
