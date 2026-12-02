/**
 * Editing a Word (.docx) file in the browser (DocumentEditor): the uploader types into the rendered document, and only
 * the text of the paragraphs they changed is written back into word/document.xml. Everything else in the file (styles,
 * headers, letterhead, tables, pictures, numbering) stays exactly as it was.
 *
 * Paragraphs are found again in the rendered page by an invisible bookmark ("tngp_N") put at the start of each body
 * paragraph in a copy of the file used only for showing it (docx-preview renders a bookmark as <span id="tngp_N">).
 * A changed paragraph keeps its paragraph properties and the formatting of its first run.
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
export async function markedDocx(bytes: ArrayBuffer): Promise<{ blob: Blob; paragraphs: DocxParagraphInfo[] }> {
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

/**
 * Write the edited paragraphs into the ORIGINAL file (never into the marked copy): each changed paragraph keeps its
 * properties and the formatting of its first run; everything else is untouched.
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

        // The first run's formatting (font, size, bold...) carries over to the new text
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

        after.split('\n').forEach((line, lineIndex) => {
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

        paragraph.appendChild(run);
        changes.paragraphs.push({ index, before, after });
    });

    zip.file(DOCUMENT_XML, new XMLSerializer().serializeToString(xml));

    return { bytes: await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' }), changes };
}
