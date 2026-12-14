/**
 * Reads the text of an uploaded document in the browser, and turns image-only files into searchable PDFs:
 *  - PDF with a text layer → PDF.js text extraction (left as it is)
 *  - scanned PDF pages (no text layer) → Tesseract OCR; the recognized words are added to those pages as an
 *    invisible text layer, so the PDF looks exactly the same but can be searched, selected and copied
 *  - pages with some real text and a large picture (a Word file with a photographed page pasted in, a letterhead
 *    around a scan) → the picture is read the same way and its words are laid over the picture
 *  - photos (PNG / JPG) with readable text → the same, as a 1-page PDF (the photo fitted to an A4-sized page)
 *  - Word (.docx) → the paragraphs of the document
 * Every picture is cleaned before OCR (shadows removed, black-and-white; see ocr-image.ts). English and Filipino are
 * read. Pages where OCR finds no real text (a photo of a cat, a blank or decorative page) are left out instead of
 * filling the document's text with noise. Area OCR (readPdfArea) reads a selected part of a page at full resolution
 * and also straightens curved lines, returning paragraphs. Tesseract's engine and language data are served by the
 * app itself, so OCR also works offline.
 */
import type { Worker } from 'tesseract.js';
import tesseractWorkerUrl from 'tesseract.js/dist/worker.min.js?url';
import tesseractCoreUrl from 'tesseract.js-core/tesseract-core-simd-lstm.wasm.js?url';
import { paragraphsFromOcr, paragraphsFromTextLayer } from '@/lib/ocr-format';
import type { PdfTextPiece } from '@/lib/ocr-format';
import { cleanForOcr, straightenLines } from '@/lib/ocr-image';
import * as pdfjsLib from '@/lib/pdfjs';

export type OcrProgress = (message: string) => void;

export type OcrKind = 'pdf' | 'image' | 'docx' | 'other';

/** The document's text, and the file to upload: the searchable PDF when an image-only file was converted */
export type DigitizedDocument = {
    text: string;
    file: File;
    /** True when `file` is a new searchable PDF made from a scan or photo */
    converted: boolean;
    /** Scanned pages / photos read by OCR, and those with real text on them */
    pagesRead: number;
    pagesWithText: number;
    /** Scanned pages not read (past MAX_SCANNED_PAGES or the time budget) */
    pagesSkipped: number;
};

type DigitizeOptions = {
    onProgress?: OcrProgress;
    /** false: only read the text (the viewer's "Scan Text"); no new file is made */
    makeSearchable?: boolean;
    /** A converted file larger than this keeps the original instead (the server's upload limit) */
    maxBytes?: number;
    /** Epoch ms: no further pages are read after this (what was read so far is kept) */
    deadline?: number;
};

/** Languages read by OCR: English and Filipino (public/vendor/tesseract/<lang>.traineddata.gz) */
const LANGUAGES = ['eng', 'fil'];
/** PDF pages read through the text layer */
const MAX_TEXT_PAGES = 60;
/** Scanned pages run through Tesseract (several seconds each) */
const MAX_SCANNED_PAGES = 30;
/** Below this many characters a PDF page is treated as scanned */
const MIN_TEXT_CHARS_PER_PAGE = 20;
/** A picture covering at least this share of a page is read even when the page has some real text */
const MIN_PICTURE_SHARE = 0.15;
/** Pictures are rendered at their own resolution for OCR, between 144 dpi and 300 dpi */
const MIN_RENDER_SCALE = 2;
const MAX_RENDER_SCALE = 300 / 72;
/** Largest image handed to OCR (pixels), so a big page cannot exhaust the browser's memory */
const MAX_OCR_PIXELS = 12_000_000;
/** OCR results below this mean confidence, or with fewer than 3 real words, are noise (photos, decorations) */
const MIN_CONFIDENCE = 50;
const MIN_WORDS = 3;
/** Photos are scaled down to this many pixels on the longer side (plenty for OCR, keeps the PDF small) */
const MAX_IMAGE_SIDE = 3000;
/** Most OCR engines read the pages of one scan side by side (each holds its own copy of the language data) */
const MAX_OCR_WORKERS = 4;
/** A4 in PDF points: a converted photo is fitted to it */
const A4 = { short: 595.28, long: 841.89 };
/** PDF keyword of a photo made into a searchable PDF here: it is still signed like a photo, on a band below it */
export const PHOTO_PDF_KEYWORD = 'trackngo-photo';

export function ocrKind(name?: string | null): OcrKind {
    const ext =
        (name || '').split(/[?#]/)[0].split('.').pop()?.toLowerCase() || '';

    if (ext === 'pdf') {
        return 'pdf';
    }

    if (['png', 'jpg', 'jpeg'].includes(ext)) {
        return 'image';
    }

    return ext === 'docx' ? 'docx' : 'other';
}

/**
 * Language data (copied from @tesseract.js-data/<lang>/4.0.0_best_int). Tesseract loads
 * `${langPath}/<lang>.traineddata.gz` by name, so it lives at a fixed public path rather than a hashed build asset;
 * passing the data in directly is broken in tesseract.js 7 (it initializes with the bytes as the language name).
 */
const TESSDATA_PATH = '/vendor/tesseract';

/** Workers load these by URL, so they must be absolute */
const absolute = (url: string) => new URL(url, window.location.href).href;

type TesseractWorker = Worker;

async function openWorker(onProgress?: OcrProgress): Promise<TesseractWorker> {
    const { createWorker } = await import('tesseract.js');
    onProgress?.('Starting the OCR engine...');

    return createWorker(LANGUAGES, 1, {
        workerPath: absolute(tesseractWorkerUrl),
        corePath: absolute(tesseractCoreUrl),
        langPath: absolute(TESSDATA_PATH),
    });
}

/**
 * How many OCR engines read a multi-page scan at once: about one per two CPU threads, at most MAX_OCR_WORKERS, and
 * fewer where the browser reports little memory (every engine and the page it reads take memory).
 */
function ocrConcurrency(pages: number): number {
    const cores = navigator.hardwareConcurrency || 2;
    const memory = (navigator as Navigator & { deviceMemory?: number }).deviceMemory;
    let engines = Math.min(MAX_OCR_WORKERS, Math.max(1, Math.floor(cores / 2)));

    if (memory !== undefined && memory <= 2) {
        engines = 1;
    } else if (memory !== undefined && memory <= 4) {
        engines = Math.min(engines, 2);
    }

    return Math.max(1, Math.min(engines, pages));
}

type PageOcr = { text: string; layer: Uint8Array | null };

/** Tesseract page segmentation: 3 = find the layout itself (whole pages), 6 = one block of text (pictures, areas) */
type Layout = '3' | '6';

/** Whether OCR output is real text and not the noise Tesseract reads into pictures */
function isRealText(text: string, confidence: number): boolean {
    const words = text.match(/\p{L}{3,}/gu) ?? [];

    return confidence >= MIN_CONFIDENCE && words.length >= MIN_WORDS;
}

/**
 * OCR of one picture (cleaned first). With `layer`, Tesseract also returns its words as a text-only PDF page
 * (invisible text at the positions it read them), which is laid over the original to make it searchable.
 * `straighten`: curved lines are straightened first (photos of bent pages); flat pages are not changed by it, and on
 * a bent one the invisible words land at most a few points from the printed ones.
 */
async function recognizePage(worker: TesseractWorker, image: HTMLCanvasElement, layer: boolean, layout: Layout, dpi?: number, straighten = false): Promise<PageOcr> {
    await worker.setParameters({ tessedit_pageseg_mode: layout as any, ...(dpi ? { user_defined_dpi: String(Math.round(dpi)) } : {}) });

    const cleaned = straighten ? straightenLines(cleanForOcr(image)) : cleanForOcr(image);
    const { data } = await worker.recognize(
        cleaned,
        layer ? { pdfTitle: 'TrackNGo OCR', pdfTextOnly: true } : {},
        { text: true, blocks: true, pdf: layer },
    );

    if (cleaned !== image) {
        cleaned.width = 0;
        cleaned.height = 0;
    }

    if (!isRealText((data.text || '').trim(), data.confidence)) {
        return { text: '', layer: null };
    }

    // Paragraphs, without the lines OCR was unsure of (edges of a photo, stains)
    const text = paragraphsFromOcr(data.blocks, data.text || '');

    return { text, layer: layer && data.pdf ? Uint8Array.from(data.pdf) : null };
}

/** A rectangle in PDF user space (points, origin bottom-left), as pdf-lib and PDF.js both use it */
export type PdfRect = { x0: number; y0: number; x1: number; y1: number };

/** A picture on a page, and how many of its pixels fall on one point (its own resolution) */
type Picture = PdfRect & { pixelsPerPoint: number };

type Matrix = [number, number, number, number, number, number];

const multiply = (m: Matrix, t: Matrix): Matrix => [
    m[0] * t[0] + m[2] * t[1], m[1] * t[0] + m[3] * t[1],
    m[0] * t[2] + m[2] * t[3], m[1] * t[2] + m[3] * t[3],
    m[0] * t[4] + m[2] * t[5] + m[4], m[1] * t[4] + m[3] * t[5] + m[5],
];

/** The pictures drawn on a page (from its drawing operations), clipped to the visible page */
async function picturesOn(page: pdfjsLib.PDFPageProxy): Promise<Picture[]> {
    const { OPS } = pdfjsLib;
    const ops = await page.getOperatorList();
    const [vx0, vy0, vx1, vy1] = page.view;
    const pictures: Picture[] = [];
    const stack: Matrix[] = [];
    let ctm: Matrix = [1, 0, 0, 1, 0, 0];

    ops.fnArray.forEach((fn, i) => {
        const args = ops.argsArray[i] as any[];

        if (fn === OPS.save) {
            stack.push(ctm);
        } else if (fn === OPS.restore) {
            ctm = stack.pop() ?? ctm;
        } else if (fn === OPS.transform) {
            ctm = multiply(ctm, args as Matrix);
        } else if (fn === OPS.paintFormXObjectBegin) {
            stack.push(ctm);

            if (Array.isArray(args?.[0]) && args[0].length === 6) {
                ctm = multiply(ctm, args[0] as Matrix);
            }
        } else if (fn === OPS.paintFormXObjectEnd) {
            ctm = stack.pop() ?? ctm;
        } else if (fn === OPS.paintImageXObject || fn === OPS.paintInlineImageXObject) {
            // The image fills the unit square of the current matrix
            const corners = [[0, 0], [1, 0], [0, 1], [1, 1]].map(([u, v]) => [ctm[0] * u + ctm[2] * v + ctm[4], ctm[1] * u + ctm[3] * v + ctm[5]]);
            const xs = corners.map((c) => c[0]);
            const ys = corners.map((c) => c[1]);
            const rect = {
                x0: Math.max(vx0, Math.min(...xs)), y0: Math.max(vy0, Math.min(...ys)),
                x1: Math.min(vx1, Math.max(...xs)), y1: Math.min(vy1, Math.max(...ys)),
            };
            const pixelWidth = fn === OPS.paintImageXObject ? Number(args?.[1]) : Number(args?.[0]?.width);
            const pointWidth = Math.hypot(ctm[0], ctm[1]);

            if (rect.x1 > rect.x0 && rect.y1 > rect.y0) {
                pictures.push({ ...rect, pixelsPerPoint: pixelWidth > 0 && pointWidth > 0 ? pixelWidth / pointWidth : MAX_RENDER_SCALE });
            }
        }
    });

    return pictures;
}

/**
 * A photo (PNG / JPG) made into a searchable PDF at upload (digitizeImage): signed like a photo, on a band added below
 * the picture, never over it. Recognised by its keyword; one converted before the keyword existed by what
 * digitizeImage makes: one unrotated page made by pdf-lib, fitted to A4, filled by a single picture.
 */
export async function isPhotoPdf(pdf: pdfjsLib.PDFDocumentProxy): Promise<boolean> {
    if (pdf.numPages !== 1) {
        return false;
    }

    const page = await pdf.getPage(1);
    const [x0, y0, x1, y1] = page.view;
    const width = x1 - x0;
    const height = y1 - y0;

    // The band is added below the page as it is: only a plain page (no rotation, origin at 0,0)
    if (page.rotate % 360 !== 0 || x0 !== 0 || y0 !== 0) {
        return false;
    }

    const info = ((await pdf.getMetadata().catch(() => null))?.info ?? {}) as Record<string, unknown>;

    if (String(info.Keywords ?? '').split(/[\s,;]+/).includes(PHOTO_PDF_KEYWORD)) {
        return true;
    }

    const near = (a: number, b: number) => Math.abs(a - b) < 0.05;
    const fittedToA4 =
        [A4.short, A4.long].some((side) => near(width, side) || near(height, side)) &&
        Math.max(width, height) <= A4.long + 0.05 &&
        Math.min(width, height) <= A4.short + 0.05;

    if (!String(info.Creator ?? '').startsWith('pdf-lib') || !fittedToA4) {
        return false;
    }

    const pictures = await picturesOn(page).catch(() => [] as Picture[]);

    return pictures.length === 1 && (pictures[0].x1 - pictures[0].x0) * (pictures[0].y1 - pictures[0].y0) >= width * height * 0.99;
}

/** The large pictures of a page (overlapping ones merged), worth reading even if the page has some real text */
function largePictures(page: pdfjsLib.PDFPageProxy, pictures: Picture[]): Picture[] {
    const [vx0, vy0, vx1, vy1] = page.view;
    const pageArea = (vx1 - vx0) * (vy1 - vy0);
    const large = pictures.filter((p) => (p.x1 - p.x0) * (p.y1 - p.y0) >= pageArea * MIN_PICTURE_SHARE);
    const merged: Picture[] = [];

    for (const picture of large) {
        const overlapping = merged.find((m) => picture.x0 < m.x1 && picture.x1 > m.x0 && picture.y0 < m.y1 && picture.y1 > m.y0);

        if (overlapping) {
            overlapping.x0 = Math.min(overlapping.x0, picture.x0);
            overlapping.y0 = Math.min(overlapping.y0, picture.y0);
            overlapping.x1 = Math.max(overlapping.x1, picture.x1);
            overlapping.y1 = Math.max(overlapping.y1, picture.y1);
            overlapping.pixelsPerPoint = Math.max(overlapping.pixelsPerPoint, picture.pixelsPerPoint);
        } else {
            merged.push({ ...picture });
        }
    }

    return merged;
}

/** Render scale for a part of a page: the pictures' own resolution, within 144-300 dpi and the pixel budget */
function renderScaleFor(rect: PdfRect, pixelsPerPoint: number): number {
    const scale = Math.min(MAX_RENDER_SCALE, Math.max(MIN_RENDER_SCALE, pixelsPerPoint));
    const area = (rect.x1 - rect.x0) * (rect.y1 - rect.y0);

    return Math.min(scale, Math.sqrt(MAX_OCR_PIXELS / Math.max(1, area)));
}

/** Renders one rectangle of a page (PDF user space) at `scale`, for OCR */
export async function renderPdfRect(page: pdfjsLib.PDFPageProxy, rect: PdfRect, scale: number): Promise<HTMLCanvasElement> {
    const viewport = page.getViewport({ scale });
    // (PDF.js 6 converts points only: both corners)
    const [ax, ay] = viewport.convertToViewportPoint(rect.x0, rect.y0);
    const [bx, by] = viewport.convertToViewportPoint(rect.x1, rect.y1);
    const left = Math.min(ax, bx);
    const top = Math.min(ay, by);
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(Math.abs(bx - ax)));
    canvas.height = Math.max(1, Math.round(Math.abs(by - ay)));
    const context = canvas.getContext('2d')!;
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvas, viewport, transform: [1, 0, 0, 1, -left, -top] }).promise;

    return canvas;
}

type Layer = { rect: PdfRect; bytes: Uint8Array };

/** Lays each OCR text layer over its picture / page; null when the PDF cannot be rewritten (encrypted / damaged) */
async function addTextLayers(bytes: ArrayBuffer, layers: Map<number, Layer[]>): Promise<Uint8Array | null> {
    try {
        const { PDFDocument } = await import('pdf-lib');
        const doc = await PDFDocument.load(bytes, { updateMetadata: false });

        for (const [pageNumber, pageLayers] of layers) {
            const page = doc.getPage(pageNumber - 1);

            for (const { rect, bytes: layer } of pageLayers) {
                const [embedded] = await doc.embedPdf(layer);
                // The layer was read from exactly this rectangle, so it is stretched back over it
                page.drawPage(embedded, { x: rect.x0, y: rect.y0, width: rect.x1 - rect.x0, height: rect.y1 - rect.y0 });
            }
        }

        return await doc.save();
    } catch (error) {
        console.warn('The scanned PDF could not be made searchable; the original is kept.', error);

        return null;
    }
}

function pdfName(name: string): string {
    return /\.pdf$/i.test(name) ? name : `${name.replace(/\.[^.]+$/, '')}.pdf`;
}

function asFile(bytes: Uint8Array, name: string, original: File, maxBytes?: number): File | null {
    const file = new File([new Uint8Array(bytes)], pdfName(name), { type: 'application/pdf', lastModified: original.lastModified });

    return maxBytes && file.size > maxBytes ? null : file;
}

const pastDeadline = (deadline?: number) => deadline !== undefined && Date.now() > deadline;

async function digitizePdf(file: File, options: DigitizeOptions): Promise<DigitizedDocument> {
    const { onProgress, makeSearchable = true, maxBytes, deadline } = options;
    const bytes = await file.arrayBuffer();
    // PDF.js takes over the buffer it is given: hand it a copy, the original is needed to write the layers
    const loadingTask = pdfjsLib.getDocument({ data: new Uint8Array(bytes.slice(0)) });
    const pdf = await loadingTask.promise;

    try {
        const pageCount = Math.min(pdf.numPages, MAX_TEXT_PAGES);
        const texts: string[] = [];
        // Pages to read by OCR: what to read on each (the whole page when it is scanned, else its large pictures)
        const toOcr: { n: number; scannedPage: boolean; regions: Picture[] }[] = [];

        for (let n = 1; n <= pageCount; n++) {
            onProgress?.(`Reading text, page ${n} of ${pageCount}...`);
            const page = await pdf.getPage(n);
            const content = await page.getTextContent();
            const text = content.items
                .map((item: any) => (item.str ?? '') + (item.hasEOL ? '\n' : ' '))
                .join('')
                .trim();
            texts.push(text);

            const pictures = await picturesOn(page).catch(() => [] as Picture[]);
            const [vx0, vy0, vx1, vy1] = page.view;

            if (text.replace(/\s/g, '').length < MIN_TEXT_CHARS_PER_PAGE) {
                const pixelsPerPoint = Math.max(MIN_RENDER_SCALE, ...pictures.map((p) => p.pixelsPerPoint));
                toOcr.push({ n, scannedPage: true, regions: [{ x0: vx0, y0: vy0, x1: vx1, y1: vy1, pixelsPerPoint }] });
            } else {
                const large = largePictures(page, pictures);

                if (large.length) {
                    toOcr.push({ n, scannedPage: false, regions: large });
                }
            }
        }

        // Pages past MAX_TEXT_PAGES are not checked, so they are not counted as skipped either
        const toRead = toOcr.slice(0, MAX_SCANNED_PAGES);
        const result: DigitizedDocument = { text: '', file, converted: false, pagesRead: 0, pagesWithText: 0, pagesSkipped: toOcr.length - toRead.length };
        const layers = new Map<number, Layer[]>();

        if (toRead.length) {
            const readPage = async (worker: TesseractWorker, { n, scannedPage, regions }: (typeof toRead)[number]) => {
                const page = await pdf.getPage(n);
                // A page shown rotated (/Rotate) is read upright, but its layer would land sideways: text only
                const upright = page.rotate % 360 === 0;
                const read: string[] = [];

                for (const region of regions) {
                    const scale = renderScaleFor(region, region.pixelsPerPoint);
                    const canvas = await renderPdfRect(page, region, scale);
                    // A whole scanned page has its own layout (columns, forms); a picture (usually a photographed
                    // page) is read as one block, its curved lines straightened
                    const ocr = await recognizePage(worker, canvas, makeSearchable && upright, scannedPage ? '3' : '6', 72 * scale, !scannedPage);
                    canvas.width = 0;
                    canvas.height = 0;

                    if (ocr.text) {
                        read.push(ocr.text);
                    }

                    if (ocr.layer) {
                        layers.set(n, [...(layers.get(n) ?? []), { rect: region, bytes: ocr.layer }]);
                    }
                }

                result.pagesRead++;

                if (read.length) {
                    result.pagesWithText++;
                    const pictureText = read.join('\n\n');
                    texts[n - 1] = scannedPage
                        ? (pictureText.length > texts[n - 1].length ? pictureText : texts[n - 1])
                        : `${texts[n - 1]}\n\n${pictureText}`;
                }
            };

            // Several engines read the pages side by side, each taking the next page still to read; a page is read
            // exactly as before, only sooner. Pages not started by the deadline are skipped (what was read is kept).
            let nextIndex = 0;
            let done = 0;
            let failed = false;
            const report = () => onProgress?.(toRead.length > 1
                ? `Running OCR on the scanned pages (${done} of ${toRead.length} done)...`
                : 'Running OCR on the scanned page...');
            const readPages = async (worker: TesseractWorker) => {
                while (!failed && nextIndex < toRead.length) {
                    const index = nextIndex++;

                    if (pastDeadline(deadline)) {
                        result.pagesSkipped++;
                        continue;
                    }

                    try {
                        await readPage(worker, toRead[index]);
                    } catch (error) {
                        failed = true;

                        throw error;
                    }

                    done++;
                    report();
                }
            };

            // The first engine starts reading at once; the others join while it works (by then the language data is
            // in the browser's cache, so it is downloaded only once)
            const first = await openWorker(onProgress);
            const engines: TesseractWorker[] = [first];
            const extra = Array.from({ length: ocrConcurrency(toRead.length) - 1 }, () =>
                openWorker().then((worker) => {
                    engines.push(worker);

                    return worker;
                }));
            report();

            try {
                await Promise.all([
                    readPages(first),
                    // An extra engine that cannot start (e.g. low memory) is simply left out
                    ...extra.map((starting) => starting.then(readPages, () => undefined)),
                ]);
            } finally {
                await Promise.allSettled(extra);
                await Promise.allSettled(engines.map((worker) => worker.terminate()));
            }
        }

        result.text = texts.filter(Boolean).join('\n\n').trim();

        if (layers.size) {
            onProgress?.('Making the PDF searchable...');
            const searchable = await addTextLayers(bytes, layers);
            const converted = searchable ? asFile(searchable, file.name, file, maxBytes) : null;

            if (converted) {
                result.file = converted;
                result.converted = true;
            }
        }

        return result;
    } finally {
        loadingTask.destroy();
    }
}

/** The photo upright (EXIF orientation applied), on a white background, scaled to at most MAX_IMAGE_SIDE */
async function photoCanvas(file: Blob): Promise<HTMLCanvasElement> {
    const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
    const scale = Math.min(1, MAX_IMAGE_SIDE / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    const context = canvas.getContext('2d')!;
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();

    return canvas;
}

async function digitizeImage(file: File, options: DigitizeOptions): Promise<DigitizedDocument> {
    const { onProgress, makeSearchable = true, maxBytes } = options;
    const canvas = await photoCanvas(file);
    const worker = await openWorker(onProgress);
    let ocr: PageOcr;

    try {
        onProgress?.('Running OCR on the image...');
        // A photo of a page is read like a whole page (its own layout)
        ocr = await recognizePage(worker, canvas, makeSearchable, '3');
    } finally {
        await worker.terminate();
    }

    const result: DigitizedDocument = { text: ocr.text, file, converted: false, pagesRead: 1, pagesWithText: ocr.text ? 1 : 0, pagesSkipped: 0 };

    // A photo with no text on it stays the photo it is
    if (!ocr.layer) {
        return result;
    }

    try {
        onProgress?.('Making a searchable PDF...');
        const jpeg = await new Promise<Blob>((resolve, reject) =>
            canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('The image could not be encoded.'))), 'image/jpeg', 0.9));
        const { PDFDocument } = await import('pdf-lib');
        const doc = await PDFDocument.create();
        doc.setTitle(file.name.replace(/\.[^.]+$/, ''));
        doc.setKeywords([PHOTO_PDF_KEYWORD]);
        const image = await doc.embedJpg(await jpeg.arrayBuffer());
        // Fitted to an A4-sized page in the photo's own orientation, so it prints and views like a document
        const portrait = canvas.height >= canvas.width;
        const fit = Math.min((portrait ? A4.short : A4.long) / canvas.width, (portrait ? A4.long : A4.short) / canvas.height);
        const width = canvas.width * fit;
        const height = canvas.height * fit;
        const page = doc.addPage([width, height]);
        page.drawImage(image, { x: 0, y: 0, width, height });
        const [embedded] = await doc.embedPdf(ocr.layer);
        page.drawPage(embedded, { x: 0, y: 0, width, height });
        const converted = asFile(await doc.save(), file.name, file, maxBytes);

        if (converted) {
            result.file = converted;
            result.converted = true;
        }
    } catch (error) {
        console.warn('The photo could not be made into a searchable PDF; the original is kept.', error);
    } finally {
        canvas.width = 0;
        canvas.height = 0;
    }

    return result;
}

async function extractDocx(blob: Blob): Promise<string> {
    const { renderAsync } = await import('docx-preview');
    const container = document.createElement('div');
    await renderAsync(blob, container, undefined, {
        inWrapper: false,
        ignoreLastRenderedPageBreak: true,
    });

    return Array.from(container.querySelectorAll('p'))
        .map((p) => (p.textContent || '').trim())
        .filter(Boolean)
        .join('\n');
}

/**
 * The text of an uploaded file, and the file to keep: a scanned PDF or a photo with text comes back as a searchable
 * PDF (same look, plus an invisible text layer); every other file comes back unchanged.
 */
export async function digitizeDocument(file: File, options: DigitizeOptions = {}): Promise<DigitizedDocument> {
    switch (ocrKind(file.name)) {
        case 'pdf':
            return digitizePdf(file, options);
        case 'image':
            return digitizeImage(file, options);
        case 'docx': {
            options.onProgress?.('Reading the Word document...');
            const text = await extractDocx(file);

            return { text, file, converted: false, pagesRead: 0, pagesWithText: 0, pagesSkipped: 0 };
        }
        default:
            return { text: '', file, converted: false, pagesRead: 0, pagesWithText: 0, pagesSkipped: 0 };
    }
}

/** Text of a document file; '' when nothing readable was found. */
export async function extractDocumentText(
    file: Blob,
    name: string,
    onProgress?: OcrProgress,
): Promise<string> {
    const named = file instanceof File && file.name === name ? file : new File([file], name.split(/[?#]/)[0].split('/').pop() || name, { type: file.type });

    return (await digitizeDocument(named, { onProgress, makeSearchable: false })).text;
}

/**
 * Area OCR: the text inside `rect` of a page, as paragraphs. Where the area shows a picture (a scan, a pasted photo)
 * it is rendered at up to 300 dpi from the file itself (not the screen), cleaned, its curved lines straightened and
 * read by OCR; elsewhere the page's own text is used. Returns '' when nothing readable is there.
 */
export async function readPdfArea(page: pdfjsLib.PDFPageProxy, rect: PdfRect, onProgress?: OcrProgress): Promise<string> {
    const area = (rect.x1 - rect.x0) * (rect.y1 - rect.y0);
    const pictures = await picturesOn(page).catch(() => [] as Picture[]);
    const pictureShare = pictures.reduce((sum, p) => {
        const w = Math.min(p.x1, rect.x1) - Math.max(p.x0, rect.x0);
        const h = Math.min(p.y1, rect.y1) - Math.max(p.y0, rect.y0);

        return sum + (w > 0 && h > 0 ? w * h : 0);
    }, 0) / Math.max(1, area);

    if (pictureShare < 0.3) {
        // Mostly real text: read it as it is (exact, instant)
        const content = await page.getTextContent();
        const pieces: PdfTextPiece[] = content.items
            .filter((item: any) => item.str && item.transform)
            .map((item: any) => ({ str: item.str, x: item.transform[4], y: item.transform[5], height: Math.abs(item.transform[3]) || item.height || 10 }))
            .filter((p) => p.x >= rect.x0 - 2 && p.x <= rect.x1 && p.y >= rect.y0 - 2 && p.y <= rect.y1);
        const text = paragraphsFromTextLayer(pieces);

        if (text.replace(/\s/g, '').length >= 3) {
            return text;
        }
    }

    onProgress?.('Reading the selected area...');
    const canvas = await renderPdfRect(page, rect, renderScaleFor(rect, MAX_RENDER_SCALE));
    const cleaned = straightenLines(cleanForOcr(canvas));
    const worker = await openWorker(onProgress);

    try {
        onProgress?.('Running OCR on the selected area...');
        // One block of text (the area the user drew), at the resolution it was rendered at
        await worker.setParameters({ tessedit_pageseg_mode: '6' as any, user_defined_dpi: String(Math.round(72 * renderScaleFor(rect, MAX_RENDER_SCALE))) });
        const { data } = await worker.recognize(cleaned, {}, { text: true, blocks: true });

        return paragraphsFromOcr(data.blocks, data.text || '');
    } finally {
        await worker.terminate();
        canvas.width = 0;
        canvas.height = 0;
        cleaned.width = 0;
        cleaned.height = 0;
    }
}

/**
 * A scanned page: it shows a large picture (a scan, a photo; 15% of the page or more). Area OCR offers "Save to
 * document" (the file's digital copy) only on such pages; a page typed on a computer is already digital.
 */
export async function pageHasPicture(page: pdfjsLib.PDFPageProxy): Promise<boolean> {
    const pictures = await picturesOn(page).catch(() => [] as Picture[]);

    return largePictures(page, pictures).length > 0;
}

/**
 * Area OCR on a picture that is not a PDF page (a photo, a picture inside a Word file): the cut-out part, cleaned,
 * its curved lines straightened and read as one block of text, as paragraphs. Returns '' when nothing is readable.
 */
export async function readPictureArea(canvas: HTMLCanvasElement, onProgress?: OcrProgress): Promise<string> {
    const cleaned = straightenLines(cleanForOcr(canvas));
    const worker = await openWorker(onProgress);

    try {
        onProgress?.('Running OCR on the selected area...');
        await worker.setParameters({ tessedit_pageseg_mode: '6' as any });
        const { data } = await worker.recognize(cleaned, {}, { text: true, blocks: true });

        return paragraphsFromOcr(data.blocks, data.text || '');
    } finally {
        await worker.terminate();
        cleaned.width = 0;
        cleaned.height = 0;
    }
}

/** OCR of a single image or canvas: whatever is read, unfiltered. */
export async function ocrImage(
    image: Blob | HTMLCanvasElement,
    onProgress?: OcrProgress,
): Promise<string> {
    const worker = await openWorker(onProgress);

    try {
        onProgress?.('Running OCR on the image...');
        const { data } = await worker.recognize(image);

        return (data.text || '').trim();
    } finally {
        await worker.terminate();
    }
}

/** Same as extractDocumentText for a stored file (viewer "Scan Text"). */
export async function extractTextFromUrl(
    url: string,
    onProgress?: OcrProgress,
): Promise<string> {
    const res = await fetch(url, { credentials: 'same-origin' });

    if (!res.ok) {
        throw new Error(
            res.status === 404
                ? 'The file is missing from storage.'
                : `The file could not be downloaded (HTTP ${res.status}).`,
        );
    }

    return extractDocumentText(await res.blob(), url, onProgress);
}

/** Rejects after `ms` so a slow OCR can never block submitting a document */
export function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
    return Promise.race([
        promise,
        new Promise<T>((_, reject) =>
            setTimeout(() => reject(new Error('OCR timed out')), ms),
        ),
    ]);
}

/** Time budget for reading a document at upload: pages after it are skipped, the rest is kept */
export const UPLOAD_OCR_BUDGET_MS = 5 * 60 * 1000;
