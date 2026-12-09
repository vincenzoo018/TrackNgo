/**
 * Editing a Word (.docx) file in the browser (DocumentEditor): the uploader types into the rendered document, and only
 * the text of the paragraphs they changed is written back into word/document.xml. Everything else in the file (styles,
 * headers, letterhead, tables, pictures, numbering) stays exactly as it was.
 *
 * Paragraphs are found again in the rendered page by an invisible bookmark ("tngp_N") put at the start of each body
 * paragraph in a copy of the file used only for showing it (docx-preview renders a bookmark as <span id="tngp_N">).
 * Only the words that changed are rewritten: every other word keeps its own run and formatting (bold, italic, colour,
 * font, size), and new words take the formatting of the words they replace (or of the text they were typed after).
 */
import JSZip from 'jszip';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const DOCUMENT_XML = 'word/document.xml';
/** Bookmark ids for the markers, far above the ones Word uses */
const MARKER_ID_BASE = 900000;

export const markerId = (index: number) => `tngp_${index}`;

/** paragraph index → its new text (tabs as \t, line breaks as \n) */
export type DocxEdits = Record<number, string>;

/** Where a Word file changed: the paragraphs, with their text before and after (highlighted in the system) */
export type DocxChanges = { kind: 'docx'; paragraphs: { index: number; before: string; after: string }[] };

/** Inside these, paragraphs are not the document's own text (text boxes, pictures) */
const NESTED_CONTAINERS = new Set(['txbxContent', 'drawing', 'pict', 'AlternateContent', 'object']);
/** A paragraph holding any of these is not edited here: rewriting its text would lose them */
const PROTECTED = new Set([
    'drawing', 'pict', 'object', 'fldChar', 'fldSimple', 'instrText', 'hyperlink', 'footnoteReference', 'endnoteReference',
    'ins', 'del', 'moveFrom', 'moveTo', 'oMath', 'oMathPara', 'sym', 'ruby', 'commentReference',
]);

async function readDocument(bytes: ArrayBuffer | Uint8Array): Promise<{ zip: JSZip; xml: XMLDocument }> {
    const zip = await JSZip.loadAsync(bytes);
    const source = await zip.file(DOCUMENT_XML)?.async('string');

    if (!source) {
        throw new Error('This Word file has no document body.');
    }

    const xml = new DOMParser().parseFromString(source, 'application/xml');

    if (xml.getElementsByTagName('parsererror').length > 0) {
        throw new Error('This Word file could not be read.');
    }

    return { zip, xml };
}

function isNested(paragraph: Element): boolean {
    for (let node = paragraph.parentElement; node; node = node.parentElement) {
        if (NESTED_CONTAINERS.has(node.localName)) {
            return true;
        }

        if (node.localName === 'body') {
            return false;
        }
    }

    return true;
}

/** The body's paragraphs in document order (including those in tables), the same order every time */
function bodyParagraphs(xml: XMLDocument): Element[] {
    const body = xml.getElementsByTagNameNS(W, 'body')[0];

    return body ? Array.from(body.getElementsByTagNameNS(W, 'p')).filter((p) => !isNested(p)) : [];
}

/** The text of a paragraph as Word shows it: tabs as \t, line breaks as \n */
export function paragraphText(paragraph: Element): string {
    let text = '';

    for (const el of Array.from(paragraph.getElementsByTagNameNS(W, '*'))) {
        if (isInside(el, paragraph, NESTED_CONTAINERS)) {
            continue;
        }

        if (el.localName === 't') {
            text += el.textContent ?? '';
        } else if (el.localName === 'tab' && el.parentElement?.localName === 'r') {
            text += '\t';
        } else if ((el.localName === 'br' && el.getAttributeNS(W, 'type') !== 'page') || el.localName === 'cr') {
            text += '\n';
        }
    }

    return text;
}

function isInside(el: Element, stop: Element, names: Set<string>): boolean {
    for (let node = el.parentElement; node && node !== stop; node = node.parentElement) {
        if (names.has(node.localName)) {
            return true;
        }
    }

    return false;
}

/** Text the person can safely retype: no pictures, fields, links, tracked changes or page breaks inside */
function isEditable(paragraph: Element): boolean {
    for (const el of Array.from(paragraph.getElementsByTagNameNS('*', '*'))) {
        if (PROTECTED.has(el.localName) || (el.localName === 'br' && el.getAttributeNS(W, 'type') === 'page')) {
            return false;
        }
    }

    return true;
}

export type DocxParagraphInfo = { index: number; text: string; editable: boolean };

/**
 * The file to show while editing (or to highlight changes on): the same document with an invisible bookmark at the
 * start of every body paragraph, so its rendered <p> can be found. Also says which paragraphs may be edited.
 */
export async function markedDocx(bytes: ArrayBuffer | Uint8Array): Promise<{ blob: Blob; paragraphs: DocxParagraphInfo[] }> {
    const { zip, xml } = await readDocument(bytes);
    const paragraphs = bodyParagraphs(xml);
    const info: DocxParagraphInfo[] = [];

    paragraphs.forEach((p, index) => {
        info.push({ index, text: paragraphText(p), editable: isEditable(p) });

        const start = xml.createElementNS(W, 'w:bookmarkStart');
        start.setAttributeNS(W, 'w:id', String(MARKER_ID_BASE + index));
        start.setAttributeNS(W, 'w:name', markerId(index));
        const end = xml.createElementNS(W, 'w:bookmarkEnd');
        end.setAttributeNS(W, 'w:id', String(MARKER_ID_BASE + index));

        const properties = Array.from(p.children).find((c) => c.localName === 'pPr');
        const after = properties ? properties.nextSibling : p.firstChild;
        p.insertBefore(start, after);
        p.insertBefore(end, start.nextSibling);
    });

    zip.file(DOCUMENT_XML, new XMLSerializer().serializeToString(xml));

    return { blob: await zip.generateAsync({ type: 'blob', compression: 'DEFLATE' }), paragraphs: info };
}

/** The rendered paragraph (docx-preview) for a paragraph index, in a container showing a marked file */
export function renderedParagraph(container: HTMLElement, index: number): HTMLElement | null {
    const marker = container.querySelector(`#${markerId(index)}`);

    return (marker?.closest('p') as HTMLElement | null) ?? null;
}

/** What a rendered paragraph says now, in the file's terms (docx-preview shows a tab as an em space) */
export function renderedText(paragraph: HTMLElement): string {
    return (paragraph.innerText || '').replace(/\u2003/g, '\t').replace(/\r/g, '').replace(/\n$/, '');
}

/** A run's own text, in the same terms as paragraphText */
function runText(run: Element): string {
    let text = '';

    for (const child of Array.from(run.children)) {
        if (child.localName === 't') {
            text += child.textContent ?? '';
        } else if (child.localName === 'tab') {
            text += '\t';
        } else if ((child.localName === 'br' && child.getAttributeNS(W, 'type') !== 'page') || child.localName === 'cr') {
            text += '\n';
        }
    }

    return text;
}

const TEXT_CHILDREN = new Set(['t', 'tab', 'br', 'cr']);

/** Replace a run's text with $text (tabs and line breaks as Word's own elements), keeping its formatting */
function setRunText(xml: XMLDocument, run: Element, text: string): void {
    Array.from(run.children)
        .filter((child) => TEXT_CHILDREN.has(child.localName) && !(child.localName === 'br' && child.getAttributeNS(W, 'type') === 'page'))
        .forEach((child) => run.removeChild(child));

    text.split('\n').forEach((line, lineIndex) => {
        if (lineIndex > 0) {
            run.appendChild(xml.createElementNS(W, 'w:br'));
        }

        line.split('\t').forEach((segment, segmentIndex) => {
            if (segmentIndex > 0) {
                run.appendChild(xml.createElementNS(W, 'w:tab'));
            }

            if (segment !== '') {
                const t = xml.createElementNS(W, 'w:t');
                t.setAttributeNS('http://www.w3.org/XML/1998/namespace', 'xml:space', 'preserve');
                t.textContent = segment;
                run.appendChild(t);
            }
        });
    });
}

/** Words, spaces and single signs: a change is found word by word, so a retyped word replaces the whole word */
const tokens = (text: string) => text.match(/\s+|[\p{L}\p{N}_]+|[^\s\p{L}\p{N}_]/gu) ?? [];

type Hunk = { equal: boolean; from: number; to: number; text: string };

/** The old text as kept and changed stretches (character positions in the old text; text: what replaces them) */
function diffText(before: string, after: string): Hunk[] {
    const a = tokens(before);
    const b = tokens(after);
    let head = 0;

    while (head < a.length && head < b.length && a[head] === b[head]) {
        head++;
    }

    let tail = 0;

    while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) {
        tail++;
    }

    const midA = a.slice(head, a.length - tail);
    const midB = b.slice(head, b.length - tail);
    // Longest common run of words in the middle (one changed stretch when it is too long to compare)
    const pairs: [boolean, string][] = [];

    if (midA.length * midB.length <= 1_000_000) {
        const rows = midA.length + 1;
        const cols = midB.length + 1;
        const lcs = new Uint32Array(rows * cols);

        for (let i = midA.length - 1; i >= 0; i--) {
            for (let j = midB.length - 1; j >= 0; j--) {
                lcs[i * cols + j] = midA[i] === midB[j] ? lcs[(i + 1) * cols + j + 1] + 1 : Math.max(lcs[(i + 1) * cols + j], lcs[i * cols + j + 1]);
            }
        }

        let i = 0;
        let j = 0;

        while (i < midA.length || j < midB.length) {
            if (i < midA.length && j < midB.length && midA[i] === midB[j]) {
                pairs.push([true, midA[i]]);
                i++;
                j++;
            } else if (j < midB.length && (i === midA.length || lcs[i * cols + j + 1] >= lcs[(i + 1) * cols + j])) {
                pairs.push([false, '+' + midB[j]]);
                j++;
            } else {
                pairs.push([false, '-' + midA[i]]);
                i++;
            }
        }
    } else {
        midA.forEach((t) => pairs.push([false, '-' + t]));
        midB.forEach((t) => pairs.push([false, '+' + t]));
    }

    const hunks: Hunk[] = [];
    let at = 0;
    const keep = (length: number) => {
        if (length > 0) {
            hunks.push({ equal: true, from: at, to: at + length, text: '' });
            at += length;
        }
    };

    keep(a.slice(0, head).join('').length);
    let change: Hunk | null = null;
    pairs.forEach(([equal, token]) => {
        if (equal) {
            change = null;
            keep(token.length);

            return;
        }

        if (!change) {
            change = { equal: false, from: at, to: at, text: '' };
            hunks.push(change);
        }

        if (token[0] === '-') {
            change.to += token.length - 1;
            at += token.length - 1;
        } else {
            change.text += token.slice(1);
        }
    });
    keep(a.slice(a.length - tail).join('').length);

    return hunks;
}

/**
 * Write $after into the paragraph changing only what differs: unchanged words stay in their own runs, a changed
 * stretch takes the run (formatting) of the first word it replaces, typed-in words the run of the text before them.
 * False when the paragraph's runs do not add up to its text (then it is rewritten whole, as before).
 */
function rewriteRuns(xml: XMLDocument, paragraph: Element, before: string, after: string): boolean {
    const runs = Array.from(paragraph.getElementsByTagNameNS(W, 'r')).filter((r) => !isInside(r, paragraph, NESTED_CONTAINERS));
    const texts = runs.map(runText);

    if (texts.join('') !== before) {
        return false;
    }

    // The run of every character of the old text
    const runOf: number[] = [];
    texts.forEach((text, index) => {
        for (let i = 0; i < text.length; i++) {
            runOf.push(index);
        }
    });

    const out = texts.map(() => '');
    let orphan = '';

    diffText(before, after).forEach((hunk) => {
        if (hunk.equal) {
            for (let i = hunk.from; i < hunk.to; i++) {
                out[runOf[i]] += before[i];
            }

            return;
        }

        const target = hunk.from < hunk.to ? runOf[hunk.from] : hunk.from > 0 ? runOf[hunk.from - 1] : runOf[0];

        if (target === undefined) {
            orphan += hunk.text;
        } else {
            out[target] += hunk.text;
        }
    });

    runs.forEach((run, index) => {
        if (out[index] === texts[index]) {
            return;
        }

        setRunText(xml, run, out[index]);

        // A run left with nothing but its formatting goes
        if (out[index] === '' && Array.from(run.children).every((c) => c.localName === 'rPr' || c.localName === 'lastRenderedPageBreak')) {
            run.parentNode?.removeChild(run);
        }
    });

    if (orphan) {
        // An empty paragraph typed into: the text takes the paragraph mark's formatting, as in Word
        const run = xml.createElementNS(W, 'w:r');
        const markProperties = Array.from(paragraph.children).find((c) => c.localName === 'pPr')
            ?.getElementsByTagNameNS(W, 'rPr')[0];

        if (markProperties) {
            const properties = markProperties.cloneNode(true) as Element;
            Array.from(properties.children).filter((c) => ['ins', 'del', 'moveFrom', 'moveTo', 'rPrChange'].includes(c.localName)).forEach((c) => properties.removeChild(c));
            run.appendChild(properties);
        }

        setRunText(xml, run, orphan);
        paragraph.appendChild(run);
    }

    return true;
}

/** The old way, for a paragraph whose runs cannot be followed: one run with the first run's formatting */
function rewriteWhole(xml: XMLDocument, paragraph: Element, after: string): void {
    const firstRun = Array.from(paragraph.getElementsByTagNameNS(W, 'r')).find((r) => !isInside(r, paragraph, NESTED_CONTAINERS));
    const runProperties = firstRun ? Array.from(firstRun.children).find((c) => c.localName === 'rPr') : undefined;

    Array.from(paragraph.childNodes).forEach((child) => {
        if (!(child instanceof Element && child.localName === 'pPr')) {
            paragraph.removeChild(child);
        }
    });

    const run = xml.createElementNS(W, 'w:r');

    if (runProperties) {
        run.appendChild(runProperties.cloneNode(true));
    }

    setRunText(xml, run, after);
    paragraph.appendChild(run);
}

/**
 * Write the edited paragraphs into the ORIGINAL file (never into the marked copy): in each changed paragraph only the
 * changed words are rewritten (rewriteRuns); everything else is untouched.
 */
export async function applyDocxEdits(bytes: ArrayBuffer, edits: DocxEdits): Promise<{ bytes: Uint8Array; changes: DocxChanges }> {
    const { zip, xml } = await readDocument(bytes);
    const paragraphs = bodyParagraphs(xml);
    const changes: DocxChanges = { kind: 'docx', paragraphs: [] };

    Object.entries(edits).forEach(([key, value]) => {
        const index = Number(key);
        const paragraph = paragraphs[index];

        if (!paragraph || !isEditable(paragraph)) {
            return;
        }

        const before = paragraphText(paragraph);
        const after = value.replace(/\r\n?/g, '\n');

        if (before === after) {
            return;
        }

        if (!rewriteRuns(xml, paragraph, before, after)) {
            rewriteWhole(xml, paragraph, after);
        }

        changes.paragraphs.push({ index, before, after });
    });

    zip.file(DOCUMENT_XML, new XMLSerializer().serializeToString(xml));

    return { bytes: await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' }), changes };
}
