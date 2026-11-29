/**
 * Turns what OCR (or a PDF's own text layer) read into readable paragraphs: the lines of one paragraph joined into
 * one, a blank line between paragraphs, and lines OCR was unsure of (photo edges, stains, shadows) left out.
 */

/** Lines OCR reads below this confidence are noise (edges of the photo, stains), not text */
const MIN_LINE_CONFIDENCE = 50;

type OcrLine = { text: string; confidence: number };
type OcrParagraph = { lines: OcrLine[] };
type OcrBlock = { paragraphs: OcrParagraph[] };

/** One paragraph from its lines: a word broken with a hyphen at the end of a line is joined without a space */
export function joinLines(lines: string[]): string {
    let paragraph = '';

    for (const raw of lines) {
        const line = raw.replace(/\s+/g, ' ').trim();

        if (!line) {
            continue;
        }

        if (!paragraph) {
            paragraph = line;
        } else if (/\p{L}-$/u.test(paragraph) && /^\p{Ll}/u.test(line)) {
            paragraph += line;
        } else {
            paragraph += ` ${line}`;
        }
    }

    return paragraph;
}

/** Paragraphs from Tesseract's blocks (blocks → paragraphs → lines), unsure lines dropped */
export function paragraphsFromOcr(blocks: OcrBlock[] | null | undefined, fallbackText = ''): string {
    if (!blocks?.length) {
        return fallbackText.trim();
    }

    const paragraphs = blocks
        .flatMap((block) => block.paragraphs ?? [])
        .map((paragraph) => joinLines((paragraph.lines ?? [])
            .filter((line) => line.confidence >= MIN_LINE_CONFIDENCE && /\p{L}{2,}/u.test(line.text))
            .map((line) => line.text)))
        .filter(Boolean);

    return paragraphs.join('\n\n');
}

/** A piece of a PDF text layer, in PDF user space (y grows upwards; x / y is the start of its baseline) */
export type PdfTextPiece = { str: string; x: number; y: number; height: number };

/** Paragraphs from the pieces of a PDF text layer: grouped into lines by height, lines into paragraphs by spacing */
export function paragraphsFromTextLayer(pieces: PdfTextPiece[]): string {
    const sorted = pieces.filter((p) => p.str.trim()).sort((a, b) => b.y - a.y || a.x - b.x);
    const lines: { y: number; height: number; parts: PdfTextPiece[] }[] = [];

    for (const piece of sorted) {
        const line = lines[lines.length - 1];

        if (line && Math.abs(line.y - piece.y) <= Math.max(2, Math.min(line.height, piece.height) * 0.5)) {
            line.parts.push(piece);
        } else {
            lines.push({ y: piece.y, height: piece.height || 10, parts: [piece] });
        }
    }

    const texts = lines.map((line) => line.parts.sort((a, b) => a.x - b.x).map((p) => p.str).join(' ').replace(/\s+/g, ' ').trim());
    const gaps = lines.slice(1).map((line, i) => lines[i].y - line.y).filter((gap) => gap > 0).sort((a, b) => a - b);
    const usual = gaps.length ? gaps[Math.floor(gaps.length / 2)] : 0;
    const paragraphs: string[][] = [];

    lines.forEach((line, i) => {
        const gap = i > 0 ? lines[i - 1].y - line.y : 0;

        if (i === 0 || (usual > 0 && gap > usual * 1.5)) {
            paragraphs.push([]);
        }

        paragraphs[paragraphs.length - 1].push(texts[i]);
    });

    return paragraphs.map(joinLines).filter(Boolean).join('\n\n');
}
