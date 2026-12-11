import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import type { PDFFont, PDFPage, RGB } from 'pdf-lib';
import type { ReportDocumentRow } from '@/components/trackngo/ReportDocumentsTable';
import { FILING_UNIT_LABEL, OFFICE_STATUS_LABEL, formatNumber } from '@/lib/report-figures';
import type { ReportFigures } from '@/lib/report-figures';

/**
 * The downloaded Dashboard / Reports report: a formal A4 document (letterhead, report details, findings, numbered
 * tables, the document list, notes and sign-off lines) or the same sections as a spreadsheet (CSV). It is laid out
 * for reading on paper, not a picture of the page, and its text stays searchable.
 */
export type ReportExportInput = {
    figures: ReportFigures;
    rows: ReportDocumentRow[];
    /** Documents matching the filters (the list may hold fewer: the latest 2,000) */
    totalRows: number;
    /** Admin / CART: every office's documents; otherwise those involving the person */
    everyone: boolean;
    /** "All offices" or the person's office */
    scope: string;
    /** The applied filters in words */
    filters: { label: string; value: string }[];
    preparedBy: { name: string; role: string; office: string };
};

type Table = { columns: Column[]; rows: string[][]; total?: string[]; bars?: Bar[] };
type Column = { header: string; width: number; align?: 'left' | 'right' };
/** A bar drawn in a cell: the share (0–1) of the column width, in a colour */
type Bar = { column: number; share: number; color: string } | null;

/** The sections both formats share, every number already in words or figures */
function sections(input: ReportExportInput) {
    const { figures, rows } = input;
    const t = figures.totals;
    const unit = FILING_UNIT_LABEL[figures.filings.unit];
    const pct = (value: number) => `${formatNumber(value)}%`;
    const days = (value: number | null) => (value === null ? '—' : formatNumber(value));
    const filingMax = Math.max(1, ...figures.filings.rows.map((r) => r.count));

    const status: Table = {
        columns: [
            { header: 'Status', width: 150 },
            { header: 'Documents', width: 70, align: 'right' },
            { header: 'Share', width: 60, align: 'right' },
            { header: '', width: 231 },
        ],
        rows: figures.status.map((p) => [p.label, p.count.toLocaleString(), pct(p.percent), '']),
        total: ['Total', t.documents.toLocaleString(), t.documents > 0 ? '100%' : '0%', ''],
        bars: figures.status.map((p) => ({ column: 3, share: p.percent / 100, color: p.color })),
    };

    const deadlines: Table = {
        columns: [
            { header: 'Measure', width: 250 },
            { header: 'Number', width: 70, align: 'right' },
            { header: 'Out of', width: 191 },
        ],
        rows: [
            ['Documents with an ARTA deadline', t.with_deadline.toLocaleString(), `${t.documents.toLocaleString()} documents filed`],
            ['On time (finished by the due day, or not yet due)', t.on_time.toLocaleString(), t.on_time_rate === null ? '—' : `${pct(t.on_time_rate)} of those with a deadline`],
            ['Finished after the due day', t.finished_late.toLocaleString(), `${t.with_deadline.toLocaleString()} with a deadline`],
            ['Still open past the due day (overdue)', t.overdue.toLocaleString(), `${t.with_deadline.toLocaleString()} with a deadline`],
            ['Open and due within 2 days', t.due_soon.toLocaleString(), `${(t.in_progress + t.returned).toLocaleString()} open documents`],
            ['Average working days, filing to completion', days(t.avg_days_taken), `${t.timed_complete.toLocaleString()} completed documents`],
            ['Average working days allowed (ARTA)', days(t.avg_days_allowed), `the same completed documents`],
        ],
    };

    const filings: Table = {
        columns: [
            { header: unit, width: 170 },
            { header: 'Documents filed', width: 90, align: 'right' },
            { header: '', width: 251 },
        ],
        rows: figures.filings.rows.map((r) => [r.full, r.count.toLocaleString(), '']),
        total: ['Total', figures.filings.rows.reduce((sum, r) => sum + r.count, 0).toLocaleString(), ''],
        bars: figures.filings.rows.map((r) => (r.count > 0 ? { column: 2, share: r.count / filingMax, color: '#0066cc' } : null)),
    };

    const offices: Table = {
        columns: [
            { header: 'Office', width: 118 },
            { header: 'Filed', width: 36, align: 'right' },
            { header: 'Completed', width: 50, align: 'right' },
            { header: 'Open', width: 34, align: 'right' },
            { header: 'Avg. days taken', width: 52, align: 'right' },
            { header: 'Avg. days allowed', width: 54, align: 'right' },
            { header: 'Open now with office', width: 56, align: 'right' },
            { header: 'Overdue among them', width: 52, align: 'right' },
            { header: 'Standing', width: 59 },
        ],
        rows: figures.offices.map((o) => [
            o.name,
            o.filed.toLocaleString(),
            o.completed.toLocaleString(),
            o.open.toLocaleString(),
            days(o.avg_days_taken),
            days(o.avg_days_allowed),
            o.holding.toLocaleString(),
            o.holding_overdue.toLocaleString(),
            OFFICE_STATUS_LABEL[o.status],
        ]),
    };

    const documents: Table = {
        columns: [
            { header: 'No.', width: 22, align: 'right' },
            { header: 'Reference', width: 72 },
            { header: 'Title', width: 117 },
            { header: 'Type', width: 62 },
            { header: 'Office', width: 44 },
            { header: 'Status', width: 64 },
            { header: 'Filed', width: 56 },
            { header: 'Completed / Due', width: 74 },
        ],
        rows: rows.map((row, index) => [
            String(index + 1),
            row.reference,
            row.title ?? '—',
            row.type ?? '—',
            row.office ?? '—',
            statusLabel(row),
            formatDate(row.filed_at),
            row.completed_at ? `Done ${formatDate(row.completed_at)}` : row.due_date ? `Due ${formatDate(`${row.due_date}T00:00:00`)}` : '—',
        ]),
    };

    const notes = [
        'Days are working days: Saturdays, Sundays and the dates in the Holiday Calendar are not counted (RA 11032). Ordinances and resolutions count calendar days.',
        'On time: finished on or before the ARTA due day, or still open and not yet past it. Overdue: still open after the due day.',
        'Days taken run from filing to completion and are averaged over completed documents; days allowed are the ARTA deadlines of the same documents.',
        `Open now with office: documents still in process or returned that the office holds at the time of this report. Offices are listed by where documents are overdue first.`,
        input.everyone
            ? 'The figures cover the documents of every office that match the filters above.'
            : 'The figures cover the documents involving the person who generated this report that match the filters above.',
    ];

    return { status, deadlines, filings, offices, documents, notes, unit };
}

const formatDate = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '—');

/** "In review", "Completed", with "Overdue" while past the deadline */
function statusLabel(row: ReportDocumentRow): string {
    const words = row.status.replace(/_/g, ' ').toLowerCase();
    const label = words.charAt(0).toUpperCase() + words.slice(1);

    return row.overdue ? `${label} (overdue)` : label;
}

function reportNumber(now: Date): string {
    const pad = (n: number) => String(n).padStart(2, '0');

    return `TNG-RPT-${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}`;
}

function fileName(input: ReportExportInput, extension: string): string {
    const { from, to } = input.figures.period;

    return `TrackNGo_Report_${from}_to_${to}.${extension}`;
}

function save(blob: Blob, name: string): void {
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = name;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// ── Spreadsheet (CSV) ────────────────────────────────────────────────────────────────────────────────────────────

export function downloadReportCsv(input: ReportExportInput): void {
    const now = new Date();
    const s = sections(input);
    const cell = (value: string | number) => `"${String(value).replace(/"/g, '""')}"`;
    const lines: string[] = [];
    const line = (...cells: (string | number)[]) => lines.push(cells.map(cell).join(','));
    const table = (title: string, data: Table) => {
        lines.push('');
        line(title);
        line(...data.columns.filter((c) => c.header).map((c) => c.header));
        const width = data.columns.filter((c) => c.header).length;
        data.rows.forEach((row) => line(...row.slice(0, width)));

        if (data.total) {
            line(...data.total.slice(0, width));
        }
    };

    line('DOCUMENT TRACKING REPORT');
    line('City Government of Mati · TrackNGo Document Tracking System');
    line('Report No.', reportNumber(now));
    line('Coverage', `Documents filed ${input.figures.period.label}`);
    line('Office', input.scope);
    input.filters.filter((f) => f.label !== 'Filed' && f.label !== 'Department').forEach((f) => line(f.label, f.value));
    line('Prepared by', `${input.preparedBy.name}, ${input.preparedBy.role} (${input.preparedBy.office})`);
    line('Generated', now.toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' }));

    lines.push('');
    line('SUMMARY OF FINDINGS');
    input.figures.findings.forEach((finding) => line(finding));

    table('1. DOCUMENTS BY STATUS', s.status);
    table('2. ARTA DEADLINES', s.deadlines);
    table(`3. DOCUMENTS FILED PER ${s.unit.toUpperCase()}`, s.filings);
    table('4. OFFICES', s.offices);
    table(`5. DOCUMENT LIST (${input.rows.length.toLocaleString()}${input.totalRows > input.rows.length ? ` of ${input.totalRows.toLocaleString()}, the latest` : ''})`, s.documents);

    lines.push('');
    line('NOTES');
    s.notes.forEach((note) => line(note));

    // A byte-order mark so spreadsheet programs read the dashes and accents correctly
    save(new Blob(['﻿' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' }), fileName(input, 'csv'));
}

// ── PDF ──────────────────────────────────────────────────────────────────────────────────────────────────────────

const PAGE: [number, number] = [595.28, 841.89];
const MARGIN = 42;
const WIDTH = PAGE[0] - MARGIN * 2;
const BOTTOM = MARGIN + 26;
const NAVY = '#0b2e59';
const BLUE = '#0066cc';
const INK = '#1e293b';
const MUTED = '#64748b';
const RULE = '#d5dde8';
const HEAD_FILL = '#e8eef7';
const ZEBRA = '#f7f9fc';

const color = (hex: string): RGB => {
    const n = parseInt(hex.slice(1), 16);

    return rgb(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255);
};

/** The standard PDF fonts only hold the Windows-1252 letters: anything else becomes "?" instead of failing the file */
const WIN_ANSI_EXTRA = '€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ';
const safe = (text: string) =>
    Array.from(text.replace(/[\r\n\t]+/g, ' '))
        .map((ch) => {
            const code = ch.codePointAt(0) ?? 63;

            return (code >= 0x20 && code <= 0x7e) || (code >= 0xa0 && code <= 0xff) || WIN_ANSI_EXTRA.includes(ch) ? ch : '?';
        })
        .join('');

class Layout {
    pages: PDFPage[] = [];
    page!: PDFPage;
    y = 0;

    constructor(
        private doc: PDFDocument,
        public regular: PDFFont,
        public bold: PDFFont,
        private runningTitle: string,
    ) {}

    newPage(): void {
        this.page = this.doc.addPage(PAGE);
        this.pages.push(this.page);
        this.y = PAGE[1] - MARGIN;

        // Pages after the first carry the report's name at the top
        if (this.pages.length > 1) {
            this.text(this.runningTitle, MARGIN, this.y - 8, 8, this.regular, MUTED);
            this.textRight('City Government of Mati', MARGIN + WIDTH, this.y - 8, 8, this.regular, MUTED);
            this.line(MARGIN, this.y - 14, MARGIN + WIDTH, this.y - 14, 0.5, RULE);
            this.y -= 28;
        }
    }

    /** Room for $height more, or a new page */
    ensure(height: number): void {
        if (this.y - height < BOTTOM) {
            this.newPage();
        }
    }

    text(text: string, x: number, y: number, size: number, font: PDFFont, hex = INK): void {
        this.page.drawText(safe(text), { x, y, size, font, color: color(hex) });
    }

    textRight(text: string, right: number, y: number, size: number, font: PDFFont, hex = INK): void {
        this.text(text, right - font.widthOfTextAtSize(safe(text), size), y, size, font, hex);
    }

    textCenter(text: string, y: number, size: number, font: PDFFont, hex = INK): void {
        this.text(text, MARGIN + (WIDTH - font.widthOfTextAtSize(safe(text), size)) / 2, y, size, font, hex);
    }

    line(x1: number, y1: number, x2: number, y2: number, thickness: number, hex: string): void {
        this.page.drawLine({ start: { x: x1, y: y1 }, end: { x: x2, y: y2 }, thickness, color: color(hex) });
    }

    box(x: number, y: number, width: number, height: number, hex: string): void {
        this.page.drawRectangle({ x, y, width, height, color: color(hex) });
    }

    /** Lines of $text that fit $width */
    wrap(text: string, font: PDFFont, size: number, width: number): string[] {
        const words = safe(text).split(' ').filter(Boolean);
        const lines: string[] = [];
        let current = '';

        for (let word of words) {
            // A word wider than the column is broken where it must be
            while (font.widthOfTextAtSize(word, size) > width) {
                let cut = word.length - 1;

                while (cut > 1 && font.widthOfTextAtSize(word.slice(0, cut), size) > width) {
                    cut--;
                }

                if (current) {
                    lines.push(current);
                    current = '';
                }

                lines.push(word.slice(0, cut));
                word = word.slice(cut);
            }

            const next = current ? `${current} ${word}` : word;

            if (font.widthOfTextAtSize(next, size) <= width) {
                current = next;
            } else {
                lines.push(current);
                current = word;
            }
        }

        if (current) {
            lines.push(current);
        }

        return lines.length ? lines : [''];
    }

    paragraph(text: string, size: number, font: PDFFont, hex = INK, indent = 0): void {
        const lineHeight = size * 1.35;

        for (const line of this.wrap(text, font, size, WIDTH - indent)) {
            this.ensure(lineHeight);
            this.text(line, MARGIN + indent, this.y - size, size, font, hex);
            this.y -= lineHeight;
        }
    }

    /** A section heading (numbered unless $number is null), kept with the start of what follows */
    heading(number: string | null, title: string, note?: string): void {
        this.ensure(64);
        this.y -= 14;

        if (number) {
            this.box(MARGIN, this.y - 16, 18, 16, NAVY);
            this.text(number, MARGIN + 9 - this.bold.widthOfTextAtSize(number, 9) / 2, this.y - 11.5, 9, this.bold, '#ffffff');
        }

        this.text(title, MARGIN + (number ? 26 : 0), this.y - 12, 11, this.bold, NAVY);

        if (note) {
            this.textRight(note, MARGIN + WIDTH, this.y - 12, 8, this.regular, MUTED);
        }

        this.line(MARGIN, this.y - 20, MARGIN + WIDTH, this.y - 20, 0.75, NAVY);
        this.y -= 28;
    }

    table({ columns, rows, total, bars }: Table, size = 8.5): void {
        const pad = 4;
        const lineHeight = size * 1.3;

        const drawRow = (cells: string[], font: PDFFont, fill: string | null, bar: Bar | undefined, borderAbove = false) => {
            const wrapped = cells.map((cell, i) => this.wrap(cell, font, size, columns[i].width - pad * 2));
            const height = Math.max(...wrapped.map((lines) => lines.length)) * lineHeight + pad * 2;

            if (this.y - height < BOTTOM) {
                this.newPage();
                drawHeader();
            }

            if (fill) {
                this.box(MARGIN, this.y - height, WIDTH, height, fill);
            }

            if (borderAbove) {
                this.line(MARGIN, this.y, MARGIN + WIDTH, this.y, 0.75, MUTED);
            }

            let x = MARGIN;
            wrapped.forEach((lines, i) => {
                const column = columns[i];
                lines.forEach((line, n) => {
                    const baseline = this.y - pad - size * 0.85 - n * lineHeight;

                    if (column.align === 'right') {
                        this.textRight(line, x + column.width - pad, baseline, size, font);
                    } else {
                        this.text(line, x + pad, baseline, size, font);
                    }
                });

                if (bar && bar.column === i && bar.share > 0) {
                    this.box(x + pad, this.y - height / 2 - 3, Math.max(1.5, (column.width - pad * 2) * Math.min(1, bar.share)), 6, bar.color);
                }

                x += column.width;
            });

            this.line(MARGIN, this.y - height, MARGIN + WIDTH, this.y - height, 0.5, RULE);
            this.y -= height;
        };

        const drawHeader = () => drawRow(columns.map((c) => c.header), this.bold, HEAD_FILL, undefined);

        this.ensure(lineHeight * 4 + pad * 4);
        drawHeader();
        rows.forEach((row, index) => drawRow(row, this.regular, index % 2 === 1 ? ZEBRA : null, bars?.[index] ?? undefined));

        if (total) {
            drawRow(total, this.bold, null, undefined, true);
        }

        this.y -= 6;
    }
}

export async function downloadReportPdf(input: ReportExportInput): Promise<void> {
    const now = new Date();
    const number = reportNumber(now);
    const s = sections(input);
    const { figures } = input;

    const doc = await PDFDocument.create();
    doc.setTitle(`Document Tracking Report, ${figures.period.label}`);
    doc.setSubject(`Documents filed ${figures.period.label}`);
    doc.setAuthor(input.preparedBy.name);
    doc.setCreator('TrackNGo');
    doc.setProducer('TrackNGo');
    doc.setCreationDate(now);

    const regular = await doc.embedFont(StandardFonts.Helvetica);
    const bold = await doc.embedFont(StandardFonts.HelveticaBold);
    const layout = new Layout(doc, regular, bold, `Document Tracking Report · ${figures.period.label}`);
    layout.newPage();

    // ── Letterhead ──
    layout.textCenter('Republic of the Philippines', layout.y - 9, 9, regular, MUTED);
    layout.textCenter('Province of Davao Oriental', layout.y - 21, 9, regular, MUTED);
    layout.textCenter('CITY GOVERNMENT OF MATI', layout.y - 38, 14, bold, NAVY);
    layout.textCenter('TrackNGo Document Tracking System', layout.y - 51, 9, regular, BLUE);
    layout.y -= 60;
    layout.line(MARGIN, layout.y, MARGIN + WIDTH, layout.y, 1.5, NAVY);
    layout.line(MARGIN, layout.y - 3, MARGIN + WIDTH, layout.y - 3, 0.5, NAVY);
    layout.y -= 26;

    layout.textCenter('DOCUMENT TRACKING REPORT', layout.y - 14, 16, bold, NAVY);
    layout.textCenter(`Documents filed ${figures.period.label}`, layout.y - 30, 10, regular, INK);
    layout.y -= 46;

    // ── Report details ──
    const details: [string, string][] = [
        ['Report No.', number],
        ['Coverage', `Documents filed ${figures.period.label}${figures.period.filtered ? '' : ' (first filing to the date of this report)'}`],
        ['Office', input.scope],
        ...input.filters.filter((f) => f.label !== 'Filed' && f.label !== 'Department').map((f): [string, string] => [f.label, f.value]),
        ['Prepared by', `${input.preparedBy.name}, ${input.preparedBy.role} · ${input.preparedBy.office}`],
        ['Generated', now.toLocaleString('en-US', { dateStyle: 'long', timeStyle: 'short' })],
    ];
    const detailHeight = details.length * 14 + 14;
    layout.box(MARGIN, layout.y - detailHeight, WIDTH, detailHeight, '#f4f7fb');
    layout.box(MARGIN, layout.y - detailHeight, 3, detailHeight, BLUE);
    details.forEach(([label, value], i) => {
        const y = layout.y - 18 - i * 14;
        layout.text(label, MARGIN + 14, y, 8.5, bold, MUTED);
        layout.text(layout.wrap(value, regular, 9, WIDTH - 120)[0], MARGIN + 104, y, 9, regular, INK);
    });
    layout.y -= detailHeight + 8;

    // ── Findings ──
    layout.heading(null, 'Summary of Findings');
    figures.findings.forEach((finding) => {
        layout.ensure(14);
        layout.text('•', MARGIN + 4, layout.y - 9.5, 9.5, bold, BLUE);
        layout.paragraph(finding, 9.5, regular, INK, 16);
        layout.y -= 3;
    });

    layout.heading('1', 'Documents by Status', `${figures.totals.documents.toLocaleString()} documents`);
    layout.table(s.status);

    layout.heading('2', 'ARTA Deadlines');
    layout.table(s.deadlines);

    layout.heading('3', `Documents Filed per ${s.unit}`, figures.period.label);
    layout.table(s.filings);

    layout.heading('4', 'Offices', 'Working days');

    if (s.offices.rows.length) {
        layout.table(s.offices, 8);
    } else {
        layout.paragraph('No office has documents for these filters.', 9, regular, MUTED);
    }

    const listNote = input.totalRows > input.rows.length ? `The latest ${input.rows.length.toLocaleString()} of ${input.totalRows.toLocaleString()}` : `${input.rows.length.toLocaleString()} documents`;
    layout.heading('5', 'Document List', listNote);

    if (s.documents.rows.length) {
        layout.table(s.documents, 7.5);
    } else {
        layout.paragraph('No documents for these filters.', 9, regular, MUTED);
    }

    // ── Notes, kept on one page with the sign-off lines ──
    const noteLines = s.notes.reduce((count, note) => count + layout.wrap(note, regular, 8, WIDTH - 14).length, 0);
    layout.ensure(25 + noteLines * 8 * 1.35 + s.notes.length + 110);
    layout.y -= 10;
    layout.text('Notes', MARGIN, layout.y - 9, 9, bold, NAVY);
    layout.y -= 15;
    s.notes.forEach((note, i) => {
        layout.ensure(12);
        layout.text(`${i + 1}.`, MARGIN, layout.y - 8, 8, regular, MUTED);
        layout.paragraph(note, 8, regular, MUTED, 14);
        layout.y -= 1;
    });

    // ── Sign-off ──
    layout.ensure(96);
    layout.y -= 26;
    const half = WIDTH / 2;
    [
        { title: 'Prepared by:', name: input.preparedBy.name, role: `${input.preparedBy.role}, ${input.preparedBy.office}` },
        { title: 'Noted by:', name: '', role: 'Head of Office' },
    ].forEach((block, i) => {
        const x = MARGIN + i * half;
        layout.text(block.title, x, layout.y - 9, 9, regular, MUTED);
        layout.line(x, layout.y - 46, x + half - 40, layout.y - 46, 0.75, INK);

        if (block.name) {
            layout.text(block.name.toUpperCase(), x, layout.y - 58, 9, bold, INK);
        } else {
            layout.text('Signature over printed name', x, layout.y - 58, 8, regular, MUTED);
        }

        layout.text(layout.wrap(block.role, regular, 8, half - 40)[0], x, layout.y - 70, 8, regular, MUTED);
    });
    layout.y -= 80;

    // ── Footer on every page ──
    layout.pages.forEach((page, index) => {
        layout.page = page;
        layout.line(MARGIN, MARGIN + 12, MARGIN + WIDTH, MARGIN + 12, 0.5, RULE);
        layout.text(`TrackNGo · Report No. ${number} · Generated ${now.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}`, MARGIN, MARGIN, 7.5, regular, MUTED);
        layout.textRight(`Page ${index + 1} of ${layout.pages.length}`, MARGIN + WIDTH, MARGIN, 7.5, regular, MUTED);
    });

    const bytes = await doc.save();
    save(new Blob([bytes as BlobPart], { type: 'application/pdf' }), fileName(input, 'pdf'));
}
