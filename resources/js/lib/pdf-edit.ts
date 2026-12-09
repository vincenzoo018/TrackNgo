/**
 * Editing a PDF or a photo in the browser (DocumentEditor): edit a line in place, replace text, add text, white-out.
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
    /** "Edit text": a line of the page typed over in place, drawn with that line's own look (pdf-lines.ts) */
    line?: LineStyle;
};

export type LineStyle = {
    /** Where the text starts and the line it sits on (fractions of the page) */
    left: number;
    baseline: number;
    /** CSS font-family list */
    family: string;
    bold?: boolean;
    italic?: boolean;
    /** Ink and paper colours under the old words */
    color?: string;
    bg?: string;
    /** Room for longer text (fraction of the page width) */
    maxW?: number;
    /** The line's words before the edit */
    original?: string;
    /** Where the line is on the page, to find it again (a scanned line is written on its ink's baseline instead) */
    anchor?: { left: number; baseline: number };
    /**
     * A tilted scan: how far the line falls per pixel to the right. $baseline and the op's box are where the line
     * starts ($left); covering, the new words and the moved end of the line all follow the slope.
     */
    slope?: number;
    /**
     * Only part of the line changes (pdf-lines.ts cutFor): the new words ($middle, in this style) go at $from, and the
     * end of the line as it is on the page ($oldTo to $to) moves to just after them. Without it the whole line is
     * written in this style.
     */
    cut?: { from: number; oldTo: number; to: number; middle: string; coverFrom?: number; copyFrom?: number };
};

/** The canvas font of an edited line at a size in pixels */
export const lineFont = (line: { family: string; bold?: boolean; italic?: boolean }, px: number) =>
    `${line.italic ? 'italic ' : ''}${line.bold ? 'bold ' : ''}${px}px ${line.family}`;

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

/**
 * Draw a page's edits on a canvas the size of that page (preview and the saved file alike). $source is the page as it
 * is (the same canvas, or the page under a preview layer): an edited line moves the unchanged end of it from there.
 */
export function drawOps(ctx: CanvasRenderingContext2D, ops: EditOp[], width: number, height: number, source: HTMLCanvasElement | null = null): void {
    ops.forEach((op) => {
        const x = op.x * width;
        const y = op.y * height;
        const w = op.w * width;
        const h = op.h * height;

        if (op.line) {
            drawLine(ctx, op, op.line, width, height, source);

            return;
        }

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

/**
 * An edited line: the old words are covered in the paper's colour and the new ones written on the same baseline,
 * in the same font, size and ink. Longer text first takes the free room to its right, then is narrowed slightly,
 * and only then made smaller, so it never runs into the next text.
 *
 * With a cut only the changed words are covered and written; the end of the line is copied from the page and set
 * right after them, so it keeps its exact look (another font, a link, the letters of a scan).
 */
function drawLine(ctx: CanvasRenderingContext2D, op: EditOp, line: LineStyle, width: number, height: number, source: HTMLCanvasElement | null): void {
    if (line.cut && source) {
        drawCut(ctx, op, line, line.cut, width, height, source);

        return;
    }

    const slope = line.slope ?? 0;
    const start = line.left * width;
    ctx.fillStyle = line.bg || '#ffffff';
    band(ctx, op.x * width, (op.x + op.w) * width, op.y * height + slope * (op.x * width - start), op.h * height, slope);
    ctx.fill();

    if (!op.text) {
        return;
    }

    let px = Math.max(4, (op.size ?? 0.014) * height);
    ctx.font = lineFont(line, px);
    const room = Math.max(op.w, line.maxW ?? op.w) * width;
    const measured = ctx.measureText(op.text).width;
    const squeeze = measured > room ? Math.max(0.85, room / measured) : 1;

    if (measured * squeeze > room) {
        px = Math.max(4, px * (room / (measured * squeeze)));
        ctx.font = lineFont(line, px);
    }

    ctx.save();
    ctx.fillStyle = line.color || '#111111';
    ctx.textBaseline = 'alphabetic';
    ctx.translate(start, line.baseline * height);
    ctx.rotate(Math.atan(slope));
    ctx.scale(squeeze, 1);
    ctx.fillText(op.text, 0, 0);
    ctx.restore();
}

/** The outline of a strip of a line from $x1 to $x2: $top at $x1, $h high, falling $slope per pixel to the right */
function band(ctx: CanvasRenderingContext2D, x1: number, x2: number, top: number, h: number, slope: number): void {
    const top2 = top + slope * (x2 - x1);
    ctx.beginPath();
    ctx.moveTo(x1, top);
    ctx.lineTo(x2, top2);
    ctx.lineTo(x2, top2 + h);
    ctx.lineTo(x1, top + h);
    ctx.closePath();
}

function drawCut(ctx: CanvasRenderingContext2D, op: EditOp, line: LineStyle, cut: NonNullable<LineStyle['cut']>, width: number, height: number, source: HTMLCanvasElement): void {
    const slope = line.slope ?? 0;
    const start = line.left * width;
    // The top of the line's box at $x (the box is given where the line starts; a tilted line falls from there)
    const topAt = (x: number) => op.y * height + slope * (x - start);
    const boxHeight = op.h * height;
    const from = cut.from * width;
    const to = cut.to * width;
    // Copied from inside the space before the kept words, and covered from inside the space before the change
    const copyFrom = Math.min(cut.copyFrom ?? cut.oldTo, cut.to) * width;
    const coverFrom = Math.min(cut.coverFrom ?? cut.from, cut.from) * width;
    const keptWidth = Math.max(0, to - copyFrom);
    const scale = source.width / width;

    // The unchanged end of the line, taken before anything is covered: the rectangle around its strip
    let kept: { canvas: HTMLCanvasElement; x: number; y: number; w: number; h: number } | null = null;

    if (keptWidth >= 0.5) {
        const y = Math.min(topAt(copyFrom), topAt(to));
        const h = boxHeight + Math.abs(slope) * keptWidth;
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(keptWidth * scale));
        canvas.height = Math.max(1, Math.round(h * scale));
        canvas.getContext('2d')!.drawImage(source, copyFrom * scale, y * scale, keptWidth * scale, h * scale, 0, 0, canvas.width, canvas.height);
        kept = { canvas, x: copyFrom, y, w: keptWidth, h };
    }

    ctx.fillStyle = line.bg || '#ffffff';
    band(ctx, coverFrom, to + 1, topAt(coverFrom), boxHeight, slope);
    ctx.fill();

    let px = Math.max(4, (op.size ?? 0.014) * height);
    ctx.font = lineFont(line, px);
    const measured = cut.middle ? ctx.measureText(cut.middle).width : 0;
    // The new words and the kept end must fit before the next text on the line
    const room = Math.max(cut.to * width, (line.left + (line.maxW ?? 0)) * width) - from - keptWidth;
    const squeeze = measured > room && measured > 0 ? Math.max(0.85, room / measured) : 1;

    if (measured * squeeze > room && measured > 0) {
        px = Math.max(4, px * (Math.max(room, 1) / (measured * squeeze)));
        ctx.font = lineFont(line, px);
    }

    // How far along the page the new words reach (a tilted line's words are a little shorter across the page)
    const written = ((cut.middle ? ctx.measureText(cut.middle).width : 0) * squeeze) / Math.hypot(1, slope);

    if (cut.middle) {
        ctx.save();
        ctx.fillStyle = line.color || '#111111';
        ctx.textBaseline = 'alphabetic';
        ctx.translate(from, line.baseline * height + slope * (from - start));
        ctx.rotate(Math.atan(slope));
        ctx.scale(squeeze, 1);
        ctx.fillText(cut.middle, 0, 0);
        ctx.restore();
    }

    if (kept) {
        // Moved along the line by as much as the new words are longer or shorter than the old ones; only the line's
        // own strip is pasted, never a piece of the lines above or below it
        const dx = from + written - cut.oldTo * width;
        const dy = slope * dx;
        ctx.save();
        band(ctx, copyFrom + dx, to + dx, topAt(copyFrom) + dy, boxHeight, slope);
        ctx.clip();
        ctx.drawImage(kept.canvas, kept.x + dx, kept.y + dy, kept.w, kept.h);
        ctx.restore();
    }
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
        // The kept ends of edited lines are copied from the page as it was, never from a line edited just before
        const original = document.createElement('canvas');
        original.width = canvas.width;
        original.height = canvas.height;
        original.getContext('2d')!.drawImage(canvas, 0, 0);
        drawOps(ctx, ops.filter((op) => op.page === number), canvas.width, canvas.height, original);
        original.width = 0;
        original.height = 0;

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
