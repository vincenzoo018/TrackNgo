import { Head, Link, router } from '@inertiajs/react';
import { ChevronDown, ChevronRight, Download, FilePlus2, GitCommit, LayoutList, QrCode, Search } from 'lucide-react';
import { useMemo, useState } from 'react';
import CreateDocumentModal from '@/components/trackngo/CreateDocumentModal';
import { ExportPasswordModal } from '@/components/trackngo/ExportPasswordModal';
import { IncomingPaperList } from '@/components/trackngo/IncomingPaperList';
import type { IncomingPaper } from '@/components/trackngo/IncomingPaperList';
import { LazyScanQrModal as ScanQrModal } from '@/components/trackngo/LazyScanQrModal';
import { RoutingSlipModal } from '@/components/trackngo/RoutingSlipModal';
import TablePagination from '@/components/trackngo/TablePagination';
import TabNavigation from '@/components/trackngo/TabNavigation';
import { useLiveUpdates } from '@/hooks/use-live-updates';
import TrackngoLayout from '@/layouts/trackngo/TrackngoLayout';
import { downloadCsv } from '@/lib/csv';
import { cn } from '@/lib/utils';

export type RoutingSlipItem = {
    slip_id: number;
    formatted_slip_id: string;
    tracking_number: string;
    document_id: number;
    document_ref: string;
    document_title: string;
    document_status: string;
    document_classification: string;
    from_name: string;
    from_department: string;
    from_role: string;
    to_name: string;
    to_department: string;
    action: 'Forward' | 'Endorse' | 'Return' | 'Approve' | string;
    instruction: string;
    status: 'Active' | 'Completed' | 'Returned' | string;
    date: string;
    formatted_date: string;
    formatted_datetime: string;
    stop_number: string;
    qr_data: string;
};

export type RoutingHop = {
    slip_id: number;
    tracking_number: string;
    from_name: string;
    from_department: string;
    to_name: string;
    target_department: string;
    action: string;
    instruction: string;
    status: string;
    date_received: string;
    formatted_date: string;
    time_spent_days: number;
    time_spent_formatted: string;
    sla_days: number;
    is_bottleneck: boolean;
    bottleneck_message: string;
    receiver_name: string;
    sender_name: string;
    document_id: number;
    document_ref: string;
    document_title: string;
    document_classification: string;
    qr_data: string;
};

export type DocumentTimelineGroup = {
    document_id: number;
    tracking_number: string;
    reference_number: string;
    document_title: string;
    document_status: string;
    classification: string;
    hops_count: number;
    has_bottlenecks: boolean;
    bottlenecks_count: number;
    sla_days: number;
    hops: RoutingHop[];
};

type DepartmentOption = {
    department_id: number;
    department_name: string;
    code?: string;
};

type Props = {
    routingSlips?: RoutingSlipItem[];
    timelineGroups?: DocumentTimelineGroup[];
    departments?: DepartmentOption[];
    /** Paper-only documents on their way to this user, not scanned in yet */
    incomingPaper?: IncomingPaper[];
    /** For "Create Routing Slip" (the filing form without the file) */
    documentTypes?: any[];
    users?: any[];
    currentRole?: string;
    metrics?: {
        total: number;
        active: number;
        completed: number;
        returned: number;
        bottlenecks?: number;
    };
};

type Tab = 'all' | 'active' | 'completed' | 'returned' | 'incoming' | 'over_sla';
type DateRange = 'all' | 'today' | '7days' | '30days';
type ViewMode = 'table' | 'timeline';

const VIEW_KEY = 'tng_routing_slips_view';
const DAY_MS = 24 * 60 * 60 * 1000;
const RANGE_MS: Record<Exclude<DateRange, 'all'>, number> = { today: DAY_MS, '7days': 7 * DAY_MS, '30days': 30 * DAY_MS };

const filterSelect =
    'h-10 rounded-lg border border-slate-200 bg-white px-3 text-sm text-slate-600 focus:border-[var(--tng-blue-500)] focus:outline-none focus:ring-2 focus:ring-[var(--tng-blue-500)]/20';

const ACTION_PILL: Record<string, string> = {
    approve: 'bg-emerald-50 text-emerald-700',
    endorse: 'bg-violet-50 text-violet-700',
    return: 'bg-amber-50 text-amber-700',
    forward: 'bg-blue-50 text-blue-700',
};

const STATUS_PILL: Record<string, string> = {
    active: 'border-emerald-200 bg-emerald-50 text-emerald-700',
    completed: 'border-slate-200 bg-slate-50 text-slate-600',
    returned: 'border-amber-200 bg-amber-50 text-amber-700',
};

function ActionPill({ action }: { action: string }) {
    const key = (action || '').toLowerCase().replace(/d$/, '');

    return (
        <span className={cn('inline-block whitespace-nowrap rounded-full px-2.5 py-0.5 text-[12px] font-medium', ACTION_PILL[key] ?? ACTION_PILL.forward)}>
            {action || 'Forward'}
        </span>
    );
}

function StatusPill({ status }: { status: string }) {
    return (
        <span className={cn('inline-block whitespace-nowrap rounded-full border px-2.5 py-0.5 text-[12px] font-medium', STATUS_PILL[(status || '').toLowerCase()] ?? STATUS_PILL.active)}>
            {status}
        </span>
    );
}

function savedView(): ViewMode {
    try {
        return window.localStorage.getItem(VIEW_KEY) === 'timeline' ? 'timeline' : 'table';
    } catch {
        return 'table';
    }
}

function withinRange(iso: string | undefined, range: DateRange): boolean {
    if (range === 'all' || !iso) {
        return true;
    }

    return Date.now() - new Date(iso).getTime() <= RANGE_MS[range];
}

/** Any of the values contains the (lower-cased) search text */
function hasText(q: string, ...values: (string | null | undefined)[]): boolean {
    return values.some((v) => (v || '').toLowerCase().includes(q));
}

/** The office filter matches either end of a move */
function touchesOffice(office: string, ...ends: (string | null | undefined)[]): boolean {
    return ends.some((end) => (end || '').toLowerCase() === office.toLowerCase());
}

export default function RoutingSlipsIndex({
    routingSlips = [],
    timelineGroups = [],
    departments = [],
    incomingPaper = [],
    documentTypes = [],
    users = [],
    currentRole = 'receiving',
    metrics,
}: Props) {
    const [viewMode, setViewModeState] = useState<ViewMode>(savedView);
    const [tab, setTab] = useState<Tab>('all');
    const [searchQuery, setSearchQuery] = useState('');
    const [actionFilter, setActionFilter] = useState('all');
    const [deptFilter, setDeptFilter] = useState('all');
    const [dateRange, setDateRange] = useState<DateRange>('all');
    const [currentPage, setCurrentPage] = useState(1);
    const [pageSize, setPageSize] = useState(20);
    const [selectedSlip, setSelectedSlip] = useState<any | null>(null);
    const [collapsedDocs, setCollapsedDocs] = useState<Record<number, boolean>>({});
    // Paper-only documents: scan a slip in on receipt, or create one for paper that will not be uploaded
    const [scanOpen, setScanOpen] = useState(false);
    const [createOpen, setCreateOpen] = useState(false);
    const [exportOpen, setExportOpen] = useState(false);

    // A document moved somewhere in the system: reload the slips (shared 15 s live-update check)
    useLiveUpdates(['documents'], () => {
        router.reload({ only: ['routingSlips', 'timelineGroups', 'metrics', 'incomingPaper'] });
    });

    const setViewMode = (mode: ViewMode) => {
        setViewModeState(mode);

        try {
            window.localStorage.setItem(VIEW_KEY, mode);
        } catch {
            // Private browsing: the choice lasts until the page is left
        }
    };

    // Changing the tab, the search or a filter goes back to the first page of results
    const filterBy = <T,>(setFilter: (value: T) => void) => (value: T) => {
        setFilter(value);
        setCurrentPage(1);
    };

    const counts = useMemo(() => {
        const byStatus = (status: string) => routingSlips.filter((s) => (s.status || '').toLowerCase() === status).length;

        return {
            total: metrics?.total ?? routingSlips.length,
            active: metrics?.active ?? byStatus('active'),
            completed: metrics?.completed ?? byStatus('completed'),
            returned: metrics?.returned ?? byStatus('returned'),
            overSla: metrics?.bottlenecks ?? 0,
        };
    }, [metrics, routingSlips]);

    // Moves that took (or are taking) longer than the document type's ARTA processing time
    const overSlaSlipIds = useMemo(
        () => new Set(timelineGroups.flatMap((g) => g.hops.filter((h) => h.is_bottleneck).map((h) => h.slip_id))),
        [timelineGroups],
    );

    const q = searchQuery.trim().toLowerCase();

    const filteredSlips = useMemo(() => routingSlips.filter((slip) => {
        if (tab === 'over_sla' ? !overSlaSlipIds.has(slip.slip_id) : tab !== 'all' && (slip.status || '').toLowerCase() !== tab) {
            return false;
        }

        if (q && !hasText(q, slip.tracking_number, slip.document_ref, slip.document_title, slip.from_name, slip.from_department,
            slip.to_name, slip.to_department, slip.instruction, slip.action)) {
            return false;
        }

        if (actionFilter !== 'all' && (slip.action || '').toLowerCase() !== actionFilter) {
            return false;
        }

        if (deptFilter !== 'all' && !touchesOffice(deptFilter, slip.from_department, slip.to_department)) {
            return false;
        }

        return withinRange(slip.date, dateRange);
    }), [routingSlips, tab, overSlaSlipIds, q, actionFilter, deptFilter, dateRange]);

    const filteredGroups = useMemo(() => timelineGroups.filter((group) => {
        if (tab === 'over_sla' && !group.has_bottlenecks) {
            return false;
        }

        if (['active', 'completed', 'returned'].includes(tab) && !group.hops.some((h) => (h.status || '').toLowerCase() === tab)) {
            return false;
        }

        if (q && !hasText(q, group.reference_number, group.tracking_number, group.document_title) &&
            !group.hops.some((h) => hasText(q, h.from_name, h.to_name, h.target_department, h.from_department, h.tracking_number))) {
            return false;
        }

        if (actionFilter !== 'all' && !group.hops.some((h) => (h.action || '').toLowerCase() === actionFilter)) {
            return false;
        }

        if (deptFilter !== 'all' && !group.hops.some((h) => touchesOffice(deptFilter, h.target_department, h.from_department))) {
            return false;
        }

        return group.hops.some((h) => withinRange(h.date_received, dateRange));
    }), [timelineGroups, tab, q, actionFilter, deptFilter, dateRange]);

    const filteredIncoming = useMemo(() => (q
        ? incomingPaper.filter((item) => hasText(q, item.tracking_number, item.reference_number, item.title, item.from_name, item.from_office, item.paper_contents))
        : incomingPaper), [incomingPaper, q]);

    const paginatedSlips = useMemo(() => {
        const start = (currentPage - 1) * pageSize;

        return filteredSlips.slice(start, start + pageSize);
    }, [filteredSlips, currentPage, pageSize]);

    const filtersOn = Boolean(q) || actionFilter !== 'all' || deptFilter !== 'all' || dateRange !== 'all';
    const clearFilters = () => {
        setSearchQuery('');
        setActionFilter('all');
        setDeptFilter('all');
        setDateRange('all');
        setCurrentPage(1);
    };

    const exportCsv = () => {
        const headers = ['Slip', 'Document Reference', 'Document Title', 'From', 'From Office', 'To', 'To Office', 'Action', 'Instruction', 'Status', 'Date'];
        const quote = (value: string | number | undefined) => `"${String(value ?? '').replace(/"/g, '""')}"`;
        const rows = filteredSlips.map((s) => [
            s.tracking_number, s.document_ref, s.document_title, s.from_name, s.from_department, s.to_name, s.to_department,
            s.action, s.instruction, s.status, s.formatted_datetime || s.date,
        ].map(quote));
        downloadCsv(`trackngo_routing_slips_${new Date().toISOString().slice(0, 10)}.csv`, headers, rows);
    };

    const docUrl = (documentId: number) => `/${currentRole}/documents/${documentId}`;
    const isIncoming = tab === 'incoming';

    const emptyState = (
        <div className="py-14 text-center">
            <p className="text-sm text-slate-500">No routing slips found.</p>
            {filtersOn && (
                <button type="button" onClick={clearFilters} className="mt-2 text-sm text-[#0066cc] hover:underline">
                    Clear all filters
                </button>
            )}
        </div>
    );

    return (
        <TrackngoLayout>
            <Head title="Routing Slips" />

            <div className="space-y-5 pb-12">
                {/* Header */}
                <div className="flex flex-wrap items-start justify-between gap-4">
                    <div>
                        <h1 className="text-[20px] font-bold text-slate-900">Routing Slips</h1>
                        <p className="mt-0.5 text-sm text-slate-500">Every move a document makes between offices</p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                        <button
                            type="button"
                            onClick={() => setCreateOpen(true)}
                            className="inline-flex h-10 items-center gap-2 rounded-lg border border-slate-200 bg-white px-4 text-[14px] font-medium text-slate-700 shadow-xs transition-colors hover:bg-slate-50"
                        >
                            <FilePlus2 className="h-4 w-4 shrink-0 text-[#0066cc]" />
                            Create Routing Slip
                        </button>
                        <button
                            type="button"
                            onClick={() => setScanOpen(true)}
                            className="inline-flex h-10 items-center gap-2 rounded-lg bg-[#0066cc] px-4 text-[14px] font-medium text-white shadow-xs transition-colors hover:bg-[#005bb5]"
                        >
                            <QrCode className="h-4 w-4 shrink-0" />
                            Scan QR
                        </button>
                    </div>
                </div>

                {/* Tabs (they carry the counts) */}
                <TabNavigation<Tab>
                    tabs={[
                        { id: 'all', label: 'All', count: counts.total },
                        { id: 'active', label: 'Active', count: counts.active },
                        { id: 'completed', label: 'Completed', count: counts.completed },
                        { id: 'returned', label: 'Returned', count: counts.returned },
                        // Paper-only documents sent to this user that have not been scanned in yet
                        { id: 'incoming', label: 'Incoming', count: incomingPaper.length },
                        // Shown only while some move ran past its ARTA processing time
                        ...(counts.overSla > 0 || tab === 'over_sla' ? [{ id: 'over_sla' as Tab, label: 'Over SLA', count: counts.overSla }] : []),
                    ]}
                    activeTab={tab}
                    onChange={filterBy(setTab)}
                    ariaLabel="Routing slip tabs"
                />

                {/* Search & filters */}
                <div className="flex flex-wrap items-center gap-2 sm:gap-3">
                    <div className="relative w-full sm:w-auto sm:min-w-[240px] sm:flex-1">
                        <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                        <input
                            type="text"
                            value={searchQuery}
                            onChange={(e) => filterBy(setSearchQuery)(e.target.value)}
                            placeholder="Search by tracking no., document, office, or person..."
                            className="h-10 w-full rounded-lg border border-slate-200 bg-white pl-9 pr-3 text-sm text-slate-700 placeholder:text-slate-400 focus:border-[var(--tng-blue-500)] focus:outline-none focus:ring-2 focus:ring-[var(--tng-blue-500)]/20"
                        />
                    </div>

                    {!isIncoming && (
                        // Phones: Office on its own row, Action and Date side by side
                        <div className="grid w-full grid-flow-dense grid-cols-2 gap-2 sm:contents">
                            <select value={actionFilter} onChange={(e) => filterBy(setActionFilter)(e.target.value)} className={cn(filterSelect, 'w-full min-w-0 sm:w-auto')} aria-label="Action">
                                <option value="all">All Actions</option>
                                <option value="forward">Forward</option>
                                <option value="endorse">Endorse</option>
                                <option value="return">Return</option>
                                <option value="approve">Approve</option>
                            </select>
                            <select value={deptFilter} onChange={(e) => filterBy(setDeptFilter)(e.target.value)} className={cn(filterSelect, 'col-span-2 w-full min-w-0 sm:w-auto sm:max-w-[240px]')} aria-label="Office">
                                <option value="all">All Offices</option>
                                {departments.map((d) => (
                                    <option key={d.department_id} value={d.department_name}>{d.department_name}</option>
                                ))}
                            </select>
                            <select value={dateRange} onChange={(e) => filterBy(setDateRange)(e.target.value as DateRange)} className={cn(filterSelect, 'w-full min-w-0 sm:w-auto')} aria-label="Date">
                                <option value="all">All Time</option>
                                <option value="today">Past 24 Hours</option>
                                <option value="7days">Past 7 Days</option>
                                <option value="30days">Past 30 Days</option>
                            </select>
                        </div>
                    )}

                    {filtersOn && (
                        <button type="button" onClick={clearFilters} className="h-10 rounded-lg px-3 text-sm font-medium text-red-600 hover:bg-red-50">
                            Clear Filters
                        </button>
                    )}

                    {!isIncoming && (
                        <div className="ml-auto flex items-center gap-2">
                            {/* Table / timeline switch */}
                            <div className="inline-flex h-10 items-center rounded-lg border border-slate-200 bg-slate-50 p-1" role="group" aria-label="View">
                                {([['table', LayoutList, 'Table'], ['timeline', GitCommit, 'Timeline']] as const).map(([mode, Icon, label]) => (
                                    <button
                                        key={mode}
                                        type="button"
                                        onClick={() => setViewMode(mode)}
                                        aria-pressed={viewMode === mode}
                                        title={`${label} view`}
                                        className={cn(
                                            'inline-flex h-full items-center gap-1.5 rounded-md px-2.5 text-[13px] font-medium transition-colors',
                                            viewMode === mode ? 'bg-white text-[#0066cc] shadow-xs' : 'text-slate-500 hover:text-slate-800',
                                        )}
                                    >
                                        <Icon className="h-4 w-4" />
                                        <span className="hidden sm:inline">{label}</span>
                                    </button>
                                ))}
                            </div>
                            <button
                                type="button"
                                onClick={() => setExportOpen(true)}
                                disabled={filteredSlips.length === 0}
                                title="Export the listed slips as CSV (asks for your document PIN)"
                                className="inline-flex h-10 items-center gap-2 rounded-lg border border-slate-200 bg-white px-4 text-sm font-medium text-slate-600 hover:bg-slate-50 disabled:opacity-50"
                            >
                                <Download className="h-4 w-4" />
                                Export
                            </button>
                        </div>
                    )}
                </div>

                {/* Incoming paper, table or timeline */}
                {isIncoming ? (
                    <IncomingPaperList items={filteredIncoming} currentRole={currentRole} onScan={() => setScanOpen(true)} />
                ) : viewMode === 'table' ? (
                    <div className="tng-snap w-full overflow-hidden rounded-lg border border-slate-200 bg-white">
                        <div className="w-full overflow-x-auto">
                            <table className="w-full border-collapse text-left text-[13px] text-slate-700">
                                <thead>
                                    <tr className="whitespace-nowrap border-b border-slate-200 bg-slate-50 text-[13px] text-slate-500">
                                        <th className="px-4 py-3 font-medium">Slip</th>
                                        <th className="px-4 py-3 font-medium">Document</th>
                                        <th className="px-4 py-3 font-medium">From</th>
                                        <th className="px-4 py-3 font-medium">To</th>
                                        <th className="px-4 py-3 font-medium">Action</th>
                                        <th className="px-4 py-3 font-medium">Status</th>
                                        <th className="px-4 py-3 text-right font-medium">
                                            <span className="sr-only">View</span>
                                        </th>
                                    </tr>
                                </thead>
                                <tbody className="divide-y divide-slate-100">
                                    {paginatedSlips.map((slip) => (
                                        <tr key={slip.slip_id} className="transition-colors hover:bg-blue-50/40">
                                            <td className="whitespace-nowrap px-4 py-3">
                                                <p className="font-mono text-[13px] text-slate-800">{slip.tracking_number}</p>
                                                <p className="mt-0.5 text-[12px] text-slate-400">{slip.formatted_date}</p>
                                            </td>
                                            <td className="max-w-[240px] px-4 py-3">
                                                <Link href={docUrl(slip.document_id)} className="font-medium text-[#0066cc] hover:underline">
                                                    {slip.document_ref}
                                                </Link>
                                                <p className="mt-0.5 truncate text-slate-500" title={slip.document_title}>{slip.document_title}</p>
                                            </td>
                                            <td className="min-w-[150px] max-w-[210px] px-4 py-3">
                                                <p className="truncate text-slate-900" title={slip.from_name}>{slip.from_name}</p>
                                                <p className="mt-0.5 truncate text-[12px] text-slate-500" title={slip.from_department}>{slip.from_department}</p>
                                            </td>
                                            <td className="min-w-[150px] max-w-[210px] px-4 py-3">
                                                <p className="truncate text-slate-900" title={slip.to_department}>{slip.to_department}</p>
                                                <p className="mt-0.5 truncate text-[12px] text-slate-500" title={slip.to_name}>{slip.to_name}</p>
                                            </td>
                                            <td className="px-4 py-3">
                                                <ActionPill action={slip.action} />
                                            </td>
                                            <td className="px-4 py-3">
                                                <StatusPill status={slip.status} />
                                                {overSlaSlipIds.has(slip.slip_id) && (
                                                    <span className="mt-1 block whitespace-nowrap text-[11px] font-medium text-red-600">Over SLA</span>
                                                )}
                                            </td>
                                            <td className="whitespace-nowrap px-4 py-3 text-right">
                                                <button
                                                    type="button"
                                                    onClick={() => setSelectedSlip(slip)}
                                                    className="rounded-md px-2 py-1 text-[13px] font-medium text-[#0066cc] transition-colors hover:bg-blue-50"
                                                >
                                                    View
                                                </button>
                                            </td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>

                        {filteredSlips.length === 0 && emptyState}

                        <TablePagination
                            currentPage={currentPage}
                            pageSize={pageSize}
                            totalItems={filteredSlips.length}
                            onPageChange={setCurrentPage}
                            onPageSizeChange={setPageSize}
                            itemLabel="routing slips"
                        />
                    </div>
                ) : (
                    <div className="tng-snap space-y-3">
                        {filteredGroups.length === 0 && (
                            <div className="rounded-lg border border-slate-200 bg-white">{emptyState}</div>
                        )}

                        {filteredGroups.map((group) => {
                            const collapsed = !!collapsedDocs[group.document_id];

                            return (
                                <div key={group.document_id} className="overflow-hidden rounded-lg border border-slate-200 bg-white">
                                    {/* Document */}
                                    <button
                                        type="button"
                                        onClick={() => setCollapsedDocs((prev) => ({ ...prev, [group.document_id]: !prev[group.document_id] }))}
                                        aria-expanded={!collapsed}
                                        className="flex w-full items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-slate-50"
                                    >
                                        {collapsed
                                            ? <ChevronRight className="h-4 w-4 shrink-0 text-slate-400" />
                                            : <ChevronDown className="h-4 w-4 shrink-0 text-slate-400" />}
                                        <span className="min-w-0 flex-1">
                                            <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                                                <span className="font-medium text-[#0066cc]">{group.reference_number}</span>
                                                <span className="truncate text-[14px] text-slate-800">{group.document_title}</span>
                                            </span>
                                            <span className="mt-0.5 block text-[12px] text-slate-400">
                                                {group.hops_count} {group.hops_count === 1 ? 'move' : 'moves'}
                                                {group.has_bottlenecks && (
                                                    <span className="font-medium text-red-600"> · {group.bottlenecks_count} over SLA</span>
                                                )}
                                            </span>
                                        </span>
                                        <span className="shrink-0 rounded-full border border-slate-200 bg-slate-50 px-2.5 py-0.5 text-[12px] capitalize text-slate-600">
                                            {group.document_status}
                                        </span>
                                    </button>

                                    {/* Moves */}
                                    {!collapsed && (
                                        <ol className="border-t border-slate-100 px-4 py-4 sm:px-6">
                                            {group.hops.map((hop, index) => (
                                                <li key={hop.slip_id} className="relative pb-5 pl-6 last:pb-0">
                                                    {index < group.hops.length - 1 && (
                                                        <span className="absolute left-[5px] top-4 h-full w-px bg-slate-200" aria-hidden="true" />
                                                    )}
                                                    <span
                                                        className={cn('absolute left-0 top-1.5 h-[11px] w-[11px] rounded-full ring-4', hop.is_bottleneck ? 'bg-red-500 ring-red-50' : 'bg-[#0066cc] ring-blue-50')}
                                                        aria-hidden="true"
                                                    />

                                                    <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1">
                                                        <div className="flex min-w-0 flex-wrap items-center gap-2">
                                                            <span className="text-[14px] font-medium text-slate-900">To {hop.target_department}</span>
                                                            <ActionPill action={hop.action} />
                                                            <StatusPill status={hop.status} />
                                                        </div>
                                                        <span className="whitespace-nowrap text-[12px] text-slate-400">{hop.formatted_date}</span>
                                                    </div>
                                                    <p className="mt-1 text-[12px] text-slate-500">
                                                        {hop.receiver_name} · from {hop.sender_name}
                                                        {hop.from_department ? ` (${hop.from_department})` : ''}
                                                    </p>
                                                    {hop.instruction && (
                                                        <p className="mt-1.5 text-[13px] leading-snug text-slate-600">{hop.instruction}</p>
                                                    )}
                                                    <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2">
                                                        <span className={cn('text-[12px]', hop.is_bottleneck ? 'font-medium text-red-600' : 'text-slate-400')}>
                                                            {hop.bottleneck_message}
                                                        </span>
                                                        <div className="flex items-center gap-1">
                                                            <Link href={docUrl(hop.document_id)} className="rounded-md px-2 py-1 text-[13px] font-medium text-slate-600 transition-colors hover:bg-slate-100">
                                                                Open document
                                                            </Link>
                                                            <button
                                                                type="button"
                                                                onClick={() => setSelectedSlip(hop)}
                                                                className="rounded-md px-2 py-1 text-[13px] font-medium text-[#0066cc] transition-colors hover:bg-blue-50"
                                                            >
                                                                View slip
                                                            </button>
                                                        </div>
                                                    </div>
                                                </li>
                                            ))}
                                        </ol>
                                    )}
                                </div>
                            );
                        })}
                    </div>
                )}
            </div>

            {/* Official routing slip (print) */}
            <RoutingSlipModal isOpen={!!selectedSlip} onClose={() => setSelectedSlip(null)} slip={selectedSlip} currentRole={currentRole} />

            {/* Exports ask for the document PIN, like every other export */}
            <ExportPasswordModal
                isOpen={exportOpen}
                onClose={() => setExportOpen(false)}
                documentId={0}
                onSuccess={exportCsv}
            />

            {/* Paper-only documents: scan a slip in, or create one for paper that is not uploaded */}
            <ScanQrModal isOpen={scanOpen} onClose={() => setScanOpen(false)} onReceived={() => router.reload()} />
            <CreateDocumentModal
                isOpen={createOpen}
                onClose={() => {
                    setCreateOpen(false);
                    router.reload();
                }}
                departments={departments}
                documentTypes={documentTypes}
                users={users}
                paperOnly
            />
        </TrackngoLayout>
    );
}
