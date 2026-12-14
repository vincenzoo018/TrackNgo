/**
 * Signed copy. Each signatory's HR-registered signature is stamped automatically at the bottom of the last
 * page, side by side in signing order, with their name, position and date underneath. The same layout
 * (signatureBlocks) is drawn over the page in the viewer, so what people see is what the signed PDF carries.
 * PDFs are stamped in place, photos become a one-page PDF with the signatures on a band below the picture (a photo
 * already made into a searchable PDF at upload gets the same band), and
 * Word files get a Signatures table at the end of the document itself (signed-docx.ts). The copy is rebuilt after every signature and
 * attached to the document; it is final once it carries every signatory.
 */
import { degrees, PDFDocument, popGraphicsState, pushGraphicsState, rgb, StandardFonts, translate } from 'pdf-lib';
import type { PDFFont, PDFImage, PDFPage } from 'pdf-lib';
import { csrfHeaders } from '@/lib/csrf';
import { documentFileUrl } from '@/lib/document-files';
import { isPhotoPdf } from '@/lib/ocr';
import * as pdfjsLib from '@/lib/pdfjs';
import { A4, attachmentsNeedingSignedCopy, BAND_BOTTOM, BLOCK_LAYOUT, photoSignatureBand, signatureBlocks, signersOf, stampableKind, TEXT_SCALE } from '@/lib/signature-layout';
import type { SignableAttachment, SignatureBlock } from '@/lib/signature-layout';

// The layout lives in signature-layout.ts (no pdf-lib), so pages that only show the blocks stay light
export { attachmentsNeedingSignedCopy, BLOCK_LAYOUT, signatureBlocks, signatureSlots, stampableKind, TEXT_SCALE } from '@/lib/signature-layout';
export type { SignableAttachment, SignatureBlock, SignatureSlot, StampableKind } from '@/lib/signature-layout';

async function fetchBytes(url: string): Promise<ArrayBuffer> {
    const res = await fetch(url, { credentials: 'same-origin' });

    if (!res.ok) {
        throw new Error(
            res.status === 404
                ? 'The original file is missing from storage.'
                : `The original file could not be downloaded (HTTP ${res.status}).`,
        );
    }

    return res.arrayBuffer();
}

function embedImage(pdf: PDFDocument, dataUrl: string): Promise<PDFImage> {
    return /^data:image\/png/i.test(dataUrl)
        ? pdf.embedPng(dataUrl)
        : pdf.embedJpg(dataUrl);
}

/** Standard PDF fonts only cover Latin-1; anything else is replaced so text drawing never throws. */
function safeText(font: PDFFont, text: string): string {
    try {
        font.encodeText(text);

        return text;
    } catch {
        return text.replace(/[^\x20-\x7E\xA0-\xFF]/g, '?');
    }
}

function fitText(
    font: PDFFont,
    text: string,
    size: number,
    maxWidth: number,
): string {
    let value = safeText(font, text);

    while (value.length > 2 && font.widthOfTextAtSize(value, size) > maxWidth) {
        value = value.slice(0, -2) + '…';
    }

    return value;
}

type Fonts = { regular: PDFFont; bold: PDFFont };
type TextLine = {
    value: string;
    font: PDFFont;
    size: number;
    color: ReturnType<typeof rgb>;
    at: number;
};

/**
 * Draw the signed blocks on a page. Positions are in displayed-page points (origin top-left); toPdf maps them
 * to PDF user space and `angle` is the page rotation, so stamps read upright on rotated pages too.
 */
async function drawBlocks(
    pdf: PDFDocument,
    page: PDFPage,
    blocks: SignatureBlock[],
    size: { width: number; height: number },
    toPdf: (x: number, y: number) => [number, number],
    angle: number,
    fonts: Fonts,
) {
    const ink = rgb(0.1, 0.12, 0.16);
    const muted = rgb(0.38, 0.41, 0.46);

    for (const block of blocks.filter((b) => b.signed && b.image)) {
        const bx = block.slot.x * size.width;
        const by = block.slot.y * size.height;
        const bw = block.slot.w * size.width;
        const bh = block.slot.h * size.height;

        // Signature image, kept in proportion and centred above the line
        const image = await embedImage(pdf, block.image!);
        const boxH = BLOCK_LAYOUT.imageBottom * bh;
        const scale = Math.min(bw / image.width, boxH / image.height);
        const iw = image.width * scale;
        const ih = image.height * scale;
        const [ix, iy] = toPdf(bx + (bw - iw) / 2, by + boxH);
        page.drawImage(image, {
            x: ix,
            y: iy,
            width: iw,
            height: ih,
            rotate: degrees(angle),
        });

        const lineY = by + BLOCK_LAYOUT.line * bh;
        const [lx1, ly1] = toPdf(bx + bw * 0.08, lineY);
        const [lx2, ly2] = toPdf(bx + bw * 0.92, lineY);
        page.drawLine({
            start: { x: lx1, y: ly1 },
            end: { x: lx2, y: ly2 },
            thickness: 0.6,
            color: muted,
        });

        const lines: TextLine[] = [
            {
                value: block.name,
                font: fonts.bold,
                size: TEXT_SCALE.name * size.width,
                color: ink,
                at: BLOCK_LAYOUT.name,
            },
            {
                value: block.position,
                font: fonts.regular,
                size: TEXT_SCALE.small * size.width,
                color: muted,
                at: BLOCK_LAYOUT.position,
            },
            {
                value: block.date,
                font: fonts.regular,
                size: TEXT_SCALE.small * size.width,
                color: muted,
                at: BLOCK_LAYOUT.date,
            },
        ];

        for (const line of lines.filter((l) => l.value)) {
            const text = fitText(line.font, line.value, line.size, bw);
            const [tx, ty] = toPdf(
                bx + (bw - line.font.widthOfTextAtSize(text, line.size)) / 2,
                by + line.at * bh,
            );
            page.drawText(text, {
                x: tx,
                y: ty,
                size: line.size,
                font: line.font,
                color: line.color,
                rotate: degrees(angle),
            });
        }
    }
}

async function embedFonts(pdf: PDFDocument): Promise<Fonts> {
    return {
        regular: await pdf.embedFont(StandardFonts.Helvetica),
        bold: await pdf.embedFont(StandardFonts.HelveticaBold),
    };
}

async function stampPdf(
    bytes: ArrayBuffer,
    blocks: SignatureBlock[],
): Promise<Uint8Array> {
    const pdf = await PDFDocument.load(bytes, { ignoreEncryption: true });
    // PDF.js maps displayed positions to PDF points, accounting for page rotation and crop-box offsets
    const loadingTask = pdfjsLib.getDocument({
        data: new Uint8Array(bytes.slice(0)),
    });
    const viewer = await loadingTask.promise;

    try {
        const lastIndex = pdf.getPageCount() - 1;
        const page = pdf.getPage(lastIndex);

        // A photo made into a searchable PDF at upload is signed like a photo: below the picture, never over it
        if ((await isPhotoPdf(viewer)) && (await stampBelowPicture(pdf, page, blocks))) {
            return pdf.save();
        }

        const viewport = (await viewer.getPage(lastIndex + 1)).getViewport({
            scale: 1,
        });
        const toPdf = (x: number, y: number) =>
            viewport.convertToPdfPoint(x, y) as [number, number];
        await drawBlocks(
            pdf,
            page,
            blocks,
            viewport,
            toPdf,
            page.getRotation().angle,
            await embedFonts(pdf),
        );
    } finally {
        loadingTask.destroy();
    }

    return pdf.save();
}

/**
 * The page of a photo-PDF extended below the picture by the same white band a photo gets (photoSignatureBand, scaled
 * to the page's width), carrying the signatures. The picture and its searchable text move up together, untouched.
 * False when the page cannot be extended (it is then stamped in place, as any PDF).
 */
async function stampBelowPicture(pdf: PDFDocument, page: PDFPage, blocks: SignatureBlock[]): Promise<boolean> {
    const band = photoSignatureBand(blocks);

    if (band.height <= 0) {
        return false;
    }

    const { width, height } = page.getSize();
    const bandHeight = band.height * (width / A4.width);

    // The page's own content moves up by the band. Not page.translateContent(): that wraps pdf-lib's drawing stream
    // too, so the signatures drawn next would move up onto the picture. Nothing is drawn on this page before this.
    page.node.normalize();
    const moved = page.node.wrapContentStreams(
        pdf.context.register(pdf.context.contentStream([pushGraphicsState(), translate(0, bandHeight)])),
        pdf.context.register(pdf.context.contentStream([popGraphicsState()])),
    );

    if (!moved) {
        return false;
    }

    page.setSize(width, height + bandHeight);

    // A hairline where the picture ends and the signature band begins
    page.drawLine({
        start: { x: 0, y: bandHeight },
        end: { x: width, y: bandHeight },
        thickness: 0.5,
        color: rgb(0.8, 0.82, 0.85),
    });
    await drawBlocks(
        pdf,
        page,
        band.blocks,
        { width, height: bandHeight },
        (x, y) => [x, bandHeight - y],
        0,
        await embedFonts(pdf),
    );

    return true;
}

/** EXIF orientation of a JPEG (1 = stored upright; phones often store a portrait photo sideways with 6 or 8) */
function jpegOrientation(bytes: ArrayBuffer): number {
    try {
        const view = new DataView(bytes);

        if (view.getUint16(0) !== 0xffd8) {
            return 1;
        }

        for (let offset = 2; offset + 4 <= view.byteLength; ) {
            const marker = view.getUint16(offset);

            // Start of the picture data, or not a marker: no orientation found
            if (marker === 0xffda || (marker & 0xff00) !== 0xff00) {
                return 1;
            }

            // APP1 "Exif": the orientation tag (0x0112) is in the first image directory
            if (marker === 0xffe1 && view.getUint32(offset + 4) === 0x45786966) {
                const tiff = offset + 10;
                const little = view.getUint16(tiff) === 0x4949;
                const directory = tiff + view.getUint32(tiff + 4, little);
                const entries = view.getUint16(directory, little);

                for (let i = 0; i < entries; i++) {
                    const entry = directory + 2 + i * 12;

                    if (view.getUint16(entry, little) === 0x0112) {
                        return view.getUint16(entry + 8, little);
                    }
                }

                return 1;
            }

            offset += 2 + view.getUint16(offset + 2);
        }
    } catch {
        // A damaged header: treat the photo as upright
    }

    return 1;
}

/**
 * The photo as people see it. Browsers turn a JPEG by its EXIF orientation, a PDF does not: a portrait phone photo
 * would come out sideways in the signed copy, so it is redrawn upright first. Other photos are kept byte for byte.
 */
async function uprightPhoto(bytes: ArrayBuffer): Promise<ArrayBuffer> {
    if (jpegOrientation(bytes) <= 1) {
        return bytes;
    }

    const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/jpeg' }), { imageOrientation: 'from-image' });
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    canvas.getContext('2d')!.drawImage(bitmap, 0, 0);
    bitmap.close();
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.92));

    return blob ? blob.arrayBuffer() : bytes;
}

/**
 * A photo becomes a one-page PDF: the picture A4-wide at the top, untouched, and the page extended below it by a
 * white band carrying the signatures (photoSignatureBand), so nothing is stamped over the picture and the
 * signatures print clearly.
 */
async function stampImage(
    original: ArrayBuffer,
    blocks: SignatureBlock[],
): Promise<Uint8Array> {
    const bytes = await uprightPhoto(original);
    const pdf = await PDFDocument.create();
    // The file signature, not the extension, decides the format (a .jpg can be a renamed PNG)
    const head = new Uint8Array(bytes.slice(0, 2));
    const base =
        head[0] === 0x89 && head[1] === 0x50
            ? await pdf.embedPng(bytes)
            : await pdf.embedJpg(bytes);
    const band = photoSignatureBand(blocks);
    const width = A4.width;
    const pictureHeight = (width * base.height) / base.width;
    const page = pdf.addPage([width, pictureHeight + band.height]);
    page.drawImage(base, {
        x: 0,
        y: band.height,
        width,
        height: pictureHeight,
    });

    if (band.height > 0) {
        // A hairline where the picture ends and the signature band begins
        page.drawLine({
            start: { x: 0, y: band.height },
            end: { x: width, y: band.height },
            thickness: 0.5,
            color: rgb(0.8, 0.82, 0.85),
        });
        await drawBlocks(
            pdf,
            page,
            band.blocks,
            { width, height: band.height },
            (x, y) => [x, band.height - y],
            0,
            await embedFonts(pdf),
        );
    }

    return pdf.save();
}

/** Word files cannot be stamped in the browser: the signatures go on a page of their own. */
async function signaturePage(
    blocks: SignatureBlock[],
    meta: {
        reference: string;
        tracking?: string | null;
        title: string;
        fileName?: string;
    },
): Promise<Uint8Array> {
    const pdf = await PDFDocument.create();
    const fonts = await embedFonts(pdf);
    const page = pdf.addPage([A4.width, A4.height]);
    const margin = 56;
    const muted = rgb(0.38, 0.41, 0.46);
    let y = margin + 16;
    const text = (
        value: string,
        size: number,
        font: PDFFont,
        color = rgb(0.1, 0.12, 0.16),
    ) => {
        page.drawText(fitText(font, value, size, A4.width - margin * 2), {
            x: margin,
            y: A4.height - y,
            size,
            font,
            color,
        });
        y += size + 8;
    };

    text('SIGNATURE PAGE', 16, fonts.bold);
    text(
        `Reference No.: ${meta.reference}${meta.tracking ? `   Tracking No.: ${meta.tracking}` : ''}`,
        10,
        fonts.regular,
        muted,
    );
    text(meta.title, 12, fonts.bold);
    text(
        `This page forms part of the document above${meta.fileName ? ` (${meta.fileName})` : ''} and carries the signatures of its signatories.`,
        9,
        fonts.regular,
        muted,
    );

    // Same blocks as on a stamped page, moved up below the heading
    const placed = blocks.map((b) => ({
        ...b,
        slot: { ...b.slot, y: b.slot.y - BAND_BOTTOM + 0.45 },
    }));
    await drawBlocks(
        pdf,
        page,
        placed,
        A4,
        (x, yy) => [x, A4.height - yy],
        0,
        fonts,
    );

    return pdf.save();
}

export async function buildSignedPdf(
    fileUrl: string | null,
    blocks: SignatureBlock[],
    meta: {
        reference: string;
        tracking?: string | null;
        title: string;
        fileName?: string;
    },
): Promise<Uint8Array> {
    const kind = stampableKind(fileUrl);

    if (fileUrl && kind === 'pdf') {
        return stampPdf(await fetchBytes(fileUrl), blocks);
    }

    if (fileUrl && kind === 'image') {
        return stampImage(await fetchBytes(fileUrl), blocks);
    }

    return signaturePage(blocks, meta);
}

const COPY_TYPES = {
    pdf: 'application/pdf',
    docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
};

export async function uploadSignedCopy(
    documentId: number | string,
    bytes: Uint8Array,
    reference: string,
    signatureCount: number,
    extension: keyof typeof COPY_TYPES = 'pdf',
    /** Version of the document file the signatures were stamped on */
    version?: number,
    /** A supporting file's signed copy (otherwise the main document's) */
    attachmentId?: number,
): Promise<void> {
    const form = new FormData();
    form.append(
        'file',
        new Blob([bytes as BlobPart], { type: COPY_TYPES[extension] }),
        `Signed_${reference}.${extension}`,
    );
    // The server keeps whichever copy carries the most signatures
    form.append('signatures', String(signatureCount));

    // ...and only if it was stamped on the current version of the file
    if (version) {
        form.append('version', String(version));
    }

    const endpoint = attachmentId
        ? `/documents/${documentId}/attachments/${attachmentId}/signed-copy`
        : `/documents/${documentId}/signed-copy`;
    const res = await fetch(endpoint, {
        method: 'POST',
        headers: { ...csrfHeaders(), Accept: 'application/json' },
        credentials: 'same-origin',
        body: form,
    });

    if (!res.ok) {
        const data = await res.json().catch(() => null);
        const firstError = data?.errors
            ? Object.values(data.errors).flat()[0]
            : null;

        throw new Error(
            (firstError as string) ||
                data?.message ||
                `The signed copy could not be saved (HTTP ${res.status}).`,
        );
    }
}

/**
 * Build the signed copy from the document's signatories (every signature given so far) and attach it to the
 * document. Called after each signature, so the stamped file always shows who has signed. Always built from
 * the original file, so earlier signatures are never stamped twice.
 */
export async function generateSignedCopy(doc: any): Promise<void> {
    const fileUrl = documentFileUrl(doc.document_id, 'main', doc.attachment_path);
    const blocks = signatureBlocks(doc.signatories);
    const signedCount = blocks.filter((b) => b.signed).length;
    // A newer version of the file is signed again: the server refuses a copy stamped on an older one
    const version = Number(doc.revision_info?.current) || undefined;

    // Word files keep their format: the signatures are added to the document itself
    if (fileUrl && /\.docx$/i.test(fileUrl.split(/[?#]/)[0])) {
        const { stampDocx } = await import('@/lib/signed-docx');
        const bytes = await stampDocx(await fetchBytes(fileUrl), blocks);
        await uploadSignedCopy(doc.document_id, bytes, doc.reference_number, signedCount, 'docx', version);

        return;
    }

    const bytes = await buildSignedPdf(
        fileUrl,
        blocks,
        {
            reference: doc.reference_number,
            tracking: doc.tracking_number,
            title: doc.title || doc.reference_number,
            fileName: doc.attachment_path
                ? doc.attachment_path.split('/').pop()
                : undefined,
        },
    );
    await uploadSignedCopy(doc.document_id, bytes, doc.reference_number, signedCount, 'pdf', version);
}

/**
 * Stamp the signatures chosen for each supporting file on it, the same way as the main document (PDF and photos:
 * bottom of the last page, as a PDF; Word: a "Signatures" table at the end), and attach the copies. Only the people
 * who chose the file are stamped on it. Always built from the original file.
 */
export async function generateAttachmentSignedCopies(doc: any, attachments: SignableAttachment[]): Promise<void> {
    const version = Number(doc.revision_info?.current) || undefined;

    for (const attachment of attachmentsNeedingSignedCopy(attachments)) {
        const signers = signersOf(doc, attachment);
        const fileUrl = documentFileUrl(doc.document_id, 'attachment', attachment.file_path, attachment.attachment_id);

        if (!fileUrl || signers.length === 0) {
            continue;
        }

        const blocks = signatureBlocks(signers);
        const name = attachment.file_name.replace(/\.[^.]+$/, '');

        try {
            if (/\.docx$/i.test(attachment.file_path)) {
                const { stampDocx } = await import('@/lib/signed-docx');
                const bytes = await stampDocx(await fetchBytes(fileUrl), blocks);
                await uploadSignedCopy(doc.document_id, bytes, name, blocks.length, 'docx', version, attachment.attachment_id);
            } else {
                const bytes = await buildSignedPdf(fileUrl, blocks, {
                    reference: doc.reference_number,
                    tracking: doc.tracking_number,
                    title: attachment.file_name,
                    fileName: attachment.file_name,
                });
                await uploadSignedCopy(doc.document_id, bytes, name, blocks.length, 'pdf', version, attachment.attachment_id);
            }
        } catch (err) {
            throw new Error(`${attachment.file_name}: ${err instanceof Error ? err.message : 'the signatures could not be stamped.'}`);
        }
    }
}
