/**
 * Where signatures go on a signed copy, without pdf-lib: the viewer draws these blocks over the page and the
 * document page decides from them what still needs stamping, so neither has to load the PDF writer (signed-pdf.ts,
 * which stamps the actual file with the same layout, is loaded only when a copy is built).
 */

export type StampableKind = 'pdf' | 'image' | 'other';

/** Area of one signature block, as fractions (0..1) of the page, origin top-left */
export type SignatureSlot = { x: number; y: number; w: number; h: number };

export type SignatureBlock = {
    key: string;
    slot: SignatureSlot;
    signed: boolean;
    image: string | null;
    name: string;
    position: string;
    date: string;
};

export const A4 = { width: 595.28, height: 841.89 };

// Signature band at the bottom of the last page
const PER_ROW = 3;
const ROW_HEIGHT = 0.105;
export const BAND_BOTTOM = 0.965;
const MARGIN_X = 0.07;
const GAP = 0.03;

// Inside a block (fractions of its height): image on top, signature line, then name / position / date
export const BLOCK_LAYOUT = {
    imageBottom: 0.52,
    line: 0.55,
    name: 0.69,
    position: 0.82,
    date: 0.95,
};
// Text sizes relative to the page width (about 7.5 pt / 6.5 pt on A4)
export const TEXT_SCALE = { name: 7.5 / A4.width, small: 6.5 / A4.width };

export function stampableKind(path?: string | null): StampableKind {
    const ext =
        (path || '').split(/[?#]/)[0].split('.').pop()?.toLowerCase() || '';

    if (ext === 'pdf') {
        return 'pdf';
    }

    if (['png', 'jpg', 'jpeg'].includes(ext)) {
        return 'image';
    }

    return 'other';
}

// Space above the first row of a photo's signature band (fraction of an A4 page's height)
const PHOTO_BAND_TOP = 0.03;

/**
 * A photo is not signed on the picture: its page is extended below it by a white band that carries the signatures
 * (the same blocks, rows and sizes as on an A4 page), so nothing covers the picture and the signatures print clearly.
 * Returns the band's height in points for a page A4.width wide, and the blocks with their slots as fractions of the
 * band. The signed copy (signed-pdf.ts) and the viewer use the same band.
 */
export function photoSignatureBand(blocks: SignatureBlock[]): { height: number; blocks: SignatureBlock[] } {
    if (blocks.length === 0) {
        return { height: 0, blocks: [] };
    }

    const top = Math.min(...blocks.map((b) => b.slot.y));
    const padTop = PHOTO_BAND_TOP * A4.height;
    const height = padTop + (1 - top) * A4.height;

    return {
        height,
        blocks: blocks.map((b) => ({
            ...b,
            slot: {
                ...b.slot,
                y: (padTop + (b.slot.y - top) * A4.height) / height,
                h: (b.slot.h * A4.height) / height,
            },
        })),
    };
}

export function signatureSlots(count: number): SignatureSlot[] {
    const perRow = Math.min(Math.max(count, 1), PER_ROW);
    const rows = Math.ceil(count / perRow);
    const width = (1 - 2 * MARGIN_X - GAP * (perRow - 1)) / perRow;

    return Array.from({ length: count }, (_, i) => {
        const row = Math.floor(i / perRow);
        const inRow = Math.min(perRow, count - row * perRow);
        // A shorter last row is centred
        const offset = ((perRow - inRow) * (width + GAP)) / 2;

        return {
            x: MARGIN_X + offset + (i % perRow) * (width + GAP),
            y: BAND_BOTTOM - (rows - row) * ROW_HEIGHT,
            w: width,
            h: ROW_HEIGHT,
        };
    });
}

function formatSignedAt(value?: string | null): string {
    if (!value) {
        return '';
    }

    const d = new Date(value);

    return isNaN(d.getTime())
        ? ''
        : d.toLocaleString('en-US', {
              month: 'short',
              day: 'numeric',
              year: 'numeric',
              hour: 'numeric',
              minute: '2-digit',
          });
}

/** One block per signatory in signing order; unsigned ones keep their place until stamped. */
export function signatureBlocks(signatories: any[] = []): SignatureBlock[] {
    const slots = signatureSlots(signatories.length);

    return signatories.map((s, i) => ({
        key: `sig-${s.signatory_id ?? i}`,
        slot: slots[i],
        signed: Boolean(s.signed_at),
        image: s.signature?.signature_image ?? null,
        // An Officer-in-Charge signed in the official's place: their own name and designation are stamped
        name: (s.signature?.capacity && s.signature?.signer?.name) || s.user?.name || 'Signatory',
        position: s.signature?.capacity || [s.user?.role_label || s.user?.role?.role_name, s.user?.department?.department_name]
            .filter(Boolean)
            .join(', '),
        date: formatSignedAt(s.signed_at),
    }));
}

/** A supporting file as the document page receives it (DocumentController@page → dbAttachments) */
export type SignableAttachment = {
    attachment_id: number;
    file_name: string;
    file_path: string;
    kind?: string | null;
    /** A PDF, Word or photo file a signer may choose to sign */
    stampable?: boolean;
    /** Signatures stamped on it, in signing order (kept while the file is unchanged, also across a new main version) */
    signature_ids?: number[];
    /** The people whose signature it carries */
    signed_by?: number[];
    /** Its signatures that no signatory holds now (given before the main document's newer version), signatory-shaped */
    earlier_signers?: any[];
    /** Someone chose to sign it before: "Sign & Approve" starts with it ticked */
    signed_before?: boolean;
    /** Equal to file_path once a finished document's signed copy has taken the original's place */
    signed_file_path?: string | null;
    signed_copy_signatures?: number;
};

/**
 * How a signable file is named on the page: the main file's Area OCR Word copy as "Digital Copy (Word)", a supporting
 * file's copy after that file ("receipt - Digital copy (Word)"), other files by name
 */
export function signableFileLabel(attachment: { kind?: string | null; file_name: string; source_attachment_id?: number | null }): string {
    if (attachment.kind !== 'digital_copy') {
        return attachment.file_name;
    }

    return attachment.source_attachment_id ? `${attachment.file_name.replace(/\.docx$/i, '')} (Word)` : 'Digital Copy (Word)';
}

/** Everyone whose signature is stamped on this supporting file, in signing order (signatory-shaped) */
export function signersOf(doc: any, attachment: SignableAttachment): any[] {
    const ids = new Set((attachment.signature_ids ?? []).map(Number));
    const current = (doc.signatories ?? []).filter((s: any) => s.signed_at && ids.has(Number(s.signature_id ?? s.signature?.signature_id)));

    return [...current, ...(attachment.earlier_signers ?? [])]
        .sort((a: any, b: any) => new Date(a.signed_at).getTime() - new Date(b.signed_at).getTime());
}

/** Supporting files whose stamped copy is missing signatures given on them */
export function attachmentsNeedingSignedCopy(attachments: SignableAttachment[] = []): SignableAttachment[] {
    return attachments.filter((a) => {
        const signed = a.signature_ids?.length ?? 0;
        const onCopy = a.signed_file_path ? Number(a.signed_copy_signatures || 0) : 0;

        return a.stampable && signed > onCopy;
    });
}
