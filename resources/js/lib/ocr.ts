/**
 * Reads the text of an uploaded document in the browser, and turns image-only files into searchable PDFs:
 *  - PDF with a text layer → PDF.js text extraction (left as it is)
 *  - scanned PDF pages (no text layer) → Tesseract OCR; the recognized words are added to those pages as an
 *    invisible text layer, so the PDF looks exactly the same but can be searched, selected and copied
 *  - photos (PNG / JPG) with readable text → the same, as a 1-page PDF (the photo fitted to an A4-sized page)
 *  - Word (.docx) → the paragraphs of the document
 * English and Filipino are read. Pages where OCR finds no real text (a photo of a cat, a blank or decorative page)
 * are left out instead of filling the document's text with noise. Tesseract's engine and language data are served
 * by the app itself, so OCR also works offline.
 */
import type { Worker } from 'tesseract.js';
import tesseractWorkerUrl from 'tesseract.js/dist/worker.min.js?url';
import tesseractCoreUrl from 'tesseract.js-core/tesseract-core-simd-lstm.wasm.js?url';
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
/** Scanned pages are rendered at 2x (144 dpi) for OCR */
const RENDER_SCALE = 2;
/** OCR results below this mean confidence, or with fewer than 3 real words, are noise (photos, decorations) */
const MIN_CONFIDENCE = 50;
const MIN_WORDS = 3;
/** Photos are scaled down to this many pixels on the longer side (plenty for OCR, keeps the PDF small) */
const MAX_IMAGE_SIDE = 3000;
/** A4 in PDF points: a converted photo is fitted to it */
const A4 = { short: 595.28, long: 841.89 };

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

type PageOcr = { text: string; layer: Uint8Array | null };

/** Whether OCR output is real text and not the noise Tesseract reads into pictures */
function isRealText(text: string, confidence: number): boolean {
    const words = text.match(/\p{L}{3,}/gu) ?? [];

    return confidence >= MIN_CONFIDENCE && words.length >= MIN_WORDS;
}

/**
 * OCR of one page image. With `layer`, Tesseract also returns its words as a text-only PDF page (invisible text at
 * the positions it read them), which is laid over the original page to make it searchable.
 */
async function recognizePage(worker: TesseractWorker, image: HTMLCanvasElement | Blob, layer: boolean, dpi?: number): Promise<PageOcr> {
    if (dpi) {
        await worker.setParameters({ user_defined_dpi: String(dpi) });
    }

    const { data } = await worker.recognize(
        image,
        layer ? { pdfTitle: 'TrackNGo OCR', pdfTextOnly: true } : {},
        { text: true, pdf: layer },
    );
    const text = (data.text || '').trim();

    if (!isRealText(text, data.confidence)) {
        return { text: '', layer: null };
    }

    return { text, layer: layer && data.pdf ? Uint8Array.from(data.pdf) : null };
}

/** Lays each OCR text layer over its page; null when the PDF cannot be rewritten (encrypted / damaged) */
async function addTextLayers(bytes: ArrayBuffer, layers: Map<number, Uint8Array>): Promise<Uint8Array | null> {
    try {
        const { PDFDocument } = await import('pdf-lib');
        const doc = await PDFDocument.load(bytes, { updateMetadata: false });

        for (const [pageNumber, layer] of layers) {
            const page = doc.getPage(pageNumber - 1);
            const [embedded] = await doc.embedPdf(layer);
            // The page was rendered for OCR over its crop box, so the layer covers exactly that area
            const crop = page.getCropBox();
            page.drawPage(embedded, { x: crop.x, y: crop.y, width: crop.width, height: crop.height });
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
        const scanned: number[] = [];

        for (let n = 1; n <= pageCount; n++) {
            onProgress?.(`Reading text, page ${n} of ${pageCount}...`);
            const content = await (await pdf.getPage(n)).getTextContent();
            const text = content.items
                .map((item: any) => (item.str ?? '') + (item.hasEOL ? '\n' : ' '))
                .join('')
                .trim();
            texts.push(text);

            if (text.replace(/\s/g, '').length < MIN_TEXT_CHARS_PER_PAGE) {
                scanned.push(n);
            }
        }

        // Pages past MAX_TEXT_PAGES are not checked, so they are not counted as skipped either
        const toRead = scanned.slice(0, MAX_SCANNED_PAGES);
        const result: DigitizedDocument = { text: '', file, converted: false, pagesRead: 0, pagesWithText: 0, pagesSkipped: scanned.length - toRead.length };
        const layers = new Map<number, Uint8Array>();

        if (toRead.length) {
            const worker = await openWorker(onProgress);

            try {
                for (const [i, n] of toRead.entries()) {
                    if (pastDeadline(deadline)) {
                        result.pagesSkipped += toRead.length - i;
                        break;
                    }

                    onProgress?.(toRead.length > 1 ? `Running OCR on scanned page ${i + 1} of ${toRead.length}...` : 'Running OCR on the scanned page...');
                    const page = await pdf.getPage(n);
                    const viewport = page.getViewport({ scale: RENDER_SCALE });
                    const canvas = document.createElement('canvas');
                    canvas.width = Math.floor(viewport.width);
                    canvas.height = Math.floor(viewport.height);
                    await page.render({ canvas, viewport }).promise;

                    // A page shown rotated (/Rotate) is read upright, but its layer would land sideways: text only
                    const upright = page.rotate % 360 === 0;
                    const ocr = await recognizePage(worker, canvas, makeSearchable && upright, 72 * RENDER_SCALE);
                    canvas.width = 0;
                    canvas.height = 0;
                    result.pagesRead++;

                    if (ocr.text) {
                        result.pagesWithText++;
                        texts[n - 1] = ocr.text.length > texts[n - 1].length ? ocr.text : texts[n - 1];
                    }

                    if (ocr.layer) {
                        layers.set(n, ocr.layer);
                    }
                }
            } finally {
                await worker.terminate();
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
        ocr = await recognizePage(worker, canvas, makeSearchable);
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

/** OCR of a single image or canvas (e.g. an area selected on a scanned page): whatever is read, unfiltered. */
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
