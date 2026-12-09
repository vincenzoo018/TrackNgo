/**
 * "Edit text" in a PDF (DocumentEditor): the page's text is grouped into lines the person clicks and types into in
 * place. Each line keeps its own look: position, baseline, size, bold / italic and font family (read from the font
 * embedded in the PDF), and the ink and paper colours under it. The edit is then drawn exactly there (pdf-edit.ts),
 * so the page keeps its format instead of a box of differently sized text.
 *
 * Only the words that changed are redrawn (cutFor): the start of the line stays as it is on the page, and the end of
 * it is moved over as it is (its pixels), so a bold label, a blue link or the letters of a scan beside the change keep
 * their exact look. The new words take the look of the words they replace.
 */
import * as pdfjsLib from '@/lib/pdfjs';

export type PdfLine = {
    key: string;
    text: string;
    /** Box covering the line's letters (fractions of the page, from its top-left corner) */
    x: number;
    y: number;
    w: number;
    h: number;
    /** Where the text starts and the line it sits on */
    left: number;
    baseline: number;
    /** Font size as a fraction of the page height */
    size: number;
    /** Room for longer text: up to the next text on the same line or the page margin (fraction of the page width) */
    maxW: number;
    /** CSS font-family list: the PDF's own family first, then a generic one */
    family: string;
    bold: boolean;
    italic: boolean;
    /** OCR text over a scanned page */
    scan?: boolean;
    /** A scanned line: the baseline of its ink, where new words are written (baseline stays OCR's, to find the line) */
    drawBaseline?: number;
    /**
     * How far the line falls per pixel to the right (a scan that is not quite straight; 0 for a straight line). Then
     * $baseline and the box are where the line starts ($left), and the rest of it follows the slope.
     */
    slope: number;
    /** Where each letter of the text starts, then where the last one ends (fractions of the page width) */
    chars: number[];
    /** The look of each letter (index into looks) */
    charLook: number[];
    looks: FontLook[];
};

export type FontLook = {
    family: string;
    bold: boolean;
    italic: boolean;
    /** OCR text over a scanned page: its size is taken from the ink on the page (fitToInk) */
    scan?: boolean;
};

/** The CSS / canvas font of a look at a size in pixels */
export const fontCss = (look: { family: string; bold?: boolean; italic?: boolean }, px: number) =>
    `${look.italic ? 'italic ' : ''}${look.bold ? 'bold ' : ''}${px}px ${look.family}`;

/** The part of a line an edit redraws */
export type LineCut = {
    /** Letters of the old text that change: [start, end) */
    start: number;
    end: number;
    /** Where the new words go, where the kept end of the line starts on the page, and where the line ends */
    from: number;
    oldTo: number;
    to: number;
    /**
     * Where covering starts and copying the kept end starts: inside the spaces next to the change, so no sliver of a
     * neighbouring letter is covered or copied when a letter's position is off by a pixel
     */
    coverFrom: number;
    copyFrom: number;
    /** The new words */
    middle: string;
    /** The look of the words they replace */
    look: FontLook;
};

type Fragment = { str: string; x: number; right: number; baseline: number; px: number; font: string; slope: number };

const GENERIC = new Set(['serif', 'sans-serif', 'monospace']);
/** Names PDF writers use for fonts every computer has under another name */
const ALIASES: Record<string, string> = {
    Helvetica: 'Arial',
    Arial: 'Arial',
    Times: 'Times New Roman',
    'Times Roman': 'Times New Roman',
    'Times New Roman': 'Times New Roman',
    Courier: 'Courier New',
};

/**
 * The names stored in an OpenType font's "name" table (pdf.js keeps the PDF's font name there): the family, and all
 * of its names together (the style, "Bold", is often only in the subfamily, full or PostScript name)
 */
function namesInFontData(data: Uint8Array | undefined | null): { family: string; all: string } | null {
    if (!data || data.length < 12) {
        return null;
    }

    try {
        const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
        const tables = view.getUint16(4);

        for (let i = 0; i < tables; i++) {
            const record = 12 + i * 16;

            if (String.fromCharCode(data[record], data[record + 1], data[record + 2], data[record + 3]) !== 'name') {
                continue;
            }

            const offset = view.getUint32(record + 8);
            const count = view.getUint16(offset + 2);
            const strings = offset + view.getUint16(offset + 4);
            const found: Record<number, string> = {};

            for (let r = 0; r < count; r++) {
                const at = offset + 6 + r * 12;
                const platform = view.getUint16(at);
                const nameId = view.getUint16(at + 6);
                const length = view.getUint16(at + 8);
                const start = strings + view.getUint16(at + 10);

                if (![1, 2, 4, 6].includes(nameId) || found[nameId]) {
                    continue;
                }

                let value = '';

                if (platform === 0 || platform === 3) {
                    for (let k = 0; k + 1 < length; k += 2) {
                        value += String.fromCharCode(view.getUint16(start + k));
                    }
                } else {
                    for (let k = 0; k < length; k++) {
                        value += String.fromCharCode(data[start + k]);
                    }
                }

                found[nameId] = value.trim();
            }

            const family = found[1] || found[6] || found[4];

            return family ? { family, all: [found[1], found[2], found[4], found[6]].filter(Boolean).join(' ') } : null;
        }
    } catch {
        // A font file we cannot read: the generic family is used
    }

    return null;
}

/** "ABCDEF+TimesNewRomanPS-BoldMT" → "Times New Roman" (null: nothing usable) */
export function familyFromFontName(raw: string | null): string | null {
    if (!raw) {
        return null;
    }

    let name = raw.replace(/^[A-Z]{6}\+/, '').split(/[-,]/)[0].replace(/(PS)?MT$/, '').replace(/PS$/, '').trim();

    if (!name || /^(unknown|glyphless|g_d\d)/i.test(name) || /^(symbol|zapf|wingding)/i.test(name)) {
        return null;
    }

    if (!name.includes(' ')) {
        name = name.replace(/([a-z])([A-Z])/g, '$1 $2');
    }

    return ALIASES[name] ?? name;
}

/** How a pdf.js font looks: its family (with a generic fallback), bold and italic */
export function fontLook(font: any, style: any): FontLook {
    const names = namesInFontData(font?.data);
    const raw = names?.family ?? null;
    // The invisible text OCR puts over a scanned page ("GlyphLessFont") says nothing about the letters on the scan:
    // a plain sans font reads best there, sized from the ink on the page (fitToInk)
    const scan = /glyphless/i.test(names?.all ?? '');
    const generic = scan ? 'sans-serif'
        : GENERIC.has(font?.fallbackName) ? font.fallbackName : GENERIC.has(style?.fontFamily) ? style.fontFamily : 'sans-serif';
    const family = familyFromFontName(raw);
    const styleName = (names?.all ?? '').replace(/(^|\s)[A-Z]{6}\+/g, '$1');

    return {
        scan,
        family: family ? `"${family}", ${generic}` : generic,
        bold: Boolean(font?.bold || font?.black) || /bold|black|heavy|semibold|demibold/i.test(styleName),
        italic: Boolean(font?.italic) || /italic|oblique/i.test(styleName),
    };
}

const median = (values: number[]) => {
    const sorted = [...values].sort((a, b) => a - b);

    return sorted[Math.floor(sorted.length / 2)] ?? 0;
};

/**
 * The page's text as lines: pieces on the same baseline, in reading order, split where a wide gap (a table column,
 * a tab stop) or a different text size starts another piece. Turned or vertical text is left out.
 */
export function linesFromText(content: any, viewport: any, look: (fontName: string) => FontLook): PdfLine[] {
    const width = viewport.width;
    const height = viewport.height;
    const fragments: Fragment[] = [];

    for (const item of content.items ?? []) {
        if (typeof item.str !== 'string' || item.str === '') {
            continue;
        }

        const tx = pdfjsLib.Util.transform(viewport.transform, item.transform);
        const px = Math.hypot(tx[2], tx[3]);
        // OCR writes the words of a slightly tilted scan tilted too (up to about 4 degrees is kept)
        const tilt = look(item.fontName).scan ? 0.07 : 0.02;

        if (px < 2 || tx[0] <= 0 || Math.abs(tx[1]) > Math.abs(tx[0]) * tilt || Math.abs(tx[2]) > px * tilt) {
            continue;
        }

        fragments.push({ str: item.str, x: tx[4], right: tx[4] + item.width * viewport.scale, baseline: tx[5], px, font: item.fontName, slope: tx[1] / tx[0] });
    }

    // Rows: pieces chained left to right, each on the baseline of the one before it (within a third of the text size),
    // so the slightly sloping lines of a scan that is not quite straight stay whole
    fragments.sort((a, b) => a.x - b.x || a.baseline - b.baseline);
    const rows: Fragment[][] = [];

    for (const fragment of fragments) {
        let best: Fragment[] | null = null;
        let bestDiff = Infinity;

        for (const row of rows) {
            const last = row[row.length - 1];
            const diff = Math.abs(last.baseline + last.slope * (fragment.x - last.x) - fragment.baseline);

            if (diff <= Math.min(last.px, fragment.px) * 0.3 && diff < bestDiff) {
                best = row;
                bestDiff = diff;
            }
        }

        if (best) {
            best.push(fragment);
        } else {
            rows.push([fragment]);
        }
    }

    rows.sort((a, b) => a[0].baseline - b[0].baseline);

    const lines: PdfLine[] = [];
    const measurer = document.createElement('canvas').getContext('2d');

    rows.forEach((row) => {
        row.sort((a, b) => a.x - b.x);
        const pieces: Fragment[][] = [];

        row.forEach((fragment) => {
            const piece = pieces[pieces.length - 1];
            const last = piece?.[piece.length - 1];
            const size = last ? Math.max(last.px, fragment.px) : 0;

            if (last && last.str.trim() && fragment.x < last.right - size * 0.5 && fragment.str === last.str) {
                return; // The same words drawn twice (a PDF's "bold" trick)
            }

            const gap = last ? fragment.x - Math.max(...piece.map((f) => f.right)) : 0;
            const ratio = last ? Math.max(last.px, fragment.px) / Math.min(last.px, fragment.px) : 1;
            // OCR guesses a size for every word of a scan: there only a really wide gap starts another piece
            const scan = last ? look(last.font).scan && look(fragment.font).scan : false;

            if (!last || (scan ? gap > Math.min(last.px, fragment.px) * 2.5 : gap > size * 1.6 || ratio > 1.3)) {
                pieces.push([fragment]);
            } else {
                piece.push(fragment);
            }
        });

        const built = pieces.map((piece) => {
            const inked = piece.filter((f) => f.str.trim());

            return { piece, inked, ...placeLetters(piece, look, measurer) };
        }).filter((p) => p.text && p.inked.length > 0);

        built.forEach(({ inked, text, xs, fonts }, index) => {
            const px = median(inked.map((f) => f.px));
            const left = xs[0];
            const right = xs[xs.length - 1];
            // The font of most of the line's letters
            const lengths = new Map<string, number>();
            inked.forEach((f) => lengths.set(f.font, (lengths.get(f.font) ?? 0) + f.str.length));
            const fontName = [...lengths.entries()].sort((a, b) => b[1] - a[1])[0][0];
            // A tilted scan: the tilt OCR gives its words, and the baseline where the line starts
            const slope = look(fontName).scan ? median(inked.map((f) => f.slope)) : 0;
            const baseline = median(inked.map((f) => f.baseline + slope * (left - f.x)));
            const lookNames = [...new Set(fonts)];
            const style = content.styles?.[fontName] ?? {};
            const ascent = style.ascent > 0.5 && style.ascent < 1.3 ? style.ascent : 0.9;
            const descent = Math.abs(style.descent) > 0.05 && Math.abs(style.descent) < 0.5 ? Math.abs(style.descent) : 0.22;
            const pad = px * 0.05;
            const next = built[index + 1];
            const room = (next ? Math.min(...next.inked.map((f) => f.x)) - px * 0.4 : width * 0.97) - left;

            lines.push({
                key: `${Math.round(baseline)}:${Math.round(left)}`,
                text,
                x: (left - pad) / width,
                y: (baseline - ascent * px - pad) / height,
                w: (right - left + 2 * pad) / width,
                h: ((ascent + descent) * px + 2 * pad) / height,
                left: left / width,
                baseline: baseline / height,
                size: px / height,
                maxW: Math.max(right - left, room) / width,
                slope,
                ...look(fontName),
                chars: xs.map((x) => x / width),
                charLook: fonts.map((name) => lookNames.indexOf(name)),
                looks: lookNames.map((name) => look(name)),
            });
        });
    });

    return lines;
}

/**
 * A piece's text (spaces run together, a space where a gap separates two words) and where each letter of it starts:
 * the letters of a piece are measured in its font and spread over the width the PDF gives the piece.
 */
function placeLetters(piece: Fragment[], look: (fontName: string) => FontLook, measurer: CanvasRenderingContext2D | null): { text: string; xs: number[]; fonts: string[] } {
    let text = '';
    const xs: number[] = [];
    const fonts: string[] = [];
    let right = -Infinity;
    let inkedRight = -Infinity;
    const push = (letter: string, x: number, font: string) => {
        const space = /\s/.test(letter);

        if (space && (text === '' || text.endsWith(' '))) {
            return;
        }

        text += space ? ' ' : letter;
        xs.push(x);
        fonts.push(font);
    };

    piece.forEach((fragment) => {
        if (text && fragment.x - right > fragment.px * 0.12 && !text.endsWith(' ') && !/^\s/.test(fragment.str)) {
            push(' ', right, fragment.font);
        }

        const widths: number[] = [];

        if (measurer) {
            measurer.font = fontCss(look(fragment.font), fragment.px);
        }

        for (let i = 0; i < fragment.str.length; i++) {
            widths.push(measurer ? measurer.measureText(fragment.str[i]).width : fragment.px * 0.5);
        }

        const total = widths.reduce((sum, w) => sum + w, 0) || 1;
        const scale = (fragment.right - fragment.x) / total;
        let x = fragment.x;

        for (let i = 0; i < fragment.str.length; i++) {
            push(fragment.str[i], x, fragment.font);
            x += widths[i] * scale;
        }

        right = Math.max(right, fragment.right);

        if (fragment.str.trim()) {
            inkedRight = Math.max(inkedRight, fragment.right);
        }
    });

    while (text.endsWith(' ')) {
        text = text.slice(0, -1);
        xs.pop();
        fonts.pop();
    }

    return { text, xs: [...xs, inkedRight], fonts };
}

/** Words, spaces and single signs (the same pieces the Word editor compares) */
const tokens = (text: string) => text.match(/\s+|[\p{L}\p{N}_]+|[^\s\p{L}\p{N}_]/gu) ?? [];

/**
 * Which part of a line an edit redraws: from the first changed word to the last one. The new words take the look of
 * the first word they replace (typed-in words: of the word before them); the rest of the line is kept as it is.
 */
export function cutFor(line: PdfLine, text: string): LineCut {
    const a = tokens(line.text);
    const b = tokens(text);
    let head = 0;

    while (head < a.length && head < b.length && a[head] === b[head]) {
        head++;
    }

    let tail = 0;

    while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) {
        tail++;
    }

    const start = a.slice(0, head).join('').length;
    const kept = a.slice(a.length - tail).join('').length;
    const end = line.text.length - kept;
    const at = start < end ? start : Math.max(0, start - 1);
    const look = line.looks[line.charLook[Math.min(at, line.charLook.length - 1)]] ?? { family: line.family, bold: line.bold, italic: line.italic };

    const middleOf = (i: number) => (line.chars[i] + line.chars[i + 1]) / 2;

    return {
        start,
        end,
        from: line.chars[start],
        oldTo: line.chars[end],
        to: line.chars[line.text.length],
        coverFrom: start > 0 && line.text[start - 1] === ' ' ? middleOf(start - 1) : line.chars[start],
        copyFrom: end < line.text.length && line.text[end] === ' ' ? middleOf(end)
            : end > 0 && line.text[end - 1] === ' ' ? middleOf(end - 1) : line.chars[end],
        middle: text.slice(start, text.length - kept),
        look,
    };
}

/**
 * A line of OCR text over a scan: OCR's text size is only an estimate (often far too big), so the size, the baseline
 * and the box are taken from the ink of the line on the page. The densest band of rows just above the baseline is
 * the height of the small letters (x-height; capitals and digits when the line has no small letters), which the lines
 * above and below cannot inflate; it is compared with the same height in the font the new words are written in.
 * A tilted line is read along its slope. The line's first and last letters are moved out to where its ink starts and
 * ends, so the end of the line that is moved over keeps its last letter. Null when the ink cannot be told apart.
 */
export function fitToInk(canvas: HTMLCanvasElement, line: PdfLine): { size: number; y: number; h: number; drawBaseline: number; x: number; w: number; chars: number[] } | null {
    try {
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        const W = canvas.width;
        const H = canvas.height;
        const x0 = Math.max(0, Math.floor(line.left * W));
        const x1 = Math.min(W, Math.ceil(line.chars[line.text.length] * W));
        const guess = line.size * H;
        const base = Math.round(line.baseline * H);
        const top0 = Math.max(0, base - Math.ceil(guess * 1.3));
        const bottom0 = Math.min(H, base + Math.ceil(guess * 0.5));
        const rows = bottom0 - top0;

        if (!ctx || x1 - x0 < 4 || rows < 4) {
            return null;
        }

        // A little past both ends too: OCR's word boxes often stop a few pixels short of the ink
        const xa = Math.max(0, x0 - Math.ceil(guess * 0.6));
        const xb = Math.min(W, x1 + Math.ceil(guess * 0.6));
        const width = xb - xa;

        // A tilted line is read along its slope: each column moved up or down by how far the line has fallen there,
        // so the band of small letters stays as thin as it is and is not smeared over the tilt
        const shift: number[] = [];

        for (let x = 0; x < width; x++) {
            shift.push(Math.round((line.slope ?? 0) * (xa + x - line.left * W)));
        }

        const readTop = Math.max(0, top0 + Math.min(0, ...shift));
        const readRows = Math.min(H, bottom0 + Math.max(0, ...shift)) - readTop;
        const data = ctx.getImageData(xa, readTop, width, readRows).data;
        const lum = (i: number) => 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
        const sample: number[] = [];

        for (let i = 0; i < data.length; i += 16) {
            sample.push(lum(i));
        }

        sample.sort((a, b) => a - b);
        const paper = sample[Math.floor(sample.length * 0.8)] ?? 255;
        const ink = sample[Math.floor(sample.length * 0.02)] ?? 0;

        if (paper - ink < 60) {
            return null;
        }

        const threshold = (paper + ink) / 2;
        // Ink at column $x, $row rows below the top of the area (along the slope); null: outside the page
        const darkAt = (x: number, row: number): boolean | null => {
            const y = top0 + row + shift[x] - readTop;

            return y >= 0 && y < readRows ? lum((y * width + x) * 4) < threshold : null;
        };
        const density: number[] = [];

        for (let row = 0; row < rows; row++) {
            let dark = 0;
            let seen = 0;

            for (let x = x0 - xa; x < x1 - xa; x++) {
                const found = darkAt(x, row);

                if (found !== null) {
                    seen++;
                    dark += found ? 1 : 0;
                }
            }

            density.push(seen ? dark / seen : 0);
        }

        // The densest row near OCR's baseline is inside the small letters' band
        const near = (row: number) => row >= 0 && row < rows;
        let core = -1;

        for (let row = base - top0 - Math.ceil(guess * 0.6); row <= base - top0 + Math.ceil(guess * 0.15); row++) {
            if (near(row) && (core < 0 || density[row] > density[core])) {
                core = row;
            }
        }

        if (core < 0 || density[core] < 0.03) {
            return null;
        }

        const dense = (row: number) => near(row) && density[row] >= density[core] * 0.3;
        // Up and down from there while the rows stay dense (one thin row is allowed, e.g. the bar of an "e")
        let bandTop = core;

        while (dense(bandTop - 1) || dense(bandTop - 2)) {
            bandTop--;
        }

        let bandBottom = core;

        while (dense(bandBottom + 1) || dense(bandBottom + 2)) {
            bandBottom++;
        }

        const band = bandBottom - bandTop + 1;

        if (band < 3) {
            return null;
        }

        const measurer = document.createElement('canvas').getContext('2d');

        if (!measurer) {
            return null;
        }

        // The same height in the font: small letters, or capitals when the line has none
        measurer.font = fontCss(line, guess);
        const fontBand = measurer.measureText(/[a-z]/.test(line.text) ? 'x' : 'H').actualBoundingBoxAscent;

        if (!(fontBand > 0)) {
            return null;
        }

        const px = guess * Math.min(1.3, Math.max(0.3, band / fontBand));
        measurer.font = fontCss(line, px);
        const baseRow = bandBottom + 1;
        // The tall and the hanging letters reach as far as the font's, or as the ink's if those reach further: up and
        // down from the band while the rows keep some ink, but never as far as the next line
        const reaches = (from: number, step: number, most: number) => {
            let last = from;

            for (let row = from + step, gap = 0; near(row) && Math.abs(row - from) <= most && gap <= 1; row += step) {
                let dark = 0;

                for (let x = x0 - xa; x < x1 - xa && dark < 2; x++) {
                    dark += darkAt(x, row) ? 1 : 0;
                }

                gap = dark >= 2 ? 0 : gap + 1;
                last = gap === 0 ? row : last;
            }

            return last;
        };
        const tall = Math.max(measurer.measureText('Hdlk').actualBoundingBoxAscent, baseRow - reaches(bandTop, -1, band * 0.7));
        const deep = Math.max(measurer.measureText('gjpqy').actualBoundingBoxDescent, reaches(bandBottom, 1, band * 0.6) + 1 - baseRow);
        const baseline = top0 + baseRow;
        const pad = Math.max(1, px * 0.06);
        const top = baseline - tall - pad;

        // Where the ink of the line really starts and ends: out from OCR's ends while ink follows within a small gap.
        // A column counts with its neighbours, so a small full stop is found but a lone speck of dust is not
        const fromRow = Math.max(0, Math.round(baseRow - tall));
        const toRow = Math.min(rows - 1, Math.round(baseRow + deep));
        const darkIn = (x: number) => {
            let dark = 0;

            for (let row = fromRow; x >= 0 && x < width && row <= toRow; row++) {
                dark += darkAt(x, row) ? 1 : 0;
            }

            return dark;
        };
        const inked = (x: number) => darkIn(x) > 0 && darkIn(x - 1) + darkIn(x) + darkIn(x + 1) >= 2;
        const gapLimit = Math.max(2, Math.round(px * 0.3));
        let right = x1 - xa - 1;

        for (let x = right + 1, gap = 0; x < width && gap <= gapLimit; x++) {
            gap = inked(x) ? 0 : gap + 1;
            right = gap === 0 ? x : right;
        }

        let left = x0 - xa;

        for (let x = left - 1, gap = 0; x >= 0 && gap <= gapLimit; x--) {
            gap = inked(x) ? 0 : gap + 1;
            left = gap === 0 ? x : left;
        }

        const chars = [...line.chars];
        chars[0] = Math.min(chars[0], (xa + left) / W);
        chars[chars.length - 1] = Math.max(chars[chars.length - 1], (xa + right + 1) / W);

        // The spaces between words too: OCR's gap is moved onto the blank columns between the two words' ink, so the
        // cut through a space (pdf-edit.ts) never takes a sliver of the last letter of a word
        for (let i = 1; i < line.text.length - 1; i++) {
            if (line.text[i] !== ' ') {
                continue;
            }

            const lo = Math.max(Math.round(chars[i - 1] * W) - xa + 1, Math.round(chars[i] * W - px * 0.5) - xa);
            const hi = Math.min(Math.round(chars[i + 2] * W) - xa - 1, Math.round(chars[i + 1] * W + px * 0.3) - xa, width - 1);
            let best: [number, number] | null = null;

            for (let x = Math.max(0, lo); x <= hi; x++) {
                if (inked(x)) {
                    continue;
                }

                let end = x;

                while (end + 1 <= hi && !inked(end + 1)) {
                    end++;
                }

                if (!best || end - x > best[1] - best[0]) {
                    best = [x, end];
                }

                x = end;
            }

            if (best) {
                chars[i] = (xa + best[0]) / W;
                chars[i + 1] = (xa + best[1] + 1) / W;
            }
        }

        return {
            size: px / H,
            drawBaseline: baseline / H,
            y: top / H,
            h: (tall + deep + 2 * pad) / H,
            x: chars[0] - pad / W,
            w: chars[chars.length - 1] - chars[0] + (2 * pad) / W,
            chars,
        };
    } catch {
        return null;
    }
}

/** The same line of a page (positions differ a little between zoom levels) */
export function sameLine(a: { left: number; baseline: number }, b: { left: number; baseline: number }): boolean {
    return Math.abs(a.left - b.left) < 0.003 && Math.abs(a.baseline - b.baseline) < 0.003;
}

const hex = (r: number, g: number, b: number) => `#${[r, g, b].map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')}`;

/**
 * The colours under a line on the drawn page: the paper (the light pixels) and the ink (the darkest ones), so the
 * typed text and the cover over the old words match the page, also on a scanned page.
 */
export function sampleColors(canvas: HTMLCanvasElement, box: { x: number; y: number; w: number; h: number }): { color: string; bg: string } {
    const fallback = { color: '#111111', bg: '#ffffff' };

    try {
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        const x = Math.max(0, Math.floor(box.x * canvas.width));
        const y = Math.max(0, Math.floor(box.y * canvas.height));
        const w = Math.min(canvas.width - x, Math.ceil(box.w * canvas.width));
        const h = Math.min(canvas.height - y, Math.ceil(box.h * canvas.height));

        if (!ctx || w < 2 || h < 2) {
            return fallback;
        }

        const data = ctx.getImageData(x, y, w, h).data;
        const step = Math.max(1, Math.floor((w * h) / 20000)) * 4;
        const pixels: [number, number, number, number][] = [];

        for (let i = 0; i < data.length; i += step) {
            if (data[i + 3] > 0) {
                pixels.push([data[i], data[i + 1], data[i + 2], 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]]);
            }
        }

        if (pixels.length < 4) {
            return fallback;
        }

        pixels.sort((a, b) => a[3] - b[3]);
        // Per-colour median of a slice of the pixels (darkest first): a few odd pixels (a coloured symbol, the
        // blurred edges of the letters) do not tint the result
        const middle = (from: number, to: number) => {
            const part = pixels.slice(Math.floor(from * pixels.length), Math.max(Math.floor(from * pixels.length) + 1, Math.floor(to * pixels.length)));

            return [0, 1, 2, 3].map((c) => median(part.map((p) => p[c])));
        };
        const paper = middle(0.6, 1);
        const ink = middle(0, 0.03);

        return {
            bg: hex(paper[0], paper[1], paper[2]),
            color: paper[3] - ink[3] > 40 ? hex(ink[0], ink[1], ink[2]) : fallback.color,
        };
    } catch {
        return fallback;
    }
}
