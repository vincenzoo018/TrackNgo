/** The Dashboard / Reports figures (App\Services\Report\ReportFigures): exact counts, never estimates */
export type ReportPeriod = {
    /** 'Y-m-d' */
    from: string;
    to: string;
    /** Whether the dates come from the filter (otherwise: first filing to today) */
    filtered: boolean;
    /** "Nov 3 – Dec 11, 2026" */
    label: string;
};

export type ReportTotals = {
    documents: number;
    in_progress: number;
    returned: number;
    completed: number;
    vetoed: number;
    /** Documents with an ARTA deadline, and how they stand against it */
    with_deadline: number;
    on_time: number;
    late: number;
    finished_late: number;
    /** Still open past the deadline (the lists' Overdue tab) */
    overdue: number;
    /** Open, due today or within 2 days */
    due_soon: number;
    on_time_rate: number | null;
    /** Completed documents with filing and completion dates */
    timed_complete: number;
    /** Working days from filing to completion, on average (null: nothing completed) */
    avg_days_taken: number | null;
    avg_days_allowed: number | null;
};

export type ReportStatusPart = { key: 'completed' | 'in_progress' | 'returned' | 'vetoed'; label: string; color: string; count: number; percent: number };

export type ReportFilingRow = { start: string; label: string; full: string; count: number };

export type ReportOfficeRow = {
    id: number;
    name: string;
    code: string;
    filed: number;
    completed: number;
    open: number;
    timed_complete: number;
    avg_days_taken: number | null;
    avg_days_allowed: number | null;
    /** Open documents now with the office, and how many of them are overdue */
    holding: number;
    holding_overdue: number;
    status: 'delayed' | 'slow' | 'on_track';
};

export type ReportFigures = {
    period: ReportPeriod;
    totals: ReportTotals;
    status: ReportStatusPart[];
    filings: { unit: 'day' | 'week' | 'month'; rows: ReportFilingRow[] };
    offices: ReportOfficeRow[];
    /** Plain-language findings, every number taken from the figures above */
    findings: string[];
};

export const EMPTY_FIGURES: ReportFigures = {
    period: { from: '', to: '', filtered: false, label: '' },
    totals: {
        documents: 0, in_progress: 0, returned: 0, completed: 0, vetoed: 0, with_deadline: 0, on_time: 0, late: 0, finished_late: 0,
        overdue: 0, due_soon: 0, on_time_rate: null, timed_complete: 0, avg_days_taken: null, avg_days_allowed: null,
    },
    status: [],
    filings: { unit: 'day', rows: [] },
    offices: [],
    findings: [],
};

export const OFFICE_STATUS_LABEL: Record<ReportOfficeRow['status'], string> = { delayed: 'Delayed', slow: 'Slower than allowed', on_track: 'On track' };

/** "1 document" / "12 documents" */
export const documentsLabel = (count: number) => `${count.toLocaleString()} ${count === 1 ? 'document' : 'documents'}`;

/** "2.5 days" / "1 day"; "—" without a figure */
export const daysLabel = (days: number | null) => (days === null ? '—' : `${formatNumber(days)} ${days === 1 ? 'day' : 'days'}`);

/** One decimal at most: 2.5, 3 */
export const formatNumber = (value: number) => (Number.isInteger(value) ? value.toLocaleString() : value.toFixed(1));

/** "Day" / "Week" / "Month" of the filings chart */
export const FILING_UNIT_LABEL: Record<ReportFigures['filings']['unit'], string> = { day: 'Day', week: 'Week', month: 'Month' };
