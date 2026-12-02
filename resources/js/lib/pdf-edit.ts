/**
 * Editing a PDF or a photo in the browser (DocumentEditor): replace text, add text, white-out.
 *
 * The edits are kept as operations (positions as fractions of the page, from its top-left corner) and always applied
 * to the original file, so a draft can be opened and edited again without anything being drawn twice. The same
 * drawing code shows the preview on screen and produces the file, so what is saved is what was seen.
 *
 * An edited PDF page is redrawn as a picture with the edits on it, then read again by OCR so it stays searchable.
 * Covering text with a white box alone would leave the old words in the file (still found by search and copy);
 * redrawing the page removes them for good. Pages without edits are kept exactly as they were.
 */
import { PDFDocument } from 'pdf-lib';
import { digitizeDocument } from '@/lib/ocr';
import type { OcrProgress } from '@/lib/ocr';
import * as pdfjsLib from '@/lib/pdfjs';

export type EditTool = 'replace' | 'text' | 'whiteout';

export type EditOp = {
    id: string;
    type: EditTool;
    /** 1-based page (always 1 for a photo) */
    page: number;
    /** Fractions of the page width / height, from the top-left corner */
    x: number;
    y: number;
    w: number;
    h: number;
    text?: string;
    /** Text size as a fraction of the page height */
    size?: number;
    font?: 'sans' | 'serif';
};

/** Where a PDF or photo changed (highlighted in the system; never drawn into the file) */
export type RegionChanges = { kind: 'pdf' | 'image'; regions: { page: number; x: number; y: number; w: number; h: number }[] };

/** A redrawn page: about 180 dpi, never more than this many pixels on its longer side */
const RENDER_SCALE = 2.5;
const MAX_SIDE = 3200;
const LINE_HEIGHT = 1.2;
const PADDING = 0.15;

/** Same font data as the viewer, so a redrawn page looks exactly like the page shown */
const PDFJS_ASSETS = `https://cdn.jsdelivr.net/npm/pdfjs-dist@${pdfjsLib.version}`;
export const PDF_LOAD_OPTIONS = {
    cMapUrl: `${PDFJS_ASSETS}/cmaps/`,
    cMapPacked: true,
    standardFontDataUrl: `${PDFJS_ASSETS}/standard_fonts/`,
};

export const FONT_FAMILIES = {
    sans: 'Arial, Helvetica, sans-serif',
    serif: '"Times New Roman", Times, serif',
};

export function changesFromOps(kind: 'pdf' | 'image', ops: EditOp[]): RegionChanges {
    return {
        kind,
        regions: ops.map((op) => ({
            page: op.page,
            x: round(op.x),
            y: round(op.y),
            w: round(op.w),
            h: round(op.h),
        })),
    };
}

const round = (n: number) => Math.round(n * 10000) / 10000;

function wrap(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
    const lines: string[] = [];

    text.split('\n').forEach((paragraph) => {
        const words = paragraph.split(/(\s+)/);
        let line = '';

        words.forEach((word) => {
            const candidate = line + word;

            if (line && ctx.measureText(candidate.trimEnd()).width > maxWidth) {
                lines.push(line.trimEnd());
                line = word.trimStart();
            } else {
                line = candidate;
            }
        });

        lines.push(line.trimEnd());
    });

    return lines;
}

/** Lines and font size of an operation's text in a box of the given pixel size (shrunk to fit for "replace") */
export function layoutText(ctx: CanvasRenderingContext2D, op: EditOp, width: number, height: number, pageHeight: number) {
    const family = FONT_FAMILIES[op.font ?? 'sans'];
    let px = Math.max(4, (op.size ?? 0.014) * pageHeight);
    const pad = op.type === 'replace' ? Math.min(px * PADDING, 4) : 0;
    ctx.font = `${px}px ${family}`;
    let lines = op.type === 'replace' ? wrap(ctx, op.text ?? '', width - 2 * pad) : (op.text ?? '').split('\n');

    if (op.type === 'replace') {
        // The new words fit inside the box they replace
        while (px > 4 && (lines.length * px * LINE_HEIGHT > height - 2 * pad || lines.some((l) => ctx.measureText(l).width > width - 2 * pad))) {
            px -= 0.5;
            ctx.font = `${px}px ${family}`;
            lines = wrap(ctx, op.text ?? '', width - 2 * pad);
        }
    }

    return { px, lines, pad, family };
}

/** Draw a page's edits on a canvas the size of that page (preview and the saved file alike) */
export function drawOps(ctx: CanvasRenderingContext2D, ops: EditOp[], width: number, height: number): void {
    ops.forEach((op) => {
        const x = op.x * width;
        const y = op.y * height;
        const w = op.w * width;
        const h = op.h * height;

        if (op.type !== 'text') {
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(x, y, w, h);
        }

        if (!op.text) {
            return;
        }

        const { px, lines, pad } = layoutText(ctx, op, w, h, height);
        const block = lines.length * px * LINE_HEIGHT;
        // Replaced words sit in the middle of their box; added text starts where it was placed
        const top = op.type === 'replace' ? y + Math.max(pad, (h - block) / 2) : y;
        ctx.fillStyle = '#111111';
        ctx.textBaseline = 'top';
        lines.forEach((line, i) => ctx.fillText(line, x + pad, top + i * px * LINE_HEIGHT + px * 0.08));
    });
}

/** Size of added text (fractions of the page) so its box can be highlighted and moved */
export function measureAddedText(op: EditOp, pageWidth: number, pageHeight: number): { w: number; h: number } {
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d')!;
    const { px, lines } = layoutText(ctx, op, pageWidth, pageHeight, pageHeight);
    const widest = Math.max(1, ...lines.map((l) => ctx.measureText(l).width));

    return { w: Math.min(1 - op.x, widest / pageWidth), h: Math.min(1 - op.y, (lines.length * px * LINE_HEIGHT) / pageHeight) };
}

function canvasBytes(canvas: HTMLCanvasElement, type: string, quality: number): Promise<Uint8Array> {
    return new Promise((resolve, reject) => {
        canvas.toBlob(async (blob) => {
            if (!blob) {
                reject(new Error('The edited page could not be drawn.'));

                return;
            }

            resolve(new Uint8Array(await blob.arrayBuffer()));
        }, type, quality);
    });
}

/**
 * Apply the edits to the original PDF: each edited page is redrawn with its edits and read again by OCR (so it stays
 * searchable); the other pages are kept as they are. Returns the new file and, when asked, its text.
 */
export async function applyPdfEdits(
    original: ArrayBuffer,
    ops: EditOp[],
    options: { onProgress?: OcrProgress; readText?: boolean } = {},
): Promise<{ bytes: Uint8Array; text: string | null }> {
    const { onProgress, readText = false } = options;
    const loadingTask = pdfjsLib.getDocument({ data: new Uint8Array(original.slice(0)), ...PDF_LOAD_OPTIONS });
    const source = await loadingTask.promise;
    const out = await PDFDocument.load(original, { ignoreEncryption: true });
    const pages = [...new Set(ops.map((op) => op.page))].filter((p) => p >= 1 && p <= source.numPages).sort((a, b) => a - b);
    const redrawn = await PDFDocument.create();

    for (const [i, number] of pages.entries()) {
        onProgress?.(`Applying your edits to page ${number} (${i + 1} of ${pages.length})...`);
        const page = await source.getPage(number);
        const size = page.getViewport({ scale: 1 });
        const scale = Math.min(RENDER_SCALE, MAX_SIDE / Math.max(size.width, size.height));
        const viewport = page.getViewport({ scale });
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(viewport.width);
        canvas.height = Math.round(viewport.height);
        const ctx = canvas.getContext('2d')!;
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        await page.render({ canvas, viewport }).promise;
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        drawOps(ctx, ops.filter((op) => op.page === number), canvas.width, canvas.height);

        const image = await redrawn.embedJpg(await canvasBytes(canvas, 'image/jpeg', 0.92));
        const newPage = redrawn.addPage([size.width, size.height]);
        newPage.drawImage(image, { x: 0, y: 0, width: size.width, height: size.height });
    }

    loadingTask.destroy();

    if (pages.length > 0) {
        // Only the redrawn pages are read again by OCR (the others keep their own text)
        onProgress?.('Reading the edited pages so they stay searchable...');
        const redrawnBytes = await redrawn.save();
        const digitized = await digitizeDocument(new File([redrawnBytes as BlobPart], 'edited-pages.pdf', { type: 'application/pdf' }), { onProgress });
        const searchable = await PDFDocument.load(await digitized.file.arrayBuffer());
        const copied = await out.copyPages(searchable, pages.map((_, i) => i));

        pages.forEach((number, i) => {
            out.removePage(number - 1);
            out.insertPage(number - 1, copied[i]);
        });
    }

    const bytes = await out.save();
    let text: string | null = null;

    if (readText) {
        onProgress?.('Reading the text of the corrected document...');
        text = (await digitizeDocument(new File([bytes as BlobPart], 'edited.pdf', { type: 'application/pdf' }), {
            onProgress,
            makeSearchable: false,
            deadline: Date.now() + 60_000,
        })).text;
    }

    return { bytes, text };
}

/** Apply the edits to a photo (PNG / JPEG), kept in its own format */
export async function applyImageEdits(original: ArrayBuffer, type: 'image/png' | 'image/jpeg', ops: EditOp[]): Promise<Uint8Array> {
    const bitmap = await createImageBitmap(new Blob([original], { type }));
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const ctx = canvas.getContext('2d')!;
    ctx.drawImage(bitmap, 0, 0);
    bitmap.close();
    drawOps(ctx, ops, canvas.width, canvas.height);

    return canvasBytes(canvas, type, 0.95);
}
