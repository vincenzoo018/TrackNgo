import { Head, router } from '@inertiajs/react';
import { AlertTriangle, BarChart3, CheckCircle2, Clock } from 'lucide-react';
import { useMemo, useState } from 'react';
import { SearchInput } from '@/components/trackngo/cart/CartUi';
import { ReportCharts } from '@/components/trackngo/ReportCharts';
import { ReportDocumentsTable, REPORT_LIST_TABS } from '@/components/trackngo/ReportDocumentsTable';
import type { ReportDocumentList, ReportListTab } from '@/components/trackngo/ReportDocumentsTable';
import { ReportDownload } from '@/components/trackngo/ReportDownload';
import { ReportFilters, filterParts, filterSummary } from '@/components/trackngo/ReportFilters';
import type { FilterOption, ReportFilterValues } from '@/components/trackngo/ReportFilters';
import { StatCard } from '@/components/trackngo/StatCard';
import TrackngoLayout from '@/layouts/trackngo/TrackngoLayout';
import { EMPTY_FIGURES, OFFICE_STATUS_LABEL, documentsLabel, formatNumber } from '@/lib/report-figures';
import type { ReportFigures, ReportOfficeRow } from '@/lib/report-figures';
import { cn } from '@/lib/utils';

interface ReportsProps {
    figures: ReportFigures;
    isFullAccess: boolean;
    currentRole: string;
    userRoleName: string;
    userName: string;
    userDepartment: string;
    filters: ReportFilterValues;
    departments: FilterOption[];
    documentTypes: FilterOption[];
    statusOptions: FilterOption[];
    /** The documents behind the figures, with the viewer's part (routed / signed / reviewed) */
    documentList: ReportDocumentList;
}

const STANDING_STYLE: Record<ReportOfficeRow['status'], string> = {
    delayed: 'border-red-200 bg-red-50 text-red-700',
    slow: 'border-amber-200 bg-amber-50 text-amber-700',
    on_track: 'border-emerald-200 bg-emerald-50 text-emerald-700',
};

const STANDING_ICON = { delayed: AlertTriangle, slow: Clock, on_track: CheckCircle2 };

export default function ReportsIndex({
    figures = EMPTY_FIGURES,
    isFullAccess = false,
    currentRole = 'admin',
    userRoleName = 'User',
    userName = 'User',
    userDepartment = 'LGU Mati',
    filters = { range: 'all', department: 'all', from: null, to: null, type: null, status: null },
    departments = [],
    documentTypes = [],
    statusOptions = [],
    documentList = { rows: [], total: 0, truncated: false, everyone: false },
}: ReportsProps) {
    const [officeSearch, setOfficeSearch] = useState('');
    // The document table's tab (?list=routed), kept in the address
    const [listTab, setListTab] = useState<ReportListTab>(() => {
        const requested = typeof window !== 'undefined' ? new URLSearchParams(window.location.search).get('list') : null;

        return REPORT_LIST_TABS.includes(requested as ReportListTab) ? (requested as ReportListTab) : 'all';
    });
    const t = figures.totals;
    const filterLabel = filterSummary(filters, documentTypes, statusOptions, departments);
    const department = departments.find((d) => String(d.id) === String(filters.department));

    // Applied filters reload the figures and documents; the table keeps its tab
    const applyFilters = (query: Record<string, string>) => {
        router.get(window.location.pathname, listTab === 'all' ? query : { ...query, list: listTab }, { preserveState: true, preserveScroll: true, replace: true });
    };

    const changeListTab = (tab: ReportListTab) => {
        setListTab(tab);
        const url = new URL(window.location.href);

        if (tab === 'all') {
            url.searchParams.delete('list');
        } else {
            url.searchParams.set('list', tab);
        }

        window.history.replaceState(window.history.state, '', url.toString());
    };

    const offices = useMemo(() => {
        const query = officeSearch.trim().toLowerCase();

        return query ? figures.offices.filter((o) => o.name.toLowerCase().includes(query) || o.code.toLowerCase().includes(query)) : figures.offices;
    }, [figures.offices, officeSearch]);

    return (
        <TrackngoLayout>
            <Head title="Reports — TrackNGo Mati" />

            <div className="space-y-5 pb-12">
                <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
                    <div>
                        <h1 className="text-[20px] font-bold text-[var(--tng-slate-900)]">Reports</h1>
                        <p className="mt-0.5 text-sm text-[var(--tng-slate-500)]">
                            {isFullAccess ? (department?.name ?? 'All offices') : userDepartment} · {figures.period.label}
                        </p>
                    </div>
                    <ReportDownload
                        input={() => ({
                            figures,
                            rows: documentList.rows,
                            totalRows: documentList.total,
                            everyone: documentList.everyone,
                            scope: isFullAccess ? String(department?.name ?? 'All offices') : userDepartment,
                            filters: filterParts(filters, documentTypes, statusOptions, departments),
                            preparedBy: { name: userName, role: userRoleName, office: userDepartment },
                        })}
                    />
                </div>

                <ReportFilters
                    filters={filters}
                    documentTypes={documentTypes}
                    statusOptions={statusOptions}
                    departments={departments}
                    isFullAccess={isFullAccess}
                    onApply={applyFilters}
                />

                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4 lg:gap-5">
                    <StatCard title="Documents" value={t.documents} sublabel={`${t.completed} completed · ${t.in_progress + t.returned} open`} icon={BarChart3} />
                    <StatCard
                        title="On Time"
                        value={t.on_time_rate === null ? '—' : `${formatNumber(t.on_time_rate)}%`}
                        sublabel={t.with_deadline > 0 ? `${t.on_time} of ${t.with_deadline} within the ARTA deadline` : 'No ARTA deadlines'}
                        icon={CheckCircle2}
                    />
                    <StatCard
                        title="Past Deadline"
                        value={t.overdue}
                        sublabel={`Still open · ${t.finished_late} finished late`}
                        icon={AlertTriangle}
                        tone="alert"
                    />
                    <StatCard
                        title="Avg. Turnaround"
                        value={t.avg_days_taken === null ? '—' : `${formatNumber(t.avg_days_taken)} days`}
                        sublabel={t.avg_days_taken === null ? 'No completed documents' : `Working days · ${documentsLabel(t.timed_complete)} completed`}
                        icon={Clock}
                    />
                </div>

                <section className="rounded-xl border border-[var(--tng-slate-200)] bg-white p-5 shadow-xs">
                    <h2 className="text-sm font-semibold text-slate-900">Findings</h2>
                    <ul className="mt-2 grid grid-cols-1 gap-x-6 gap-y-1.5 md:grid-cols-2">
                        {figures.findings.map((finding) => (
                            <li key={finding} className="flex items-start gap-2 text-[13px] leading-relaxed text-slate-600">
                                <span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--tng-blue-500)]" />
                                {finding}
                            </li>
                        ))}
                    </ul>
                </section>

                {/* The documents behind the figures: all, routed, signed, reviewed, ongoing; each row opens the document */}
                <ReportDocumentsTable list={documentList} currentRole={currentRole} tab={listTab} onTabChange={changeListTab} filterLabel={filterLabel} />

                <ReportCharts figures={figures} />

                {/* Every office's figures (the days chart shows the first eight) */}
                <div className="tng-snap overflow-hidden rounded-xl border border-[var(--tng-slate-200)] bg-white shadow-xs">
                    <div className="flex flex-col justify-between gap-3 border-b border-slate-100 bg-slate-50/50 p-4 sm:flex-row sm:items-center">
                        <div>
                            <h2 className="text-[18px] font-medium text-[#0066cc] md:text-[20px]">Offices</h2>
                            <p className="mt-0.5 text-xs text-slate-500">Documents filed by each office and the open ones it holds now · working days</p>
                        </div>
                        <SearchInput value={officeSearch} onChange={setOfficeSearch} placeholder="Search offices..." className="sm:w-64" />
                    </div>

                    <div className="w-full overflow-x-auto">
                        <table className="w-full border-collapse text-left text-[13px] text-slate-700">
                            <thead className="border-b border-[var(--tng-slate-200)] bg-[var(--tng-slate-50)] text-slate-600">
                                <tr>
                                    {['Office', 'Filed', 'Completed', 'Open', 'Avg. Days Taken', 'Avg. Days Allowed', 'Open Now With Office', 'Overdue Among Them', 'Standing'].map((label, i) => (
                                        <th key={label} className={cn('whitespace-nowrap px-4 py-3 text-[14px] font-normal', i > 0 && i < 8 && 'text-right')}>
                                            {label}
                                        </th>
                                    ))}
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-100 tabular-nums">
                                {offices.length === 0 ? (
                                    <tr>
                                        <td colSpan={9} className="py-8 text-center text-[13px] text-slate-400">
                                            {officeSearch ? 'No office matches the search.' : 'No office has documents for these filters.'}
                                        </td>
                                    </tr>
                                ) : (
                                    offices.map((office) => {
                                        const Icon = STANDING_ICON[office.status];

                                        return (
                                            <tr key={office.id} className="transition-colors odd:bg-white even:bg-slate-50/75 hover:bg-blue-50/40">
                                                <td className="px-4 py-3">
                                                    <p className="text-slate-800">{office.name}</p>
                                                    <p className="text-[12px] text-slate-500">{office.code}</p>
                                                </td>
                                                <td className="px-4 py-3 text-right">{office.filed}</td>
                                                <td className="px-4 py-3 text-right">{office.completed}</td>
                                                <td className="px-4 py-3 text-right">{office.open}</td>
                                                <td className={cn('px-4 py-3 text-right', office.status === 'slow' && 'font-semibold text-amber-700')}>
                                                    {office.avg_days_taken === null ? '—' : formatNumber(office.avg_days_taken)}
                                                </td>
                                                <td className="px-4 py-3 text-right text-slate-500">{office.avg_days_allowed === null ? '—' : formatNumber(office.avg_days_allowed)}</td>
                                                <td className="px-4 py-3 text-right">{office.holding}</td>
                                                <td className={cn('px-4 py-3 text-right', office.holding_overdue > 0 && 'font-semibold text-red-700')}>{office.holding_overdue}</td>
                                                <td className="px-4 py-3">
                                                    <span className={cn('inline-flex items-center gap-1 whitespace-nowrap rounded-full border px-2.5 py-0.5 text-[12px] font-medium', STANDING_STYLE[office.status])}>
                                                        <Icon className="h-3.5 w-3.5" />
                                                        {OFFICE_STATUS_LABEL[office.status]}
                                                    </span>
                                                </td>
                                            </tr>
                                        );
                                    })
                                )}
                            </tbody>
                        </table>
                    </div>
                </div>
            </div>
        </TrackngoLayout>
    );
}
