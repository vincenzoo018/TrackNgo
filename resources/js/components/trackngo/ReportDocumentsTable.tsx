import { Link, router } from '@inertiajs/react';
import { Download, Eye } from 'lucide-react';
import { useMemo, useState } from 'react';
import { SearchInput } from '@/components/trackngo/cart/CartUi';
import { ExportPasswordModal } from '@/components/trackngo/ExportPasswordModal';
import { RushBadge, SeverityPill } from '@/components/trackngo/SeverityPill';
import TablePagination from '@/components/trackngo/TablePagination';
import TabNavigation from '@/components/trackngo/TabNavigation';
import { downloadCsv } from '@/lib/csv';

/** One document of the Reports table (App\Services\Report\ReportDocumentList) */
export type ReportDocumentRow = {
    id: number;
    reference: string;
    title: string | null;
    type: string | null;
    office: string | null;
    office_name: string | null;
    status: string;
    group: 'in_progress' | 'returned' | 'completed' | 'vetoed';
    is_rush: boolean;
    holder: string | null;
    filed_at: string | null;
    updated_at: string | null;
    routed_at: string | null;
    signed_at: string | null;
    reviewed_at: string | null;
    completed_at: string | null;
    /** ARTA due day ('Y-m-d') */
    due_date: string | null;
    /** Still open past its ARTA deadline */
    overdue: boolean;
};

export type ReportDocumentList = { rows: ReportDocumentRow[]; total: number; truncated: boolean; everyone: boolean };

export type ReportListTab = 'all' | 'routed' | 'signed' | 'reviewed' | 'ongoing';

export const REPORT_LIST_TABS: ReportListTab[] = ['all', 'routed', 'signed', 'reviewed', 'ongoing'];

const TAB_LABELS: Record<ReportListTab, string> = { all: 'All', routed: 'Routed', signed: 'Signed', reviewed: 'Reviewed', ongoing: 'Ongoing' };

/** The date shown for each tab: when it was routed / signed / reviewed (by the viewer, or anyone for the Admin) */
const TAB_DATE: Record<ReportListTab, { key: keyof ReportDocumentRow; label: string }> = {
    all: { key: 'updated_at', label: 'Last Update' },
    routed: { key: 'routed_at', label: 'Routed' },
    signed: { key: 'signed_at', label: 'Signed' },
    reviewed: { key: 'reviewed_at', label: 'Reviewed' },
    ongoing: { key: 'updated_at', label: 'Last Update' },
};

const inTab = (row: ReportDocumentRow, tab: ReportListTab): boolean =>
    tab === 'all' ||
    (tab === 'routed' && Boolean(row.routed_at)) ||
    (tab === 'signed' && Boolean(row.signed_at)) ||
    (tab === 'reviewed' && Boolean(row.reviewed_at)) ||
    (tab === 'ongoing' && (row.group === 'in_progress' || row.group === 'returned'));

const formatDate = (iso: string | null) =>
    iso ? new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '—';

type Props = {
    list: ReportDocumentList;
    currentRole: string;
    tab: ReportListTab;
    onTabChange: (tab: ReportListTab) => void;
    /** The applied filters in words, written into the export */
    filterLabel: string;
};

/**
 * Every document behind the Reports figures, in tabs: all of them, those the viewer routed (filed or sent on),
 * signed or reviewed (anyone's for the Admin), and those still ongoing. Rows open the document; the export asks
 * for the document PIN like every other export.
 */
export function ReportDocumentsTable({ list, currentRole, tab, onTabChange, filterLabel }: Props) {
    const [search, setSearch] = useState('');
    const [page, setPage] = useState(1);
    const [pageSize, setPageSize] = useState(20);
    const [exportOpen, setExportOpen] = useState(false);

    const counts = useMemo(() => {
        const result = {} as Record<ReportListTab, number>;

        for (const t of REPORT_LIST_TABS) {
            result[t] = t === 'all' ? list.total : list.rows.filter((row) => inTab(row, t)).length;
        }

        return result;
    }, [list]);

    const rows = useMemo(() => {
        const query = search.trim().toLowerCase();
        const inThisTab = list.rows.filter((row) => inTab(row, tab));
        const found = query
            ? inThisTab.filter((row) => [row.reference, row.title, row.type, row.office_name, row.holder].some((v) => v && v.toLowerCase().includes(query)))
            : inThisTab;

        // Open rush documents first, like every list
        return [...found].sort((a, b) => Number(b.is_rush) - Number(a.is_rush));
    }, [list.rows, tab, search]);

    const dateColumn = TAB_DATE[tab];
    const documentUrl = (row: ReportDocumentRow) => `/${currentRole}/documents/${row.id}`;
    const shown = rows.slice((page - 1) * pageSize, page * pageSize);

    const changeTab = (next: ReportListTab) => {
        setPage(1);
        onTabChange(next);
    };

    const exportCsv = () => {
        const quote = (value: string | number | null | undefined) => `"${String(value ?? '').replace(/"/g, '""')}"`;
        const headers = ['Reference', 'Title', 'Type', 'Office', 'Status', 'With', 'Filed', dateColumn.label].map(quote);
        const lines = rows.map((row) =>
            [row.reference, row.title, row.type, row.office_name, row.status, row.holder, formatDate(row.filed_at), formatDate(row[dateColumn.key] as string | null)].map(quote),
        );
        lines.push([], [quote(`${TAB_LABELS[tab]} documents`), quote(filterLabel)]);
        downloadCsv(`trackngo_${tab}_documents_${new Date().toISOString().slice(0, 10)}.csv`, headers, lines);
    };

    return (
        <div id="documents" className="tng-snap scroll-mt-4 overflow-hidden rounded-xl border border-[var(--tng-slate-200)] bg-white shadow-xs">
            <div className="flex flex-col gap-3 border-b border-slate-100 bg-slate-50/50 p-4 sm:flex-row sm:items-center sm:justify-between">
                <h2 className="text-[18px] font-medium text-[#0066cc] md:text-[20px]">Documents</h2>
                <div className="flex items-center gap-2">
                    <SearchInput
                        value={search}
                        onChange={(value) => {
                            setSearch(value);
                            setPage(1);
                        }}
                        placeholder="Search reference, title, type..."
                        className="sm:w-72"
                    />
                    <button
                        type="button"
                        onClick={() => setExportOpen(true)}
                        disabled={rows.length === 0}
                        title="Export these documents as CSV (asks for your document PIN)"
                        className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 text-[13px] font-medium text-slate-700 shadow-2xs transition-colors hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                        <Download className="h-4 w-4" />
                        Export
                    </button>
                </div>
            </div>

            <div className="px-4 pt-3">
                <TabNavigation
                    tabs={REPORT_LIST_TABS.map((t) => ({ id: t, label: TAB_LABELS[t], count: counts[t] }))}
                    activeTab={tab}
                    onChange={changeTab}
                    ariaLabel="Document groups"
                />
            </div>

            <div className="w-full overflow-x-auto">
                <table className="w-full border-collapse text-left text-[13px] text-slate-700">
                    <thead className="border-b border-[var(--tng-slate-200)] bg-[var(--tng-slate-50)] text-slate-600">
                        <tr>
                            {['Reference', 'Title', 'Type', 'Office', 'Status', 'Filed', dateColumn.label].map((label) => (
                                <th key={label} className="whitespace-nowrap px-4 py-3 text-[14px] font-normal">
                                    {label}
                                </th>
                            ))}
                            <th className="whitespace-nowrap px-4 py-3 text-right text-[14px] font-normal">Actions</th>
                        </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                        {shown.length === 0 ? (
                            <tr>
                                <td colSpan={8} className="px-4 py-12 text-center text-sm text-slate-500">
                                    {search ? 'No documents match the search.' : 'No documents for these filters.'}
                                </td>
                            </tr>
                        ) : (
                            shown.map((row) => (
                                <tr
                                    key={row.id}
                                    // The whole row opens the document (the reference and the eye are links too)
                                    onClick={(event) => {
                                        if (!(event.target as HTMLElement).closest('a, button')) {
                                            router.visit(documentUrl(row));
                                        }
                                    }}
                                    className="cursor-pointer transition-colors hover:bg-blue-50/40"
                                >
                                    <td className="whitespace-nowrap px-4 py-3">
                                        <Link href={documentUrl(row)} className="font-medium text-[#0066cc] hover:underline">
                                            {row.reference}
                                        </Link>
                                    </td>
                                    <td className="max-w-[18rem] px-4 py-3">
                                        <div className="flex items-center gap-2">
                                            <span className="truncate" title={row.title ?? ''}>
                                                {row.title}
                                            </span>
                                            {row.is_rush && <RushBadge />}
                                        </div>
                                    </td>
                                    <td className="whitespace-nowrap px-4 py-3">{row.type ?? '—'}</td>
                                    <td className="whitespace-nowrap px-4 py-3" title={row.office_name ?? ''}>
                                        {row.office ?? '—'}
                                    </td>
                                    <td className="whitespace-nowrap px-4 py-3">
                                        <SeverityPill status={row.status} />
                                        {row.holder && <p className="mt-1 text-[12px] text-slate-500">With {row.holder}</p>}
                                    </td>
                                    <td className="whitespace-nowrap px-4 py-3">{formatDate(row.filed_at)}</td>
                                    <td className="whitespace-nowrap px-4 py-3">{formatDate(row[dateColumn.key] as string | null)}</td>
                                    <td className="whitespace-nowrap px-4 py-3 text-right">
                                        <Link
                                            href={documentUrl(row)}
                                            title="View document"
                                            aria-label={`View ${row.reference}`}
                                            className="inline-flex rounded p-1 text-slate-400 transition-colors hover:bg-slate-100/70 hover:text-[#0066cc] focus:outline-none focus:ring-2 focus:ring-[#0066cc]/40"
                                        >
                                            <Eye className="h-[18px] w-[18px]" />
                                        </Link>
                                    </td>
                                </tr>
                            ))
                        )}
                    </tbody>
                </table>
            </div>

            {rows.length > 0 && (
                <TablePagination
                    currentPage={page}
                    pageSize={pageSize}
                    totalItems={rows.length}
                    onPageChange={setPage}
                    onPageSizeChange={(size) => {
                        setPageSize(size);
                        setPage(1);
                    }}
                    itemLabel="documents"
                />
            )}
            {list.truncated && (
                <p className="border-t border-slate-100 px-4 py-2 text-[12px] text-slate-500">
                    Showing the latest {list.rows.length.toLocaleString()} of {list.total.toLocaleString()}. Narrow the filed dates to see the rest.
                </p>
            )}

            {/* Exports ask for the document PIN, like every other export */}
            <ExportPasswordModal isOpen={exportOpen} onClose={() => setExportOpen(false)} documentId={0} onSuccess={exportCsv} />
        </div>
    );
}
