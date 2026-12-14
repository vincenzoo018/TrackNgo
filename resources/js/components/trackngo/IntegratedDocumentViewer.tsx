import {
    ScanText,
    Download,
    Copy,
    Check,
    ZoomIn,
    ZoomOut,
    ChevronDown,
    ChevronLeft,
    ChevronRight,
    ChevronUp,
    Search,
    FileText,
    Lock,
    MousePointer,
    Crop,
    Sparkles,
    X,
    FileDown,
    MessageSquareQuote,
    RefreshCw,
    FileX,
    PanelTop,
    PanelBottom,
    Highlighter,
} from 'lucide-react';
import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { AreaTextModal } from '@/components/trackngo/AreaTextModal';
import type { DigitalCopySaveMode, DigitalCopySaveResult } from '@/components/trackngo/AreaTextModal';
import { ExportPasswordModal } from '@/components/trackngo/ExportPasswordModal';
import { SignatureStampLayer } from '@/components/trackngo/SignatureStampLayer';
import { csrfHeaders } from '@/lib/csrf';
import { extractTextFromUrl, isPhotoPdf, pageHasPicture, readPdfArea, readPictureArea } from '@/lib/ocr';
// Legacy PDF.js build with the bundled worker (see lib/pdfjs.ts)
import * as pdfjsLib from '@/lib/pdfjs';
import { A4, photoSignatureBand } from '@/lib/signature-layout';
import type { SignatureBlock } from '@/lib/signature-layout';
import { cn } from '@/lib/utils';

// Only needed for PDFs with CJK / non-embedded standard fonts; jsDelivr mirrors the exact npm version
const PDFJS_ASSETS = `https://cdn.jsdelivr.net/npm/pdfjs-dist@${pdfjsLib.version}`;
const DEFAULT_SCALE = 1.15;

type FileKind = 'pdf' | 'image' | 'docx' | 'unsupported' | 'none';

function detectFileKind(url?: string | null): FileKind {
    if (!url) {
        return 'none';
    }

    const ext = url.split(/[?#]/)[0].split('.').pop()?.toLowerCase() || '';

    if (ext === 'pdf') {
        return 'pdf';
    }

    if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp'].includes(ext)) {
        return 'image';
    }

    if (ext === 'docx') {
        return 'docx';
    }

    return 'unsupported';
}

export interface TextItemBounds {
    id: string;
    str: string;
    x: number;
    y: number;
    width: number;
    height: number;
}

export interface IntegratedDocumentViewerProps {
    /** URL of the stored file (PDF, image or DOCX). */
    fileUrl?: string | null;
    /** @deprecated use fileUrl — kept for existing callers; accepts any supported file type. */
    pdfUrl?: string | null;
    ocrText?: string | null;
    fileName?: string;
    documentId?: number | string;
    /** Set when the shown file is one of the document's attachments (password-gated download of that file) */
    attachmentId?: number | null;
    isConfidential?: boolean;
    selectedText?: string;
    onTextSelect?: (text: string) => void;
    onAddAnchoredComment?: (selectedText: string) => void;
    defaultToolbarPosition?: 'top' | 'bottom';
    className?: string;
    /** Signature block shown on the last page, where the final signed copy carries it */
    signatureBlocks?: SignatureBlock[];
    /** 'signed' downloads the final signed copy instead of the original */
    downloadVariant?: 'signed' | null;
    /** Set when the shown file is an earlier version of the document (password-gated download of that version) */
    revisionId?: number | null;
    /** Bumped by the page to show where signatures are stamped: the end of the last page / of the document */
    jumpToEndKey?: number;
    /** Called with the text read by "Scan Text" (OCR of the shown file) */
    onOcrText?: (text: string) => void;
    /**
     * Passages people commented on (quoted text): highlighted on the file afterwards. Nothing else is highlighted —
     * the viewer selects the text they want to comment on themselves.
     */
    highlights?: string[];
    /**
     * Area OCR → "Save to document": keeps the checked text of the shown page in the shown file's digital copy (Word).
     * Resolves with the outcome to show. Omitted where it is not allowed; offered only when the box was on a scan or
     * photo (a page showing a large picture, or a picture file), never on a typed PDF or a Word file.
     */
    onSaveDigitalCopy?: (pageNumber: number, text: string, mode: DigitalCopySaveMode) => Promise<DigitalCopySaveResult>;
    /** Pages already in the digital copy: saving one of them again asks Add below or Replace */
    digitalCopyPages?: number[];
    /**
     * Edited in the system: where this file differs from its version before. Highlighted here only, with a switch;
     * the file itself stays clean, so a download or print shows no highlight.
     */
    changes?: FileChanges | null;
    /** The page shown changed (a new anchored comment remembers it) */
    onPageChange?: (page: number) => void;
    /** Show a passage (an anchored comment): its page when known, then picked out like Find does */
    findRequest?: { text: string; page: number | null; nonce: number } | null;
}

export type FileChanges =
    | { kind: 'pdf' | 'image'; regions: { page: number; x: number; y: number; w: number; h: number }[] }
    | { kind: 'docx'; paragraphs: { index: number; before: string; after: string }[] };

/** Text compared without case or whitespace (PDF text layers split words and lines unpredictably) */
const compact = (value: string) => value.toLowerCase().replace(/\s+/g, '');

/** An Area OCR box in screen (client) coordinates */
type ClientBox = { left: number; top: number; right: number; bottom: number };

/**
 * Area OCR on a picture (a photo, a picture inside a Word file): the part of the <img> inside the box, cut from the
 * picture at its own resolution (small parts enlarged so the letters are big enough to read, huge ones capped).
 */
function cropPicture(img: HTMLImageElement, box: ClientBox): HTMLCanvasElement | null {
    const r = img.getBoundingClientRect();
    const left = Math.max(r.left, box.left);
    const top = Math.max(r.top, box.top);
    const right = Math.min(r.right, box.right);
    const bottom = Math.min(r.bottom, box.bottom);

    if (right - left < 12 || bottom - top < 12 || !img.naturalWidth || !r.width || !r.height) {
        return null;
    }

    const sx = img.naturalWidth / r.width;
    const sy = img.naturalHeight / r.height;
    const w = (right - left) * sx;
    const h = (bottom - top) * sy;
    const enlarge = Math.min(3, Math.max(1, 1600 / Math.max(w, h)));
    const factor = enlarge * Math.min(1, Math.sqrt(12_000_000 / (w * h * enlarge * enlarge)));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(w * factor));
    canvas.height = Math.max(1, Math.round(h * factor));
    const ctx = canvas.getContext('2d');

    if (!ctx) {
        return null;
    }

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, (left - r.left) * sx, (top - r.top) * sy, w, h, 0, 0, canvas.width, canvas.height);

    return canvas;
}

/**
 * Area OCR on a Word file: the words shown inside the box, taken exactly from the file's text (no OCR needed), one
 * entry per paragraph or table cell. A word split over two runs (a formatting change inside it) stays one word.
 */
function wordsInBox(container: HTMLElement, box: ClientBox): { top: number; left: number; text: string }[] {
    const blocks = new Map<Element, { top: number; left: number; words: string[]; glue: boolean }>();
    const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
    const range = document.createRange();

    for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
        const parent = node.parentElement;

        if (!parent || !node.data.trim()) {
            continue;
        }

        const pr = parent.getBoundingClientRect();

        if (pr.bottom < box.top || pr.top > box.bottom || pr.right < box.left || pr.left > box.right) {
            continue;
        }

        const block = parent.closest('p, li, td, th, h1, h2, h3, h4, h5, h6') ?? parent;
        let entry = blocks.get(block);

        for (const match of node.data.matchAll(/\S+/g)) {
            const start = match.index ?? 0;
            range.setStart(node, start);
            range.setEnd(node, start + match[0].length);
            const r = range.getBoundingClientRect();
            const cx = r.left + r.width / 2;
            const cy = r.top + r.height / 2;

            if (cx < box.left || cx > box.right || cy < box.top || cy > box.bottom) {
                if (entry) {
                    entry.glue = false;
                }

                continue;
            }

            if (!entry) {
                entry = { top: r.top, left: r.left, words: [], glue: false };
                blocks.set(block, entry);
            }

            if (start === 0 && entry.glue && entry.words.length > 0) {
                entry.words[entry.words.length - 1] += match[0];
            } else {
                entry.words.push(match[0]);
            }

            entry.glue = start + match[0].length === node.data.length;
        }
    }

    return Array.from(blocks.values()).map((b) => ({ top: b.top, left: b.left, text: b.words.join(' ') }));
}

/** Marks the text-layer spans that belong to a commented passage */
function markSavedHighlights(layer: HTMLElement | null, quotes: string[]): void {
    if (!layer) {
        return;
    }

    const spans = Array.from(layer.querySelectorAll<HTMLElement>('span')).filter(s => !s.classList.contains('markedContent') && (s.textContent || '').trim());
    spans.forEach(s => s.classList.remove('tng-saved-highlight'));

    let full = '';
    const ranges: [number, number, HTMLElement][] = [];
    spans.forEach(span => {
        const text = compact(span.textContent || '');
        ranges.push([full.length, full.length + text.length, span]);
        full += text;
    });

    quotes.map(compact).filter(q => q.length >= 3).forEach(quote => {
        for (let at = full.indexOf(quote); at !== -1; at = full.indexOf(quote, at + quote.length)) {
            ranges.forEach(([start, end, span]) => {
                if (start < at + quote.length && end > at) {
                    span.classList.add('tng-saved-highlight');
                }
            });
        }
    });
}

/** Wraps commented passages found inside single text nodes of a rendered Word document in <mark> */
function markDocxHighlights(container: HTMLElement | null, quotes: string[]): void {
    if (!container) {
        return;
    }

    container.querySelectorAll('mark.tng-saved-mark').forEach(mark => mark.replaceWith(document.createTextNode(mark.textContent || '')));
    container.normalize();

    const wanted = quotes.map(q => q.replace(/\s+/g, ' ').trim()).filter(q => q.length >= 3);

    if (wanted.length === 0) {
        return;
    }

    const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
    const nodes: Text[] = [];

    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        nodes.push(node as Text);
    }

    nodes.forEach(node => {
        const text = node.textContent || '';
        const quote = wanted.find(q => text.toLowerCase().includes(q.toLowerCase()));

        if (!quote) {
            return;
        }

        const at = text.toLowerCase().indexOf(quote.toLowerCase());
        const range = document.createRange();
        range.setStart(node, at);
        range.setEnd(node, at + quote.length);
        const mark = document.createElement('mark');
        mark.className = 'tng-saved-mark';
        mark.title = 'Commented passage';
        range.surroundContents(mark);
    });
}

// ── Find in document ───────────────────────────────────────────────────────────────────────────────────────

/** Where each match of the search is: page number (PDF; 0 for Word / OCR text) and its order on that page */
type SearchHit = { page: number; index: number };
const NO_HITS: SearchHit[] = [];

/** Start offsets of every non-overlapping match of `needle` in `haystack` */
function occurrences(haystack: string, needle: string): number[] {
    const found: number[] = [];

    if (!needle) {
        return found;
    }

    let at = haystack.indexOf(needle);

    while (at !== -1) {
        found.push(at);
        at = haystack.indexOf(needle, at + needle.length);
    }

    return found;
}

/** The non-empty spans of a PDF.js text layer, in reading order (the same items page.getTextContent() returns) */
function textLayerSpans(layer: HTMLElement): HTMLElement[] {
    return Array.from(layer.querySelectorAll<HTMLElement>('span')).filter(s => !s.classList.contains('markedContent') && (s.textContent || '').trim());
}

/**
 * Marks the spans of a rendered PDF page that hold a search match (compared without case or spaces, like the
 * commented-passage highlights); the `current`-th match on this page is marked as current and returned.
 */
function markPdfSearch(layer: HTMLElement | null, query: string, current: number | null): HTMLElement | null {
    if (!layer) {
        return null;
    }

    const spans = textLayerSpans(layer);
    spans.forEach(s => s.classList.remove('tng-search-hit', 'tng-search-current'));
    const needle = compact(query);

    if (!needle) {
        return null;
    }

    let full = '';
    const ranges: [number, number, HTMLElement][] = [];
    spans.forEach(span => {
        const text = compact(span.textContent || '');
        ranges.push([full.length, full.length + text.length, span]);
        full += text;
    });

    let currentSpan: HTMLElement | null = null;
    occurrences(full, needle).forEach((at, n) => {
        ranges.forEach(([start, end, span]) => {
            if (start < at + needle.length && end > at) {
                span.classList.add('tng-search-hit');

                if (n === current) {
                    span.classList.add('tng-search-current');
                    currentSpan ??= span;
                }
            }
        });
    });

    return currentSpan;
}

/** Removes the search marks from a rendered Word document */
function clearDocxSearch(container: HTMLElement | null): void {
    if (!container) {
        return;
    }

    container.querySelectorAll('mark.tng-search-mark').forEach(mark => mark.replaceWith(document.createTextNode(mark.textContent || '')));
    container.normalize();
}

/** Wraps every match (within one run of text) of a rendered Word document in <mark>; returns the marks in order */
function markDocxSearch(container: HTMLElement | null, query: string): HTMLElement[] {
    clearDocxSearch(container);
    const needle = query.trim().toLowerCase();

    if (!container || !needle) {
        return [];
    }

    const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
    const nodes: Text[] = [];

    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        nodes.push(node as Text);
    }

    const marks: HTMLElement[] = [];
    nodes.forEach(node => {
        // From the end, so earlier offsets of the same text node stay valid while wrapping
        occurrences((node.textContent || '').toLowerCase(), needle).reverse().forEach(at => {
            const range = document.createRange();
            range.setStart(node, at);
            range.setEnd(node, at + needle.length);
            const mark = document.createElement('mark');
            mark.className = 'tng-search-mark';
            range.surroundContents(mark);
            marks.push(mark);
        });
    });

    // Back into reading order
    return marks.sort((a, b) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
}

/** The search as a pattern over OCR text: case-insensitive, any whitespace between words */
function searchPattern(query: string): RegExp | null {
    const words = query.trim().split(/\s+/).filter(Boolean).map(w => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));

    return words.length ? new RegExp(`(${words.join('\\s+')})`, 'gi') : null;
}

/** OCR text with the search matches marked (the current one stands out) */
function withSearchMarks(text: string, query: string, current: number): React.ReactNode {
    const pattern = searchPattern(query);

    if (!pattern) {
        return text;
    }

    let n = -1;

    return text.split(pattern).map((part, i) => {
        if (i % 2 === 0) {
            return <React.Fragment key={i}>{part}</React.Fragment>;
        }

        n++;

        return <mark key={i} data-search-hit={n} className={cn('tng-search-mark', n === current && 'is-current')}>{part}</mark>;
    });
}

/** OCR text with the commented passages marked */
function withHighlights(text: string, quotes: string[]): React.ReactNode {
    const wanted = quotes.map(q => q.trim()).filter(q => q.length >= 3);

    if (wanted.length === 0) {
        return text;
    }

    const escaped = wanted.map(q => q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+'));
    const parts = text.split(new RegExp(`(${escaped.join('|')})`, 'gi'));

    return parts.map((part, i) => (i % 2 === 1
        ? <mark key={i} className="tng-saved-mark" title="Commented passage">{part}</mark>
        : <React.Fragment key={i}>{part}</React.Fragment>));
}

const toolButton = 'inline-flex items-center gap-1.5 rounded-[8px] border border-slate-300 bg-white px-3 py-1.5 text-xs sm:text-[13px] font-semibold text-slate-700 shadow-xs transition-all hover:bg-slate-100 active:scale-[0.98]';

export default function IntegratedDocumentViewer({
    fileUrl,
    pdfUrl,
    ocrText: storedOcrText,
    fileName = 'Document Preview',
    documentId,
    attachmentId = null,
    isConfidential = false,
    selectedText = '',
    onTextSelect,
    onAddAnchoredComment,
    defaultToolbarPosition = 'top',
    className,
    signatureBlocks = [],
    downloadVariant = null,
    revisionId = null,
    jumpToEndKey = 0,
    onOcrText,
    highlights = [],
    onSaveDigitalCopy,
    digitalCopyPages = [],
    changes = null,
    onPageChange,
    findRequest = null,
}: IntegratedDocumentViewerProps) {
    // Edited in the system: the changed places, highlighted (switchable); the file itself is never marked
    const [showChanges, setShowChanges] = useState(true);
    const changeRegions = changes && changes.kind !== 'docx' ? changes.regions ?? [] : [];
    const changedParagraphs = changes?.kind === 'docx' ? changes.paragraphs ?? [] : [];
    const changeCount = changeRegions.length + changedParagraphs.length;
    // Word: the file is shown with paragraph markers so the changed paragraphs can be found
    const docxMarked = changedParagraphs.length > 0;
    // Stable list for the effects below (the prop is a new array on every render)
    const highlightKey = highlights.join('\u0000');
    const highlightList = useMemo(() => (highlightKey ? highlightKey.split('\u0000') : []), [highlightKey]);
    const url = fileUrl ?? pdfUrl ?? null;
    const sourceKind = detectFileKind(url);
    // A photo is shown as a one-page document, with the same tools as a PDF (pages, Text Select, Area OCR); one still
    // waiting for signatures keeps the picture view, with the band below it where they go
    const photoPage = sourceKind === 'image' && signatureBlocks.length === 0;
    const kind: FileKind = photoPage ? 'pdf' : sourceKind;
    const isPdf = kind === 'pdf';
    const canZoom = kind === 'pdf' || kind === 'image' || kind === 'docx';
    // A photo made into a searchable PDF at upload (isPhotoPdf): the URL of the PDF found to be one
    const [convertedPhotoUrl, setConvertedPhotoUrl] = useState<string | null>(null);
    const isConvertedPhoto = isPdf && !photoPage && Boolean(url) && convertedPhotoUrl === url;
    // A photo is signed on a band below the picture (as its signed copy is), never over it; so is a photo-PDF
    const photoBand = useMemo(
        () => ((kind === 'image' || isConvertedPhoto) && signatureBlocks.length > 0 ? photoSignatureBand(signatureBlocks) : null),
        [kind, isConvertedPhoto, signatureBlocks],
    );
    // The photo's one-page PDF (built in the browser, for viewing only), for the photo it was made from
    const [photoPdf, setPhotoPdf] = useState<{ url: string; pdfUrl: string } | null>(null);
    const pdfSource = photoPage ? (photoPdf && photoPdf.url === url ? photoPdf.pdfUrl : null) : url;
    // Text read by "Scan Text" for this file replaces the stored text until the page reloads
    const [scannedText, setScannedText] = useState<{ url: string; text: string } | null>(null);
    const ocrText = scannedText && scannedText.url === url ? scannedText.text : storedOcrText;
    const hasOcrText = Boolean(ocrText && ocrText.trim());

    // File State
    const [numPages, setNumPages] = useState<number>(1);
    const [pageNumber, setPageNumber] = useState<number>(1);
    const [scale, setScale] = useState<number>(DEFAULT_SCALE);
    // Load result is keyed by URL so a stale result (or a cached image firing onLoad early) can never leak across files
    const [loadState, setLoadState] = useState<{ url: string; error: string | null } | null>(null);
    const loadedCurrent = Boolean(url) && loadState?.url === url;
    const isLoading = canZoom && !isConfidential && !loadedCurrent;
    const loadError = loadedCurrent ? loadState!.error : null;
    const markLoaded = (forUrl: string, error: string | null = null) => setLoadState({ url: forUrl, error });
    const [pageTextItems, setPageTextItems] = useState<TextItemBounds[]>([]);
    const [pageViewport, setPageViewPort] = useState<{ width: number; height: number }>({ width: 640, height: 850 });
    // A photo-PDF's signature band below its (last) page, in screen pixels: as wide as the page, scaled with it
    const pdfBandHeight = isPdf && photoBand && pageNumber === numPages ? (pageViewport.width * photoBand.height) / A4.width : 0;

    // Interaction Modes & OCR State
    const [mode, setMode] = useState<'text' | 'area'>('text');
    const [isScanning, setIsScanning] = useState<boolean>(false);
    const [scanProgress, setScanProgress] = useState<string | null>(null);
    const [scanSuccessMessage, setScanSuccessMessage] = useState<string | null>(null);
    const [copiedText, setCopiedText] = useState<boolean>(false);
    const [isExportOpen, setIsExportOpen] = useState<boolean>(false);
    const [toolbarPosition, setToolbarPosition] = useState<'top' | 'bottom'>(defaultToolbarPosition);
    // "OCR Text" shows the extracted text for any file type (images and Word files have no PDF text layer)
    const [viewMode, setViewMode] = useState<'document' | 'text'>('document');
    const [downloadGateOpen, setDownloadGateOpen] = useState<boolean>(false);

    // Active Inline Selection Floating Pill State
    const [activeInlineSelection, setActiveInlineSelection] = useState<{
        text: string;
        x: number;
        y: number;
        width: number;
        /** The pill's furthest left position that still fits on the page */
        maxLeft: number;
    } | null>(null);

    // Area Selection State
    const [isDrawingArea, setIsDrawingArea] = useState<boolean>(false);
    const [areaStart, setAreaStart] = useState<{ x: number; y: number } | null>(null);
    const [selectionBox, setSelectionBox] = useState<{ x: number; y: number; width: number; height: number } | null>(null);
    const [areaOcrResult, setAreaOcrResult] = useState<string | null>(null);
    // Shown on the selection when the area holds no readable text
    const [areaOcrNotice, setAreaOcrNotice] = useState<string | null>(null);
    // Each Area OCR run opens a fresh result dialog
    const [areaOcrRun, setAreaOcrRun] = useState(0);
    // The page the last Area OCR box was read from
    const [areaOcrPage, setAreaOcrPage] = useState(1);
    // The last Area OCR box was on a scan or photo: only then can its text go into the file's digital copy
    const [areaOcrScanned, setAreaOcrScanned] = useState(false);
    const [isAreaScanning, setIsAreaScanning] = useState<boolean>(false);

    // References
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const overlayRef = useRef<HTMLDivElement>(null);
    // The Word file / picture shown (Text Select and Area OCR work over them as over a PDF page)
    const stageRef = useRef<HTMLDivElement>(null);
    const imageRef = useRef<HTMLImageElement>(null);
    // Selectable text over the rendered PDF page (PDF.js text layer); nothing on it is highlighted until commented
    const textLayerRef = useRef<HTMLDivElement>(null);
    const textLayerTaskRef = useRef<{ cancel: () => void } | null>(null);
    const pageBoxRef = useRef<HTMLDivElement>(null);
    const [textLayerVersion, setTextLayerVersion] = useState(0);
    const docxContainerRef = useRef<HTMLDivElement>(null);
    const pdfDocRef = useRef<pdfjsLib.PDFDocumentProxy | null>(null);
    const renderTaskRef = useRef<ReturnType<pdfjsLib.PDFPageProxy['render']> | null>(null);

    // Sync external selectedText
    useEffect(() => {
        if (!selectedText) {
            setActiveInlineSelection(null);
        }
    }, [selectedText]);

    // Reset view state whenever a different file is shown
    useEffect(() => {
        setPageNumber(1);
        setNumPages(1);
        setScale(DEFAULT_SCALE);
        setPageTextItems([]);
        setViewMode('document');
        setSelectionBox(null);
        setActiveInlineSelection(null);
    }, [url]);

    // "Go to signatures": once the file is loaded, show its last page and scroll to the bottom, where the
    // signatures are stamped (Word files: the Signatures table at the end of the document)
    const scrollBoxRef = useRef<HTMLDivElement>(null);
    const pendingJumpRef = useRef(false);
    useEffect(() => {
        if (jumpToEndKey > 0) {
            pendingJumpRef.current = true;
        }
    }, [jumpToEndKey]);
    useEffect(() => {
        if (!pendingJumpRef.current || !loadedCurrent) {
            return;
        }

        if (isPdf && pageNumber !== numPages) {
            setPageNumber(numPages);

            return;
        }

        pendingJumpRef.current = false;
        setViewMode('document');
        // Give the page a moment to render before scrolling: Word files to their "Signatures" table (a Word page
        // is drawn at full height, so its foot can be blank), PDFs and images to the foot of the last page
        const timer = setTimeout(() => {
            const box = scrollBoxRef.current;

            if (!box) {
                return;
            }

            const heading = kind === 'docx'
                ? Array.from(docxContainerRef.current?.querySelectorAll('p') ?? []).reverse().find((el) => el.textContent?.trim() === 'Signatures')
                : undefined;
            const top = heading
                ? heading.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop - 24
                : box.scrollHeight;
            box.scrollTo({ top, behavior: 'smooth' });
        }, 600);

        return () => clearTimeout(timer);
    }, [jumpToEndKey, loadedCurrent, isPdf, kind, pageNumber, numPages]);


    // A photo becomes a one-page PDF to show (the stored file is not changed)
    useEffect(() => {
        if (!photoPage || !url || isConfidential) {
            return;
        }

        let cancelled = false;
        let made: string | null = null;
        (async () => {
            try {
                const res = await fetch(url);

                if (!res.ok) {
                    throw new Error(res.status === 404 ? 'The image is missing from storage.' : `The image could not be downloaded (HTTP ${res.status}).`);
                }

                const { photoPagePdf } = await import('@/lib/photo-page');
                const bytes = await photoPagePdf(await res.blob());

                if (cancelled) {
                    return;
                }

                made = URL.createObjectURL(new Blob([bytes as BlobPart], { type: 'application/pdf' }));
                setPhotoPdf({ url, pdfUrl: made });
            } catch (err: any) {
                if (!cancelled) {
                    console.warn('Photo preview notice:', err);
                    markLoaded(url, err?.message?.startsWith('The image') ? err.message : 'The image is missing from storage or could not be loaded.');
                }
            }
        })();

        return () => {
            cancelled = true;

            if (made) {
                URL.revokeObjectURL(made);
            }
        };
    }, [photoPage, url, isConfidential]);

    // Load PDF Document
    useEffect(() => {
        if (!isPdf || !url || !pdfSource || isConfidential) {
            return;
        }

        let isMounted = true;
        const loadingTask = pdfjsLib.getDocument({
            url: pdfSource,
            cMapUrl: `${PDFJS_ASSETS}/cmaps/`,
            cMapPacked: true,
            standardFontDataUrl: `${PDFJS_ASSETS}/standard_fonts/`,
        });

        loadingTask.promise
            .then((pdf) => {
                if (!isMounted) {
                    return;
                }

                pdfDocRef.current = pdf;
                setNumPages(pdf.numPages);
                markLoaded(url);

                if (!photoPage) {
                    isPhotoPdf(pdf)
                        .then((yes) => isMounted && setConvertedPhotoUrl(yes ? url : null))
                        .catch(() => isMounted && setConvertedPhotoUrl(null));
                }
            })
            .catch((err: any) => {
                if (!isMounted) {
                    return;
                }

                console.warn('PDF.js load notice:', err);
                markLoaded(url, err?.status === 404 || err?.name === 'MissingPDFException'
                    ? 'The file is missing from storage.'
                    : photoPage ? 'The image could not be shown in the browser.' : 'The PDF could not be opened in the browser.');
            });

        return () => {
            isMounted = false;
            pdfDocRef.current = null;
            loadingTask.destroy();
        };
    }, [isPdf, url, pdfSource, photoPage, isConfidential]);

    // Render DOCX files to HTML in the browser (docx-preview is loaded only when needed)
    useEffect(() => {
        if (kind !== 'docx' || !url || isConfidential) {
            return;
        }

        let cancelled = false;
        (async () => {
            try {
                const res = await fetch(url);

                if (!res.ok) {
                    throw new Error(res.status === 404 ? 'The file is missing from storage.' : `The file could not be downloaded (HTTP ${res.status}).`);
                }

                let blob = await res.blob();

                // Edited in the system: paragraph markers let the changed paragraphs be highlighted
                if (docxMarked) {
                    const { markedDocx } = await import('@/lib/docx-edit');
                    blob = (await markedDocx(await blob.arrayBuffer())).blob;
                }

                const { renderAsync } = await import('docx-preview');

                if (cancelled || !docxContainerRef.current) {
                    return;
                }

                docxContainerRef.current.innerHTML = '';
                await renderAsync(blob, docxContainerRef.current, undefined, {
                    inWrapper: true,
                    breakPages: true,
                    ignoreLastRenderedPageBreak: true,
                });

                if (!cancelled) {
                    // Each page of the Word file is its own section: the page buttons move between them
                    setNumPages(Math.max(1, docxContainerRef.current?.querySelectorAll('section.docx').length ?? 1));
                    markLoaded(url);
                }
            } catch (err: any) {
                if (cancelled) {
                    return;
                }

                console.warn('DOCX preview notice:', err);
                markLoaded(url, err?.message?.startsWith('The file') ? err.message : 'This Word document could not be displayed.');
            }
        })();

        return () => {
            cancelled = true;
        };
    }, [kind, url, isConfidential, docxMarked]);

    // Word: the paragraphs changed in the system are highlighted (with what they said before, on hover)
    const changedKey = changedParagraphs.map((p) => p.index).join(',');
    useEffect(() => {
        const container = docxContainerRef.current;

        if (kind !== 'docx' || !container || !loadedCurrent) {
            return;
        }

        container.querySelectorAll('.tng-changed').forEach((el) => {
            el.classList.remove('tng-changed');
            el.removeAttribute('title');
        });

        if (!showChanges) {
            return;
        }

        changedParagraphs.forEach((change) => {
            const paragraph = container.querySelector(`#tngp_${change.index}`)?.closest('p');

            if (paragraph) {
                paragraph.classList.add('tng-changed');
                paragraph.setAttribute('title', `Changed. Before: ${change.before || '(empty)'}`);
            }
        });
    // changedParagraphs is read through changedKey
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [kind, loadedCurrent, showChanges, changedKey]);

    // Render Page to Canvas
    const renderPage = useCallback(async () => {
        if (!pdfDocRef.current || !canvasRef.current) {
            return;
        }

        try {
            // A new zoom/page cancels the in-flight render (one canvas cannot host two renders)
            renderTaskRef.current?.cancel();

            const page = await pdfDocRef.current.getPage(pageNumber);
            const viewport = page.getViewport({ scale });
            setPageViewPort({ width: viewport.width, height: viewport.height });

            const canvas = canvasRef.current;

            if (!canvas) {
                return;
            }

            // Handle High-DPI screens for crisp typography
            const dpr = window.devicePixelRatio || 1;
            canvas.width = Math.floor(viewport.width * dpr);
            canvas.height = Math.floor(viewport.height * dpr);
            canvas.style.width = `${Math.floor(viewport.width)}px`;
            canvas.style.height = `${Math.floor(viewport.height)}px`;

            const renderTask = page.render({
                canvas,
                viewport,
                transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined,
            });
            renderTaskRef.current = renderTask;
            await renderTask.promise;

            // Extract text items with bounding coordinates
            const textContent = await page.getTextContent();
            const items: TextItemBounds[] = [];

            textContent.items.forEach((item: any, idx: number) => {
                if (!item.str || item.str.trim() === '' || !item.transform) {
                    return;
                }

                // PDF.js transform: [scaleX, skewY, skewX, scaleY, transX, transY]
                const tx = item.transform[4];
                const ty = item.transform[5];
                const [vx, vy] = viewport.convertToViewportPoint(tx, ty);

                const itemWidth = Math.max(item.width * scale, 12);
                const itemHeight = Math.max(Math.abs(item.transform[3] || item.height || 12) * scale, 12);

                items.push({
                    id: `text-${pageNumber}-${idx}`,
                    str: item.str,
                    x: vx,
                    y: vy - itemHeight,
                    width: itemWidth,
                    height: itemHeight,
                });
            });

            setPageTextItems(items);

            // Invisible, selectable text over the page: the viewer drags over the words they want to comment on
            // (scanned pages have no text layer: use Area OCR or the OCR Text view)
            const layer = textLayerRef.current;

            if (layer) {
                textLayerTaskRef.current?.cancel();
                layer.replaceChildren();
                layer.style.setProperty('--total-scale-factor', String(scale));
                const textLayer = new pdfjsLib.TextLayer({ textContentSource: textContent, container: layer, viewport });
                textLayerTaskRef.current = textLayer;
                await textLayer.render();
                setTextLayerVersion(v => v + 1);
            }
        } catch (err: any) {
            if (err?.name === 'RenderingCancelledException' || err?.name === 'AbortException') {
                return;
            }

            console.error('Error rendering PDF page:', err);
        }
    }, [pageNumber, scale]);

    // Commented passages stay highlighted on the page (PDF), in the Word view and in the OCR text
    useEffect(() => {
        markSavedHighlights(textLayerRef.current, highlightList);
    }, [highlightList, textLayerVersion]);
    useEffect(() => {
        if (kind === 'docx' && loadedCurrent) {
            markDocxHighlights(docxContainerRef.current, highlightList);
        }
    }, [highlightList, kind, loadedCurrent]);

    useEffect(() => {
        if (isPdf && !isLoading && !loadError && pdfDocRef.current) {
            renderPage();
        }
    }, [isPdf, isLoading, loadError, pageNumber, scale, renderPage]);

    // ── Find in document: every page of a PDF, a Word file, or the OCR text (photos have no text layer) ──────────
    const [searchOpen, setSearchOpen] = useState(false);
    const [searchQuery, setSearchQuery] = useState('');
    // Matches belong to the search they were found for (file, view and words), so old counts never show
    const [searchResult, setSearchResult] = useState<{ key: string; hits: SearchHit[] } | null>(null);
    const [searchCurrent, setSearchCurrent] = useState(0);
    // Bumped on every move to a match, so "next" with a single match still brings it back into view
    const [searchJump, setSearchJump] = useState(0);
    const searchInputRef = useRef<HTMLInputElement>(null);
    // Each PDF page's text is read once per file (compared without case or spaces)
    const pageTextCacheRef = useRef<{ url: string | null; pages: Map<number, string> }>({ url: null, pages: new Map() });
    const docxMarksRef = useRef<HTMLElement[]>([]);
    // A passage opened from a comment that knows its page: the search starts at the match on that page
    const preferPageRef = useRef<number | null>(null);
    // (a photo shown as a page has no text layer: its text is the OCR text)
    const searchTarget: 'pdf' | 'docx' | 'ocr' | null = viewMode === 'text' || sourceKind === 'image'
        ? (hasOcrText ? 'ocr' : null)
        : kind === 'pdf' ? 'pdf' : kind === 'docx' ? 'docx' : null;
    const activeQuery = searchOpen ? searchQuery.trim() : '';
    const searchKey = `${searchTarget}|${url}|${activeQuery}`;
    const searchHits = activeQuery && searchTarget && searchResult?.key === searchKey ? searchResult.hits : NO_HITS;
    const searching = Boolean(activeQuery && searchTarget && searchResult?.key !== searchKey);
    const currentHit = searchHits[searchCurrent] ?? null;

    /** Scrolls the document stage (not the whole page) so the element is in the middle */
    const scrollIntoBox = (el: Element | null) => {
        const box = scrollBoxRef.current;

        if (!el || !box) {
            return;
        }

        const top = el.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop - box.clientHeight / 2;
        box.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
    };

    // Find every match (shortly after typing stops)
    useEffect(() => {
        if (!activeQuery || !searchTarget || (searchTarget !== 'ocr' && !loadedCurrent)) {
            if (kind === 'docx') {
                clearDocxSearch(docxContainerRef.current);
                docxMarksRef.current = [];
            }

            return;
        }

        let cancelled = false;
        const key = searchKey;
        const timer = setTimeout(async () => {
            const hits: SearchHit[] = [];

            if (searchTarget === 'pdf' && pdfDocRef.current) {
                if (pageTextCacheRef.current.url !== url) {
                    pageTextCacheRef.current = { url, pages: new Map() };
                }

                const cache = pageTextCacheRef.current.pages;
                const needle = compact(activeQuery);

                for (let p = 1; p <= numPages && !cancelled; p++) {
                    if (!cache.has(p)) {
                        const page = await pdfDocRef.current.getPage(p);
                        const content = await page.getTextContent();
                        cache.set(p, content.items.map((item: any) => (item.str && item.str.trim() ? compact(item.str) : '')).join(''));
                    }

                    occurrences(cache.get(p) || '', needle).forEach((_, index) => hits.push({ page: p, index }));
                }
            } else if (searchTarget === 'docx') {
                docxMarksRef.current = markDocxSearch(docxContainerRef.current, activeQuery);
                docxMarksRef.current.forEach((_, index) => hits.push({ page: 0, index }));
            } else if (searchTarget === 'ocr') {
                const pattern = searchPattern(activeQuery);
                const count = pattern ? ((ocrText || '').match(pattern)?.length ?? 0) : 0;

                for (let index = 0; index < count; index++) {
                    hits.push({ page: 0, index });
                }
            }

            if (cancelled) {
                return;
            }

            // A comment that knows its page starts at the match on that page
            const preferred = preferPageRef.current;
            preferPageRef.current = null;
            const first = preferred ? Math.max(0, hits.findIndex(h => h.page === preferred)) : 0;

            setSearchResult({ key, hits });
            setSearchCurrent(first);
            setSearchJump(j => j + 1);

            // PDF: open the page of the first match (the person can still page through freely afterwards)
            if (searchTarget === 'pdf' && hits.length > 0) {
                setPageNumber(hits[first].page);
            }

            // A photo's matches are in its OCR text: show that view
            if (searchTarget === 'ocr' && hits.length > 0) {
                setViewMode('text');
            }
        }, 250);

        return () => {
            cancelled = true;
            clearTimeout(timer);
        };
    }, [activeQuery, searchTarget, searchKey, url, loadedCurrent, numPages, ocrText, kind]);

    // PDF: mark the matches on the shown page; scroll to the current one
    useEffect(() => {
        const current = searchTarget === 'pdf' && currentHit && currentHit.page === pageNumber ? currentHit.index : null;
        const span = markPdfSearch(textLayerRef.current, searchTarget === 'pdf' ? activeQuery : '', current);

        if (span) {
            scrollIntoBox(span);
        }
    // scrollIntoBox only reads refs
     
    }, [searchTarget, activeQuery, currentHit, pageNumber, textLayerVersion, searchJump]);

    // Word file / OCR text: the current match stands out and is scrolled into view
    useEffect(() => {
        if (searchTarget === 'docx') {
            docxMarksRef.current.forEach((mark, i) => mark.classList.toggle('is-current', i === searchCurrent));
            scrollIntoBox(docxMarksRef.current[searchCurrent] ?? null);
        } else if (searchTarget === 'ocr' && searchHits.length > 0) {
            const box = scrollBoxRef.current;
            setTimeout(() => scrollIntoBox(box?.querySelector(`mark[data-search-hit="${searchCurrent}"]`) ?? null), 50);
        }
     
    }, [searchTarget, searchCurrent, searchHits, searchJump]);

    const goToMatch = (step: 1 | -1) => {
        if (searchHits.length === 0) {
            return;
        }

        const next = (searchCurrent + step + searchHits.length) % searchHits.length;
        setSearchCurrent(next);
        setSearchJump(j => j + 1);

        // PDF: open the page of that match
        if (searchTarget === 'pdf') {
            setPageNumber(searchHits[next].page);
        }
    };
    // "Show in the document" (an anchored comment): once this file is open, go to its page and find the passage
    const pendingFindRef = useRef<typeof findRequest>(null);
    useEffect(() => {
        pendingFindRef.current = findRequest;
    }, [findRequest]);
    useEffect(() => {
        const request = pendingFindRef.current;

        if (!request || !loadedCurrent) {
            return;
        }

        pendingFindRef.current = null;

        if (request.page && isPdf && request.page <= numPages) {
            preferPageRef.current = request.page;
            setPageNumber(request.page);
        }

        if (request.text.trim()) {
            setSearchOpen(true);
            setSearchQuery(request.text.trim().slice(0, 120));
        }
    }, [findRequest?.nonce, loadedCurrent, url, isPdf, numPages]);

    // The page shown (a new anchored comment remembers it)
    useEffect(() => {
        // 0: a Word file or photo has no page numbers here
        onPageChange?.(isPdf ? pageNumber : 0);
    // onPageChange is a state setter of the page
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [pageNumber, isPdf]);

    const openSearch = () => {
        setSearchOpen(true);
        setTimeout(() => searchInputRef.current?.select(), 0);
    };
    const closeSearch = (from?: Element | null) => {
        setSearchOpen(false);
        setSearchQuery('');
        // Focus stays in the viewer (not the page), so Ctrl+F opens this search again
        from?.closest<HTMLElement>('[data-document-viewer]')?.focus({ preventScroll: true });
    };
    // Find is on every PDF, Word file and picture (a picture is searched in its text once Scan Text has read it)
    const canSearch = canZoom || hasOcrText;
    const searchStatus = !searchTarget
        ? 'Use Scan Text first to search this file'
        : searching
            ? 'Searching…'
            : !activeQuery
                ? ''
                : searchHits.length === 0
                    ? 'No matches'
                    : `${searchCurrent + 1} of ${searchHits.length}${searchTarget === 'pdf' && currentHit ? ` · page ${currentHit.page}` : ''}`;

    // Scan Text: real OCR of the shown file (PDF text layer, Tesseract for scans / photos, Word paragraphs)
    const handleScanText = async () => {
        if (!url || isScanning) {
            return;
        }

        setIsScanning(true);
        setScanProgress('Reading document...');
        setScanSuccessMessage(null);
        setActiveInlineSelection(null);

        try {
            const text = (await extractTextFromUrl(url, setScanProgress)).trim();
            setScannedText({ url, text });

            if (!text) {
                setScanSuccessMessage('OCR finished, but no readable text was found in this file.');
            } else {
                const words = text.split(/\s+/).filter(Boolean).length;
                setScanSuccessMessage(`OCR complete: ${words.toLocaleString()} words read from the document.`);
                onOcrText?.(text);

                if (!(isPdf && pageTextItems.length > 0)) {
                    // Photos, scans and Word files have no PDF text layer: show the text that was read
                    setViewMode('text');
                }
            }
        } catch (err: any) {
            setScanSuccessMessage(`OCR could not read this file: ${err?.message || 'unknown error'}`);
        } finally {
            setIsScanning(false);
            setScanProgress(null);
            setTimeout(() => setScanSuccessMessage(null), 6000);
        }
    };

    // The file's text for Copy / Export: the text read by OCR, else the Word file's own text, else the PDF page's text
    const documentText = (): string => {
        if (ocrText && ocrText.trim()) {
            return ocrText;
        }

        if (kind === 'docx') {
            return (docxContainerRef.current?.innerText ?? '').trim();
        }

        return pageTextItems.map(i => i.str).join(' ');
    };
    const hasDocumentText = hasOcrText || (isPdf && pageTextItems.length > 0) || (kind === 'docx' && loadedCurrent && !loadError);
    const canCopy = hasDocumentText || Boolean(activeInlineSelection) || Boolean(selectedText);

    // Copy Handler: Copies selected text if available, otherwise copies all recognized OCR text
    const handleCopyAction = () => {
        const textToCopy = activeInlineSelection?.text || selectedText || documentText();

        if (!textToCopy) {
            return;
        }

        navigator.clipboard.writeText(textToCopy);
        setCopiedText(true);
        setTimeout(() => setCopiedText(false), 2000);
    };

    // Export Handlers
    const handleExportTxt = () => {
        const textToExport = documentText() || 'No OCR text available.';
        const blob = new Blob([textToExport], { type: 'text/plain;charset=utf-8' });
        const blobUrl = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = blobUrl;
        link.download = `${fileName.replace(/[^a-z0-9]/gi, '_')}_OCR.txt`;
        link.click();
        URL.revokeObjectURL(blobUrl);
        setIsExportOpen(false);
        logExportAction('ocr_txt');
    };

    const handleExportJson = () => {
        const text = documentText();
        const words = text.split(/\s+/).filter(Boolean);
        const data = {
            documentTitle: fileName,
            documentId: documentId || null,
            pageCount: numPages,
            currentPage: pageNumber,
            extractedText: text,
            wordCount: words.length,
            recognizedRegionsCount: pageTextItems.length,
            exportedAt: new Date().toISOString(),
        };
        const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
        const blobUrl = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = blobUrl;
        link.download = `${fileName.replace(/[^a-z0-9]/gi, '_')}_OCR.json`;
        link.click();
        URL.revokeObjectURL(blobUrl);
        setIsExportOpen(false);
        logExportAction('ocr_json');
    };

    // The audit trail records the export; the server words the entry (nothing is written as typed in the browser)
    const logExportAction = (event: 'ocr_txt' | 'ocr_json' | 'ocr_docx') => {
        if (!documentId) {
            return;
        }

        void fetch(`/documents/${documentId}/log-action`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...csrfHeaders() },
            credentials: 'same-origin',
            body: JSON.stringify({ event }),
        }).catch(() => undefined);
    };

    // Text the viewer highlighted by dragging over the page: offer Copy / Comment right above it
    const handlePageTextSelection = () => {
        if (mode !== 'text') {
            return;
        }

        const selection = window.getSelection();
        const text = selection?.toString().replace(/\s+/g, ' ').trim() || '';
        const box = pageBoxRef.current;

        if (!selection || !text || !box || selection.rangeCount === 0 || !textLayerRef.current?.contains(selection.anchorNode)) {
            return;
        }

        const rect = selection.getRangeAt(0).getBoundingClientRect();
        const origin = box.getBoundingClientRect();
        setActiveInlineSelection({ text, x: rect.left - origin.left, y: rect.top - origin.top, width: rect.width, maxLeft: origin.width - 260 });
        onTextSelect?.(text);
    };

    // Word file: the same Copy / Comment pill over the text the viewer highlighted
    const handleDocxTextSelection = () => {
        if (mode !== 'text') {
            return;
        }

        const selection = window.getSelection();
        const text = selection?.toString().replace(/\s+/g, ' ').trim() || '';
        const box = stageRef.current;

        if (!selection || !text || !box || selection.rangeCount === 0 || !docxContainerRef.current?.contains(selection.anchorNode)) {
            return;
        }

        const rect = selection.getRangeAt(0).getBoundingClientRect();
        const origin = box.getBoundingClientRect();
        setActiveInlineSelection({ text, x: rect.left - origin.left, y: rect.top - origin.top, width: rect.width, maxLeft: origin.width - 260 });
        onTextSelect?.(text);
    };

    // Word file: its pages are sections one under the other; the page buttons scroll to one, scrolling updates the number
    const docxSections = () => Array.from(docxContainerRef.current?.querySelectorAll<HTMLElement>('section.docx') ?? []);
    const trackDocxPage = () => {
        const box = scrollBoxRef.current;

        if (!box || kind !== 'docx' || viewMode !== 'document') {
            return;
        }

        const line = box.getBoundingClientRect().top + box.clientHeight / 3;
        let current = 1;
        docxSections().forEach((section, i) => {
            if (section.getBoundingClientRect().top <= line) {
                current = i + 1;
            }
        });

        if (current !== pageNumber) {
            setPageNumber(current);
        }
    };
    const goToPage = (target: number) => {
        const next = Math.min(numPages, Math.max(1, target));

        if (kind === 'docx') {
            const section = docxSections()[next - 1];
            const box = scrollBoxRef.current;

            if (section && box) {
                box.scrollTo({ top: section.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop - 12, behavior: 'smooth' });
            }
        }

        setPageNumber(next);
    };

    // Word file, Area OCR: the file's own words inside the box, plus OCR of any picture in it (a pasted scan), top to bottom
    const readDocxArea = async (box: ClientBox): Promise<string> => {
        const container = docxContainerRef.current;

        if (!container) {
            return '';
        }

        const pieces = wordsInBox(container, box);
        const pictures = Array.from(container.querySelectorAll('img'))
            .map((img) => {
                const r = img.getBoundingClientRect();

                return { canvas: cropPicture(img, box), top: Math.max(r.top, box.top), left: Math.max(r.left, box.left) };
            })
            .filter((p): p is { canvas: HTMLCanvasElement; top: number; left: number } => p.canvas !== null);

        for (const picture of pictures) {
            try {
                const text = (await readPictureArea(picture.canvas)).trim();

                if (text) {
                    pieces.push({ top: picture.top, left: picture.left, text });
                }
            } finally {
                picture.canvas.width = 0;
                picture.canvas.height = 0;
            }
        }

        return pieces
            .sort((a, b) => (Math.abs(a.top - b.top) < 4 ? a.left - b.left : a.top - b.top))
            .map((p) => p.text)
            .join('\n\n');
    };

    // Area Selection Mouse Handlers
    const handleOverlayMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
        if (mode !== 'area') {
            return;
        }

        const rect = overlayRef.current?.getBoundingClientRect();

        if (!rect) {
            return;
        }

        const startX = e.clientX - rect.left;
        const startY = e.clientY - rect.top;

        setIsDrawingArea(true);
        setAreaStart({ x: startX, y: startY });
        setSelectionBox(null);
        setAreaOcrResult(null);
        setAreaOcrNotice(null);
        setActiveInlineSelection(null);
    };

    const handleOverlayMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
        if (!isDrawingArea || !areaStart) {
            return;
        }

        const rect = overlayRef.current?.getBoundingClientRect();

        if (!rect) {
            return;
        }

        const currentX = e.clientX - rect.left;
        const currentY = e.clientY - rect.top;

        const x = Math.min(areaStart.x, currentX);
        const y = Math.min(areaStart.y, currentY);
        const width = Math.abs(currentX - areaStart.x);
        const height = Math.abs(currentY - areaStart.y);

        setSelectionBox({ x, y, width, height });
    };

    const handleOverlayMouseUp = () => {
        if (!isDrawingArea) {
            return;
        }

        setIsDrawingArea(false);

        if (selectionBox && (selectionBox.width < 15 || selectionBox.height < 15)) {
            setSelectionBox(null);
        }
    };

    // Area OCR: the box drawn on the page is read from the file itself at up to 300 dpi (not from the screen), cleaned,
    // its curved lines straightened, and shown as paragraphs to correct, copy or download (see readPdfArea). A Word
    // file gives its own words (and OCR of pictures in it); a photo is read from the picture at its full resolution.
    // Only text from a scan or photo can be saved to the file's digital copy: typed files are already digital.
    const handleRunOcrOnArea = async () => {
        if (!selectionBox || (isPdf && !pdfDocRef.current)) {
            return;
        }

        setIsAreaScanning(true);
        setAreaOcrNotice(null);
        let extracted = '';
        let scanned = false;
        // The page the box was drawn on (kept for "Save to document", even if the page changes while reading)
        let scannedPage = pageNumber;

        try {
            if (isPdf && pdfDocRef.current) {
                const page = await pdfDocRef.current.getPage(scannedPage);
                const viewport = page.getViewport({ scale });
                const [ax, ay] = viewport.convertToPdfPoint(selectionBox.x, selectionBox.y);
                const [bx, by] = viewport.convertToPdfPoint(selectionBox.x + selectionBox.width, selectionBox.y + selectionBox.height);
                extracted = await readPdfArea(page, {
                    x0: Math.min(ax, bx), y0: Math.min(ay, by), x1: Math.max(ax, bx), y1: Math.max(ay, by),
                });
                scanned = photoPage || await pageHasPicture(page);
            } else {
                const origin = overlayRef.current?.getBoundingClientRect();

                if (origin) {
                    const box: ClientBox = {
                        left: origin.left + selectionBox.x,
                        top: origin.top + selectionBox.y,
                        right: origin.left + selectionBox.x + selectionBox.width,
                        bottom: origin.top + selectionBox.y + selectionBox.height,
                    };

                    if (kind === 'docx') {
                        const index = docxSections().findIndex((s) => s.getBoundingClientRect().bottom >= box.top);
                        scannedPage = index >= 0 ? index + 1 : pageNumber;
                        extracted = await readDocxArea(box);
                    } else if (kind === 'image' && imageRef.current) {
                        scannedPage = 1;
                        scanned = true;
                        const canvas = cropPicture(imageRef.current, box);

                        if (canvas) {
                            try {
                                extracted = await readPictureArea(canvas);
                            } finally {
                                canvas.width = 0;
                                canvas.height = 0;
                            }
                        }
                    }
                }
            }
        } catch (err) {
            console.error('Area OCR failed:', err);
        }

        setIsAreaScanning(false);

        if (!extracted.trim()) {
            setAreaOcrNotice('No readable text in the selected area.');

            return;
        }

        setAreaOcrRun((run) => run + 1);
        setAreaOcrPage(scannedPage);
        setAreaOcrScanned(scanned);
        setAreaOcrResult(extracted);
        onTextSelect?.(extracted);
    };

    // DOM Native Text Selection Handler
    const handleNativeTextSelection = () => {
        const selection = window.getSelection();

        if (selection && selection.toString().trim().length > 0) {
            const text = selection.toString().trim();

            if (onTextSelect) {
                onTextSelect(text);
            }
        }
    };

    // Confidentiality Shield
    if (isConfidential) {
        return (
            <div className={cn("flex flex-col items-center justify-center rounded-[8px] border border-slate-200 bg-slate-50 p-12 text-center h-[480px]", className)}>
                <div className="rounded-full bg-red-100 p-5 mb-4">
                    <Lock className="h-8 w-8 text-red-600" />
                </div>
                <h3 className="text-lg font-bold text-slate-800 mb-2">Confidential Document</h3>
                <p className="text-[14px] text-slate-500 max-w-md mx-auto leading-relaxed">
                    The contents of this document are restricted. You can route it, but only authorized personnel can view the file.
                </p>
            </div>
        );
    }

    // Downloading the original is password-gated (ExportPasswordModal → /documents/{id}/export); without a
    // document id (e.g. a standalone preview) there is nothing to verify against, so no download is offered
    const canDownload = Boolean(url && documentId);
    const fileActions = canDownload ? (
        <button type="button" onClick={() => setDownloadGateOpen(true)} className={toolButton} title="Password required">
            <Download className="h-3.5 w-3.5 text-slate-500" />
            <span>Download</span>
        </button>
    ) : null;

    // Shown instead of the file when there is nothing the browser can display
    const renderFallback = (title: string, message: string) => (
        <div className="w-full max-w-3xl self-start rounded-[8px] border border-slate-200 bg-white p-6 sm:p-8 shadow-sm">
            <div className="flex items-start gap-3">
                <FileX className="h-5 w-5 shrink-0 text-slate-400 mt-0.5" />
                <div className="flex-1">
                    <h3 className="text-[15px] font-semibold text-slate-900">{title}</h3>
                    <p className="text-[13px] text-slate-500 mt-0.5">{message}</p>
                    {fileActions && <div className="mt-4 flex flex-wrap gap-2">{fileActions}</div>}
                </div>
            </div>
            {ocrText && (
                <div className="mt-6 border-t border-slate-200 pt-5">
                    <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-400 mb-2">Extracted Text</p>
                    <div
                        className="max-h-[420px] overflow-y-auto tng-scrollbar text-[14px] text-slate-700 leading-relaxed whitespace-pre-wrap select-text"
                        onMouseUp={handleNativeTextSelection}
                    >
                        {ocrText}
                    </div>
                </div>
            )}
        </div>
    );

    const zoomPercent = Math.round((scale / DEFAULT_SCALE) * 100);

    const segmentButton = (active: boolean) => cn(
        "flex items-center gap-1.5 px-2.5 py-1 rounded-[5px] text-[13px] font-medium transition-all",
        active ? "bg-[var(--tng-blue-600)] text-white shadow-2xs" : "text-slate-600 hover:bg-slate-100"
    );
    const showDocumentTools = viewMode === 'document';
    const hasFileStage = canZoom;

    const renderInlineToolbar = () => (
        <div className={cn(
            "flex flex-wrap items-center justify-between gap-3 bg-slate-50 px-4 py-2.5 shrink-0 z-20",
            toolbarPosition === 'top' ? "border-b border-slate-200" : "border-t border-slate-200 order-last"
        )}>
            {/* Left Controls: View, Page Navigation, Zoom & Selection Mode */}
            <div className="flex flex-wrap items-center gap-2">
                {hasFileStage && (
                    <div className="flex items-center bg-white border border-slate-200 rounded-[6px] shadow-2xs p-0.5">
                        <button type="button" onClick={() => setViewMode('document')} className={segmentButton(viewMode === 'document')} title="Show the original file">
                            Document
                        </button>
                        <button type="button" onClick={() => setViewMode('text')} className={segmentButton(viewMode === 'text')} title="Show the text extracted by OCR">
                            OCR Text
                        </button>
                    </div>
                )}

                {hasFileStage && showDocumentTools && (
                    <div className="flex items-center bg-white border border-slate-200 rounded-[6px] shadow-2xs px-1 py-0.5">
                        <button
                            type="button"
                            onClick={() => goToPage(pageNumber - 1)}
                            disabled={pageNumber <= 1}
                            className="p-1 rounded-[4px] text-slate-500 hover:text-slate-900 hover:bg-slate-100 disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
                            title="Previous Page"
                        >
                            <ChevronLeft className="h-4 w-4" />
                        </button>
                        <span className="text-[13px] font-medium text-slate-700 px-2 select-none">
                            {pageNumber} <span className="text-slate-400">/</span> {numPages}
                        </span>
                        <button
                            type="button"
                            onClick={() => goToPage(pageNumber + 1)}
                            disabled={pageNumber >= numPages}
                            className="p-1 rounded-[4px] text-slate-500 hover:text-slate-900 hover:bg-slate-100 disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
                            title="Next Page"
                        >
                            <ChevronRight className="h-4 w-4" />
                        </button>
                    </div>
                )}

                {hasFileStage && showDocumentTools && (
                    <div className="flex items-center bg-white border border-slate-200 rounded-[6px] shadow-2xs px-1 py-0.5">
                        <button
                            type="button"
                            onClick={() => setScale(s => Math.max(0.6, Number((s - 0.15).toFixed(2))))}
                            className="p-1 rounded-[4px] text-slate-500 hover:text-slate-900 hover:bg-slate-100 transition-colors"
                            title="Zoom Out"
                        >
                            <ZoomOut className="h-4 w-4" />
                        </button>
                        <button
                            type="button"
                            onClick={() => setScale(DEFAULT_SCALE)}
                            className="text-[12px] font-medium text-slate-600 px-1.5 w-12 text-center hover:text-slate-900"
                            title="Fit Document"
                        >
                            {zoomPercent}%
                        </button>
                        <button
                            type="button"
                            onClick={() => setScale(s => Math.min(2.5, Number((s + 0.15).toFixed(2))))}
                            className="p-1 rounded-[4px] text-slate-500 hover:text-slate-900 hover:bg-slate-100 transition-colors"
                            title="Zoom In"
                        >
                            <ZoomIn className="h-4 w-4" />
                        </button>
                    </div>
                )}

                {hasFileStage && showDocumentTools && (
                    <div className="flex items-center bg-white border border-slate-200 rounded-[6px] shadow-2xs p-0.5">
                        <button
                            type="button"
                            onClick={() => {
                                setMode('text');
                                setSelectionBox(null);
                                setAreaOcrResult(null);
                            }}
                            className={segmentButton(mode === 'text')}
                            title="Drag over the text you want, then Copy or Comment"
                        >
                            <MousePointer className="h-3.5 w-3.5" />
                            <span className="hidden md:inline">Text Select</span>
                        </button>
                        <button
                            type="button"
                            onClick={() => {
                                setMode('area');
                                setActiveInlineSelection(null);
                            }}
                            className={segmentButton(mode === 'area')}
                            title="Drag a box to extract text from an area"
                        >
                            <Crop className="h-3.5 w-3.5" />
                            <span className="hidden md:inline">Area OCR</span>
                        </button>
                    </div>
                )}
            </div>

            {/* Right Actions: Find, Scan Text, Copy, Export, Open / Download, Dock */}
            <div className="flex flex-wrap items-center gap-2">
                {changeCount > 0 && (
                    <button
                        type="button"
                        onClick={() => setShowChanges((v) => !v)}
                        className={cn(toolButton, showChanges && 'border-amber-400 bg-amber-50 text-amber-800')}
                        title="Highlight what was changed in this correction (downloads and prints are never highlighted)"
                        aria-pressed={showChanges}
                    >
                        <Highlighter className="h-3.5 w-3.5" />
                        <span>Changes ({changeCount})</span>
                    </button>
                )}

                {canSearch && (
                    <button
                        type="button"
                        onClick={(e) => (searchOpen ? closeSearch(e.currentTarget) : openSearch())}
                        className={cn(toolButton, searchOpen && 'border-[var(--tng-blue-600)] text-[var(--tng-blue-700)]')}
                        title="Find words in the document (Ctrl+F)"
                        aria-pressed={searchOpen}
                    >
                        <Search className="h-3.5 w-3.5 text-slate-500" />
                        <span>Find</span>
                    </button>
                )}

                {hasFileStage && (
                    <button
                        type="button"
                        onClick={handleScanText}
                        disabled={isScanning || isLoading || Boolean(loadError)}
                        className="inline-flex items-center gap-1.5 rounded-[8px] bg-[var(--tng-blue-600)] px-3 py-1.5 text-xs sm:text-[13px] font-semibold text-white shadow-xs transition-all hover:bg-[var(--tng-blue-700)] active:scale-[0.98] disabled:opacity-60"
                        title="Run OCR scan on this document"
                    >
                        {isScanning ? <RefreshCw className="h-3.5 w-3.5 animate-spin" /> : <ScanText className="h-3.5 w-3.5" />}
                        <span>{isScanning ? 'Scanning...' : 'Scan Text'}</span>
                    </button>
                )}

                {(hasFileStage || hasOcrText) && (
                    <button
                        type="button"
                        onClick={handleCopyAction}
                        disabled={!canCopy}
                        className={cn(toolButton, "disabled:cursor-not-allowed disabled:opacity-50 disabled:active:scale-100")}
                        title={activeInlineSelection ? `Copy selected: "${activeInlineSelection.text}"` : canCopy ? "Copy the document text" : "Use Scan Text first to copy this file's text"}
                    >
                        {copiedText ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5 text-slate-500" />}
                        <span className={copiedText ? 'text-emerald-700' : undefined}>{copiedText ? 'Copied' : 'Copy'}</span>
                    </button>
                )}

                {(hasFileStage || hasOcrText || canDownload) && (
                    <div className="relative">
                        <button
                            type="button"
                            onClick={() => setIsExportOpen(!isExportOpen)}
                            className={toolButton}
                            title="Export recognized text or download the original file"
                        >
                            <FileDown className="h-3.5 w-3.5 text-slate-500" />
                            <span>Export</span>
                            <ChevronDown className="h-3.5 w-3.5 text-slate-400" />
                        </button>

                        {isExportOpen && (
                            <>
                                <div className="fixed inset-0 z-40" onClick={() => setIsExportOpen(false)} />
                                <div className="absolute right-0 top-full mt-1.5 z-50 w-56 rounded-[8px] border border-slate-200 bg-white p-1.5 shadow-xl text-[14px]">
                                    {(hasFileStage || hasOcrText) && (
                                        <>
                                            <button
                                                type="button"
                                                onClick={handleExportTxt}
                                                disabled={!hasDocumentText}
                                                title={hasDocumentText ? undefined : "Use Scan Text first to export this file's text"}
                                                className="flex w-full items-center gap-2.5 rounded-[6px] px-3 py-2 text-left text-slate-700 hover:bg-slate-100 transition-colors font-medium text-[13px] disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-transparent"
                                            >
                                                <FileText className="h-4 w-4 text-slate-500" />
                                                Export as Text (.txt)
                                            </button>
                                            <button
                                                type="button"
                                                onClick={handleExportJson}
                                                disabled={!hasDocumentText}
                                                title={hasDocumentText ? undefined : "Use Scan Text first to export this file's text"}
                                                className="flex w-full items-center gap-2.5 rounded-[6px] px-3 py-2 text-left text-slate-700 hover:bg-slate-100 transition-colors font-medium text-[13px] disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-transparent"
                                            >
                                                <FileDown className="h-4 w-4 text-slate-500" />
                                                Export as JSON (.json)
                                            </button>
                                        </>
                                    )}
                                    {canDownload && (
                                        <button
                                            type="button"
                                            onClick={() => {
                                                setIsExportOpen(false);
                                                setDownloadGateOpen(true);
                                            }}
                                            className="flex w-full items-center gap-2.5 rounded-[6px] px-3 py-2 text-left text-slate-700 hover:bg-slate-100 transition-colors font-medium text-[13px]"
                                        >
                                            <Download className="h-4 w-4 text-slate-500" />
                                            Download Original File (password)
                                        </button>
                                    )}
                                </div>
                            </>
                        )}
                    </div>
                )}

                {hasFileStage && fileActions}

                <button
                    type="button"
                    onClick={() => setToolbarPosition(p => p === 'top' ? 'bottom' : 'top')}
                    className="p-1.5 rounded-[6px] text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors"
                    title={toolbarPosition === 'top' ? "Dock toolbar to bottom" : "Dock toolbar to top"}
                >
                    {toolbarPosition === 'top' ? <PanelBottom className="h-4 w-4" /> : <PanelTop className="h-4 w-4" />}
                </button>
            </div>
        </div>
    );

    // Area OCR selection (and the Copy / Comment pill above selected text): over the PDF page, the Word file or the picture
    const renderAreaOverlay = () => (
        <div
            ref={overlayRef}
            className={cn(
                "absolute inset-0 z-10",
                mode === 'area' ? "cursor-crosshair" : "pointer-events-none"
            )}
            onMouseDown={handleOverlayMouseDown}
            onMouseMove={handleOverlayMouseMove}
            onMouseUp={handleOverlayMouseUp}
            onMouseLeave={handleOverlayMouseUp}
        >
            {/* Scanning Laser Animation Beam */}
            {isScanning && (
                <div
                    className="absolute inset-x-0 h-1 bg-gradient-to-r from-transparent via-blue-500 to-transparent shadow-[0_0_18px_rgba(59,130,246,0.95)] z-30 pointer-events-none"
                    style={{
                        animation: 'scanLaser 1.5s cubic-bezier(0.4, 0, 0.2, 1) infinite',
                    }}
                />
            )}

            {/* Floating Contextual Action Pill (Anchored directly over/under selected text) */}
            {activeInlineSelection && (
                <div
                    style={{
                        left: `${Math.max(10, Math.min(activeInlineSelection.x, activeInlineSelection.maxLeft))}px`,
                        top: `${Math.max(10, activeInlineSelection.y - 42)}px`,
                    }}
                    className="pointer-events-auto absolute z-30 flex items-center gap-1.5 bg-slate-900/95 text-white rounded-[8px] p-1.5 shadow-2xl whitespace-nowrap text-[13px]"
                    onMouseDown={(e) => e.stopPropagation()}
                    onMouseUp={(e) => e.stopPropagation()}
                >
                    <span className="max-w-[140px] truncate pl-1.5 pr-2 border-r border-slate-700 text-amber-300 font-semibold text-[12px]">
                        {activeInlineSelection.text}
                    </span>

                    <button
                        type="button"
                        onClick={() => {
                            navigator.clipboard.writeText(activeInlineSelection.text);
                            setCopiedText(true);
                            setTimeout(() => setCopiedText(false), 2000);
                        }}
                        className="flex items-center gap-1 rounded-[6px] px-2 py-1 text-[12px] font-medium hover:bg-slate-800 text-slate-200 transition-colors"
                        title="Copy selected text"
                    >
                        {copiedText ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
                        <span>{copiedText ? 'Copied' : 'Copy'}</span>
                    </button>

                    {onAddAnchoredComment && (
                        <button
                            type="button"
                            onClick={() => {
                                onAddAnchoredComment(activeInlineSelection.text);
                            }}
                            className="flex items-center gap-1 rounded-[6px] px-2.5 py-1 text-[12px] font-medium bg-[var(--tng-blue-600)] hover:bg-[var(--tng-blue-700)] text-white transition-colors"
                            title="Comment on this text"
                        >
                            <MessageSquareQuote className="h-3 w-3" />
                            <span>Comment</span>
                        </button>
                    )}

                    <button
                        type="button"
                        onClick={() => {
                            setActiveInlineSelection(null);

                            if (onTextSelect) {
                                onTextSelect('');
                            }
                        }}
                        className="p-1 rounded-[4px] hover:bg-slate-800 text-slate-400 hover:text-white transition-colors"
                        title="Dismiss"
                    >
                        <X className="h-3.5 w-3.5" />
                    </button>
                </div>
            )}

            {/* Active Marquee Selection Box */}
            {selectionBox && (
                <div
                    style={{
                        left: `${selectionBox.x}px`,
                        top: `${selectionBox.y}px`,
                        width: `${selectionBox.width}px`,
                        height: `${selectionBox.height}px`,
                    }}
                    className={cn(
                        "absolute border-2 border-dashed border-[var(--tng-blue-600)] bg-[var(--tng-blue-600)]/15 rounded-[6px] pointer-events-auto shadow-md z-20",
                        isAreaScanning && "animate-pulse"
                    )}
                >
                    <div
                        className="absolute -top-10 left-0 flex items-center gap-1.5 bg-slate-900/95 text-white rounded-[8px] p-1 shadow-xl z-30 whitespace-nowrap text-[12px]"
                        onMouseDown={(e) => e.stopPropagation()}
                    >
                        <button
                            type="button"
                            onClick={handleRunOcrOnArea}
                            disabled={isAreaScanning}
                            className="flex items-center gap-1.5 rounded-[6px] px-2.5 py-1 bg-[var(--tng-blue-600)] hover:bg-[var(--tng-blue-700)] text-white font-medium transition-colors"
                        >
                            {isAreaScanning ? <RefreshCw className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
                            <span>{isAreaScanning ? 'Reading…' : 'Run OCR'}</span>
                        </button>

                        {areaOcrNotice && !isAreaScanning && <span className="px-1.5 text-amber-300">{areaOcrNotice}</span>}

                        <button
                            type="button"
                            onClick={() => {
                                setSelectionBox(null);
                                setAreaOcrResult(null);
                                setAreaOcrNotice(null);
                            }}
                            className="p-1 rounded-[4px] hover:bg-slate-800 text-slate-400 hover:text-white"
                            title="Dismiss selection"
                        >
                            <X className="h-3.5 w-3.5" />
                        </button>
                    </div>
                </div>
            )}
        </div>
    );

    // Extracted OCR text as a readable page; selecting text feeds anchored comments
    // (nothing read yet: the view stays, with Scan Text to read the file)
    const renderOcrTextPage = () => (
        <div className="w-full max-w-3xl self-start rounded-[4px] border border-slate-300 bg-white p-8 shadow-xl">
            {hasOcrText ? (
                <>
                    <p className="mb-4 border-b border-slate-200 pb-3 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                        OCR Extracted Text — select text to comment on it
                    </p>
                    <div
                        className="text-[14px] text-slate-800 leading-relaxed whitespace-pre-wrap select-text"
                        onMouseUp={handleNativeTextSelection}
                    >
                        {searchTarget === 'ocr' && activeQuery
                            ? withSearchMarks(ocrText || '', activeQuery, searchCurrent)
                            : withHighlights(ocrText || '', highlightList)}
                    </div>
                </>
            ) : (
                <div className="flex flex-col items-center gap-3 py-16 text-center">
                    <ScanText className="h-8 w-8 text-slate-300" />
                    <p className="text-[14px] font-medium text-slate-600">No text read from this file yet</p>
                    <button
                        type="button"
                        onClick={handleScanText}
                        disabled={isScanning || isLoading || Boolean(loadError)}
                        className="inline-flex items-center gap-1.5 rounded-[8px] bg-[var(--tng-blue-600)] px-3 py-1.5 text-[13px] font-semibold text-white shadow-xs transition-all hover:bg-[var(--tng-blue-700)] active:scale-[0.98] disabled:opacity-60"
                    >
                        {isScanning ? <RefreshCw className="h-3.5 w-3.5 animate-spin" /> : <ScanText className="h-3.5 w-3.5" />}
                        <span>{isScanning ? 'Scanning...' : 'Scan Text'}</span>
                    </button>
                </div>
            )}
        </div>
    );

    const showFile = !isLoading && !loadError;

    return (
        <div
            className={cn("flex flex-col w-full rounded-[8px] border border-slate-200 bg-white overflow-hidden outline-none", className)}
            // Ctrl+F / Cmd+F inside the viewer searches the document (instead of the browser's find on the page)
            data-document-viewer
            tabIndex={-1}
            onKeyDown={(e) => {
                if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f' && canSearch) {
                    e.preventDefault();
                    openSearch();
                }
            }}
        >
            {(canZoom || hasOcrText) && renderInlineToolbar()}

            {/* Find in document */}
            {searchOpen && (
                <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 bg-white px-4 py-2 shrink-0" role="search">
                    <div className="relative min-w-[200px] max-w-md flex-1">
                        <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                        <input
                            ref={searchInputRef}
                            value={searchQuery}
                            onChange={(e) => setSearchQuery(e.target.value)}
                            onKeyDown={(e) => {
                                if (e.key === 'Enter') {
                                    e.preventDefault();
                                    goToMatch(e.shiftKey ? -1 : 1);
                                } else if (e.key === 'Escape') {
                                    e.preventDefault();
                                    closeSearch(e.currentTarget);
                                }
                            }}
                            placeholder="Find in document"
                            aria-label="Find in document"
                            className="h-8 w-full rounded-md border border-slate-200 bg-white pl-8 pr-2 text-[13px] text-slate-800 outline-none placeholder:text-slate-400 focus:border-[var(--tng-blue-600)] focus:ring-2 focus:ring-[var(--tng-blue-600)]/15"
                        />
                    </div>
                    <span className="min-w-[96px] text-[12px] text-slate-500 tabular-nums" aria-live="polite">{searchStatus}</span>
                    <div className="flex items-center gap-1">
                        <button type="button" onClick={() => goToMatch(-1)} disabled={searchHits.length === 0} className="rounded-md p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-800 disabled:opacity-30" title="Previous match (Shift+Enter)" aria-label="Previous match">
                            <ChevronUp className="h-4 w-4" />
                        </button>
                        <button type="button" onClick={() => goToMatch(1)} disabled={searchHits.length === 0} className="rounded-md p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-800 disabled:opacity-30" title="Next match (Enter)" aria-label="Next match">
                            <ChevronDown className="h-4 w-4" />
                        </button>
                        <button type="button" onClick={(e) => closeSearch(e.currentTarget)} className="rounded-md p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700" title="Close (Esc)" aria-label="Close search">
                            <X className="h-4 w-4" />
                        </button>
                    </div>
                </div>
            )}

            {/* OCR progress (scanned pages and photos take a few seconds each) */}
            {isScanning && scanProgress && (
                <div className="flex items-center gap-2 bg-blue-50 border-b border-blue-200 px-4 py-2 text-[13px] font-medium text-blue-800 shrink-0">
                    <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                    <span>{scanProgress}</span>
                </div>
            )}

            {/* Scan Success Banner */}
            {scanSuccessMessage && (
                <div className="flex items-center justify-between bg-emerald-50 border-b border-emerald-200 px-4 py-2 text-[13px] font-medium text-emerald-800 shrink-0">
                    <span>{scanSuccessMessage}</span>
                    <button
                        type="button"
                        onClick={() => setScanSuccessMessage(null)}
                        className="text-emerald-600 hover:text-emerald-800 p-0.5"
                    >
                        <X className="h-3.5 w-3.5" />
                    </button>
                </div>
            )}

            {/* Document Stage (centred, but a page wider than it starts at the left and scrolls, never cut off) */}
            <div ref={scrollBoxRef} onScroll={kind === 'docx' ? trackDocxPage : undefined} className={cn("relative flex-1 bg-slate-100 overflow-auto flex justify-center-safe p-4 sm:p-6 max-h-[780px] tng-scrollbar", canZoom && "min-h-[520px]")}>
                {isLoading && viewMode === 'document' && (
                    <div className="flex flex-col items-center justify-center space-y-3 py-24 text-slate-500">
                        <RefreshCw className="h-7 w-7 animate-spin text-[var(--tng-blue-600)]" />
                        <p className="text-[14px] font-medium">Loading document...</p>
                    </div>
                )}

                {kind === 'none' && renderFallback('No file attached', 'This record has no uploaded file.')}

                {kind === 'unsupported' && renderFallback(
                    'Preview not available',
                    'This file type cannot be shown in the browser. Open or download it to view the original.'
                )}

                {!isLoading && loadError && viewMode === 'document' && renderFallback('This file could not be displayed', loadError)}

                {viewMode === 'text' && renderOcrTextPage()}

                {/* Image */}
                {kind === 'image' && url && !loadError && (
                    <div className={cn('w-full self-start', (!showFile || viewMode === 'text') && 'hidden')}>
                        <div ref={stageRef} className="relative mx-auto rounded-[4px] shadow-xl" style={{ width: `${zoomPercent}%`, maxWidth: 'none' }}>
                            <div className="relative">
                                <img
                                    ref={imageRef}
                                    src={url}
                                    alt={fileName}
                                    onLoad={() => markLoaded(url)}
                                    onError={() => markLoaded(url, 'The image is missing from storage or could not be loaded.')}
                                    className={cn('block w-full bg-white rounded-[4px] border border-slate-300', photoBand && 'rounded-b-none')}
                                />
                                {showChanges && changeRegions.map((r, i) => (
                                    <div
                                        key={`change-${i}`}
                                        className="tng-change-box pointer-events-none absolute"
                                        style={{ left: `${r.x * 100}%`, top: `${r.y * 100}%`, width: `${r.w * 100}%`, height: `${r.h * 100}%` }}
                                        title="Changed in the correction"
                                    />
                                ))}
                            </div>
                            {/* The page extended below the picture, where the signatures go (as in the signed copy) */}
                            {photoBand && (
                                <div
                                    className="relative w-full rounded-b-[4px] border border-t-0 border-slate-300 bg-white"
                                    style={{ aspectRatio: `${A4.width} / ${photoBand.height}` }}
                                >
                                    <SignatureStampLayer blocks={photoBand.blocks} />
                                </div>
                            )}
                            {renderAreaOverlay()}
                        </div>
                    </div>
                )}

                {/* Word document (rendered by docx-preview); as wide as its pages (a page wider than the viewer scrolls), so
                    Area OCR reaches every part of it */}
                {kind === 'docx' && (
                    <div ref={stageRef} className={cn('relative w-max min-w-full shrink-0 self-start', (!showFile || viewMode === 'text') && 'hidden')}>
                        <div
                            ref={docxContainerRef}
                            style={{ zoom: scale / DEFAULT_SCALE }}
                            className={cn('tng-docx', mode === 'text' ? 'select-text' : 'select-none')}
                            onMouseUp={handleDocxTextSelection}
                        />
                        {renderAreaOverlay()}
                    </div>
                )}

                {/* PDF: Canvas + OCR overlay */}
                {isPdf && showFile && (
                    <div
                        ref={pageBoxRef}
                        className={cn("relative bg-white shadow-xl rounded-[4px] border border-slate-300 transition-all self-start", pdfBandHeight > 0 && "rounded-b-none", viewMode === 'text' && "hidden")}
                        style={{
                            width: pageViewport.width ? `${pageViewport.width}px` : 'auto',
                            height: pageViewport.height ? `${pageViewport.height}px` : 'auto',
                            minHeight: '400px',
                            // Room for the photo-PDF's signature band, which hangs below the page
                            marginBottom: pdfBandHeight > 0 ? `${pdfBandHeight}px` : undefined,
                        }}
                        onMouseUp={handlePageTextSelection}
                    >
                        <canvas ref={canvasRef} className="block select-none" />

                        {/* Edited in the system: what changed on this page (shown here only, never in the file) */}
                        {showChanges && changeRegions.filter((r) => r.page === pageNumber).map((r, i) => (
                            <div
                                key={`change-${i}`}
                                className="tng-change-box pointer-events-none absolute z-[5]"
                                style={{ left: `${r.x * 100}%`, top: `${r.y * 100}%`, width: `${r.w * 100}%`, height: `${r.h * 100}%` }}
                                title="Changed in the correction"
                            />
                        ))}

                        {/* Invisible, selectable text of the page: drag over it to highlight what to copy or comment on */}
                        <div
                            ref={textLayerRef}
                            className={cn('textLayer tng-text-layer', mode === 'area' && 'pointer-events-none')}
                            style={{ ['--scale-round-x' as string]: '1px', ['--scale-round-y' as string]: '1px' }}
                        />

                        {renderAreaOverlay()}

                        {/* Signature block on the last page, sized to the rendered page (the container may be taller: min-height) */}
                        {signatureBlocks.length > 0 && pageNumber === numPages && !photoBand && (
                            <div className="pointer-events-none absolute left-0 top-0 z-30" style={{ width: `${pageViewport.width}px`, height: `${pageViewport.height}px` }}>
                                <SignatureStampLayer blocks={signatureBlocks} />
                            </div>
                        )}

                        {/* A photo-PDF: the page extended below the picture, where the signatures go (as in the signed copy) */}
                        {pdfBandHeight > 0 && photoBand && (
                            <div
                                className="pointer-events-none absolute rounded-b-[4px] border border-t-0 border-slate-300 bg-white shadow-xl"
                                style={{ left: '-1px', top: 'calc(100% + 1px)', width: `${pageViewport.width}px`, height: `${pdfBandHeight}px` }}
                            >
                                <SignatureStampLayer blocks={photoBand.blocks} />
                            </div>
                        )}
                    </div>
                )}
            </div>

            <style>{`
                @keyframes scanLaser {
                    0% { top: 0%; opacity: 0.8; }
                    50% { opacity: 1; }
                    100% { top: 100%; opacity: 0.8; }
                }
                .tng-docx .docx-wrapper { background: transparent; padding: 0; }
                .tng-docx .docx-wrapper > section.docx { margin: 0 auto 16px; box-shadow: 0 10px 25px -5px rgba(0,0,0,0.15); border: 1px solid rgb(203 213 225); }

                /* PDF.js text layer (from pdfjs-dist/web/pdf_viewer.css): transparent text over the page, selectable */
                .tng-text-layer {
                    position: absolute; inset: 0; overflow: clip; opacity: 1; line-height: 1; text-align: initial;
                    letter-spacing: normal; word-spacing: normal; text-size-adjust: none; forced-color-adjust: none;
                    transform-origin: 0 0; caret-color: CanvasText; z-index: 5;
                    --min-font-size: 1;
                    --text-scale-factor: calc(var(--total-scale-factor) * var(--min-font-size));
                    --min-font-size-inv: calc(1 / var(--min-font-size));
                }
                .tng-text-layer span, .tng-text-layer br {
                    color: transparent; position: absolute; white-space: pre; cursor: text; transform-origin: 0% 0%; user-select: text;
                }
                .tng-text-layer > :not(.markedContent), .tng-text-layer .markedContent span:not(.markedContent) {
                    z-index: 1; --font-height: 0; font-size: calc(var(--text-scale-factor) * var(--font-height));
                    --scale-x: 1; --rotate: 0deg;
                    transform: rotate(var(--rotate)) scaleX(var(--scale-x)) scale(var(--min-font-size-inv));
                }
                .tng-text-layer .markedContent { display: contents; }
                .tng-text-layer ::selection { background: rgba(0, 102, 204, 0.3); color: transparent; }
                .tng-text-layer br::selection { background: transparent; }
                .tng-text-layer .endOfContent { display: block; position: absolute; inset: 100% 0 0; z-index: 0; cursor: default; user-select: none; }

                /* Passages someone commented on */
                .tng-text-layer span.tng-saved-highlight { background: rgba(250, 204, 21, 0.38); border-radius: 2px; }
                /* Edited in the system: the changed places (on screen only) */
                .tng-change-box { background: rgba(34, 197, 94, 0.16); outline: 2px solid rgba(22, 163, 74, 0.75); border-radius: 2px; }
                .tng-docx p.tng-changed { background: rgba(34, 197, 94, 0.16); box-shadow: -4px 0 0 rgba(22, 163, 74, 0.8); }
                mark.tng-saved-mark { background: rgba(250, 204, 21, 0.45); color: inherit; border-radius: 2px; padding: 0 1px; }

                /* Find in document: every match, and the current one */
                .tng-text-layer span.tng-search-hit { background: rgba(251, 146, 60, 0.35); border-radius: 2px; }
                .tng-text-layer span.tng-search-current { background: rgba(234, 88, 12, 0.55); }
                mark.tng-search-mark { background: rgba(251, 146, 60, 0.4); color: inherit; border-radius: 2px; padding: 0 1px; }
                mark.tng-search-mark.is-current { background: rgba(234, 88, 12, 0.6); outline: 2px solid rgba(234, 88, 12, 0.35); }
            `}</style>

            <AreaTextModal
                key={areaOcrRun}
                text={areaOcrResult}
                fileName={fileName}
                pageNumber={areaOcrPage}
                pageSaved={digitalCopyPages.includes(areaOcrPage)}
                onClose={() => setAreaOcrResult(null)}
                onComment={onAddAnchoredComment ? (text) => {
                    setAreaOcrResult(null);
                    onAddAnchoredComment(text);
                } : undefined}
                onDownloaded={() => logExportAction('ocr_docx')}
                onSaveToDocument={onSaveDigitalCopy && areaOcrScanned ? (text, mode) => onSaveDigitalCopy(areaOcrPage, text, mode) : undefined}
            />

            {canDownload && (
                <ExportPasswordModal
                    isOpen={downloadGateOpen}
                    onClose={() => setDownloadGateOpen(false)}
                    documentId={documentId!}
                    attachmentId={attachmentId}
                    variant={downloadVariant}
                    revisionId={revisionId}
                    identifier={fileName}
                    onSuccess={(msg) => {
                        setScanSuccessMessage(msg);
                        setTimeout(() => setScanSuccessMessage(null), 4500);
                    }}
                />
            )}
        </div>
    );
}
