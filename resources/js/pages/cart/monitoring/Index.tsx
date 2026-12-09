import { Head, Link, router } from '@inertiajs/react';
import { BellRing, ChevronRight, FileSearch, Info, ShieldCheck } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { useCartActions } from '@/components/trackngo/cart/CartActionModals';
import {
    DateRangeFilter,
    DocLink,
    DocTitle,
    EmptyState,
    FilterBar,
    LevelBadge,
    PageHeader,
    Panel,
    ResetButton,
    SearchInput,
    SelectFilter,
    StatusBadge,
    TimeMeter,
    buttonStyles,
    tableStyles,
} from '@/components/trackngo/cart/CartUi';
import { RushBadge } from '@/components/trackngo/SeverityPill';
import { TablePagination } from '@/components/trackngo/TablePagination';
import TabNavigation from '@/components/trackngo/TabNavigation';
import type { TabItem } from '@/components/trackngo/TabNavigation';
import { useResettingPage } from '@/hooks/use-resetting-page';
import TrackngoLayout from '@/layouts/trackngo/TrackngoLayout';
import type { EscalationRules, FilterOptions, MonitorRow, MonitorStatus } from '@/lib/cart';
import {
    LEVEL_LABEL,
    MONITOR_STATUS,
    STATUS_ORDER,
    dayUnit,
    elapsedSince,
    formatDate,
    formatDateTime,
    formatShortDateTime,
    handlerLabel,
    inDateRange,
    matches,
    plural,
} from '@/lib/cart';
import { cn } from '@/lib/utils';

/**
 * CART → Document Monitoring: every document with where it is, who has it, how much of its processing period is used
 * and its overdue notice, with Follow up / Close notice. (Dec 2026: the separate "Overdue Documents" page showed the
 * same rows and was merged in here; /cart/escalations now redirects to this page.)
 */
type View = 'active' | 'rush' | 'pending' | 'in_process' | 'delayed' | 'near' | 'escalated' | 'completed';
type Sort = 'newest' | 'urgent' | 'longest';

/** Marked Urgent / Rush at filing and still being handled: its own tab, and first in every list */
const isOpenRush = (r: MonitorRow) => Boolean(r.is_rush) && !r.is_closed;

const VIEWS: Record<View, { label: string; match: (row: MonitorRow) => boolean }> = {
    active: { label: 'All active', match: (r) => !r.is_closed },
    rush: { label: 'Rush', match: isOpenRush },
    pending: { label: 'Pending', match: (r) => r.is_pending },
    in_process: { label: 'In process', match: (r) => !r.is_closed && !r.is_pending },
    delayed: { label: 'Overdue', match: (r) => !r.is_closed && r.arta_status === 'overdue' },
    near: { label: 'Near deadline', match: (r) => !r.is_closed && (r.arta_status === 'approaching' || r.arta_status === 'due') },
    escalated: { label: 'Notice sent', match: (r) => r.monitor_status === 'escalated' },
    completed: { label: 'Completed', match: (r) => r.is_closed },
};

const URGENCY: Record<MonitorStatus, number> = { escalated: 0, overdue: 1, due: 2, approaching: 3, within_time: 4, completed: 5 };

type Props = {
    rows: MonitorRow[];
    options: FilterOptions;
    rules: EscalationRules;
    initial: { view?: string; search?: string; status?: string; sort?: string };
};

export default function CartMonitoringIndex({ rows, options, rules, initial }: Props) {
    const { openFollowUp, openResolve, modals } = useCartActions();
    const [view, setView] = useState<View>(initial.view && initial.view in VIEWS ? (initial.view as View) : 'active');
    const [search, setSearch] = useState(initial.search ?? '');
    const [type, setType] = useState('');
    const [department, setDepartment] = useState('');
    const [handler, setHandler] = useState('');
    const [status, setStatus] = useState(initial.status && initial.status in MONITOR_STATUS ? initial.status : '');
    const [level, setLevel] = useState('');
    const [from, setFrom] = useState('');
    const [to, setTo] = useState('');
    const [sort, setSort] = useState<Sort>(initial.sort === 'urgent' || initial.sort === 'longest' ? initial.sort : 'newest');
    const [page, setPage] = useResettingPage(JSON.stringify([view, search, type, department, handler, status, level, from, to, sort]));
    const [pageSize, setPageSize] = useState(20);

    // Deadlines and notices change through the day: refresh the rows every minute
    useEffect(() => {
        const timer = setInterval(() => router.reload({ only: ['rows'] }), 60_000);

        return () => clearInterval(timer);
    }, []);

    const handlers = useMemo(
        () => [...new Set(rows.filter((r) => !r.is_closed && r.current_handler).map((r) => r.current_handler as string))].sort((a, b) => a.localeCompare(b)),
        [rows],
    );

    const filtered = useMemo(() => {
        const list = rows.filter(
            (r) =>
                VIEWS[view].match(r) &&
                matches(search, r.tracking_number, r.reference_number, r.title, r.current_handler, r.current_department, r.escalation?.reason) &&
                (!type || String(r.type_id) === type) &&
                (!department || String(r.current_department_id) === department || String(r.department_id) === department) &&
                (!handler || r.current_handler === handler) &&
                (!status || r.monitor_status === status) &&
                (!level || r.escalation?.level === level) &&
                inDateRange(r.date_received, from, to),
        );

        if (sort === 'urgent') {
            list.sort((a, b) => URGENCY[a.monitor_status] - URGENCY[b.monitor_status] || b.overdue_days - a.overdue_days || a.remaining_days - b.remaining_days);
        }

        if (sort === 'longest') {
            list.sort((a, b) => (b.days_with_handler ?? -1) - (a.days_with_handler ?? -1));
        }

        // Open rush documents first, whatever the chosen order (the sort is stable, so the rest keep it)
        return list.sort((a, b) => Number(isOpenRush(b)) - Number(isOpenRush(a)));
    }, [rows, view, search, type, department, handler, status, level, from, to, sort]);

    const pageRows = filtered.slice((page - 1) * pageSize, page * pageSize);
    const activeFilters = [type, department, handler, status, level, from || to].filter(Boolean).length;
    const hasFilters = Boolean(search) || activeFilters > 0;
    const reset = () => {
        setSearch('');
        setType('');
        setDepartment('');
        setHandler('');
        setStatus('');
        setLevel('');
        setFrom('');
        setTo('');
    };

    const tabs: TabItem<View>[] = (Object.keys(VIEWS) as View[]).map((id) => ({ id, label: VIEWS[id].label, count: rows.filter(VIEWS[id].match).length }));

    return (
        <TrackngoLayout role="cart">
            <Head title="Document Monitoring" />

            <PageHeader
                title="Document Monitoring"
                description="Where every document is, who has it, how much of its processing period is used, and its overdue notice. View only — documents are processed by their handlers."
            />

            <div className="space-y-4 pb-10">
                <details className="group rounded-lg border border-slate-200 bg-white px-4 py-2.5 text-[13px] text-slate-600">
                    <summary className="flex cursor-pointer list-none items-center gap-2 font-medium text-slate-700">
                        <Info className="h-4 w-4 text-[#0066cc]" />
                        How statuses and notices are decided
                        <ChevronRight className="ml-auto h-4 w-4 text-slate-400 transition-transform group-open:rotate-90" />
                    </summary>
                    <div className="mt-2.5 grid gap-x-8 gap-y-1.5 border-t border-slate-100 pt-2.5 text-xs sm:grid-cols-2">
                        <p>Days are counted in {dayUnit(rules)} from the day the document was received, against the period allowed for its type.</p>
                        <p>
                            <strong className="text-slate-800">Overdue</strong> once the allowed period has passed. How many days overdue decides the notice.
                        </p>
                        <p>
                            <strong className="text-amber-700">Approaching</strong> when {Math.round(rules.approaching_ratio * 100)}% or less of the allowed period remains · <strong className="text-orange-700">Due</strong> on the deadline day.
                        </p>
                        <p className="flex flex-wrap items-center gap-1.5">
                            <LevelBadge level="Warning" /> 1–{rules.warning_max_days} days overdue · <LevelBadge level="Critical" /> {rules.warning_max_days + 1}–{rules.critical_max_days} days · <LevelBadge level="Overdue" /> more than {rules.critical_max_days} days
                        </p>
                        <p className="sm:col-span-2">Each notice is sent once, by SMS and email, to the person holding the document, and CART is alerted. Follow-ups are limited to one per document every {rules.follow_up_hours} hours.</p>
                    </div>
                </details>

                <TabNavigation tabs={tabs} activeTab={view} onChange={setView} ariaLabel="Monitoring views" />

                <FilterBar activeCount={activeFilters} search={<SearchInput value={search} onChange={setSearch} placeholder="Tracking number, title, handler, reason…" />}>
                    <SelectFilter label="All types" value={type} onChange={setType} options={options.documentTypes.map((t) => ({ value: String(t.id), label: `${t.name} (${t.days}d)` }))} />
                    <SelectFilter label="All departments" value={department} onChange={setDepartment} options={options.departments.map((d) => ({ value: String(d.id), label: d.name }))} />
                    <SelectFilter label="Any handler" value={handler} onChange={setHandler} options={handlers.map((name) => ({ value: name, label: name }))} />
                    <SelectFilter label="Any status" value={status} onChange={setStatus} options={STATUS_ORDER.map((s) => ({ value: s, label: MONITOR_STATUS[s].label }))} />
                    <SelectFilter label="Any notice" value={level} onChange={setLevel} options={(['Warning', 'Critical', 'Overdue', 'Manual'] as const).map((l) => ({ value: l, label: LEVEL_LABEL[l] }))} />
                    <DateRangeFilter
                        from={from}
                        to={to}
                        onChange={(nextFrom, nextTo) => {
                            setFrom(nextFrom);
                            setTo(nextTo);
                        }}
                    />
                </FilterBar>

                <Panel
                    className="tng-snap"
                    title={plural(filtered.length, 'document')}
                    aside={
                        <div className="flex items-center gap-2">
                            {hasFilters && <ResetButton onClick={reset} />}
                            <SelectFilter
                                className="w-48"
                                label="Newest first"
                                value={sort === 'newest' ? '' : sort}
                                onChange={(value) => setSort((value || 'newest') as Sort)}
                                options={[
                                    { value: 'urgent', label: 'Most urgent first' },
                                    { value: 'longest', label: 'Longest with handler' },
                                ]}
                            />
                        </div>
                    }
                >
                    {filtered.length === 0 ? (
                        <EmptyState icon={FileSearch} title="No documents match" message="Try another view or clear the filters." />
                    ) : (
                        <>
                            {/* Desktop table */}
                            <div className="relative hidden overflow-x-auto lg:block">
                                <table className={tableStyles.table}>
                                    <thead className={tableStyles.head}>
                                        <tr>
                                            <th className={tableStyles.th}>Document</th>
                                            <th className={tableStyles.th}>Current handler</th>
                                            <th className={tableStyles.th}>With handler</th>
                                            <th className={tableStyles.th}>Processing time</th>
                                            <th className={tableStyles.th}>Status</th>
                                            <th className={tableStyles.th}>Overdue notice</th>
                                            <th className={cn(tableStyles.th, 'text-right')}>Actions</th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {pageRows.map((row) => (
                                            <tr key={row.id} className={tableStyles.row}>
                                                <td className={cn(tableStyles.td, 'max-w-[220px]')}>
                                                    <DocLink row={row} />
                                                    <DocTitle row={row} detail={`received ${formatDate(row.date_received)}`} />
                                                </td>
                                                <td className={cn(tableStyles.td, 'max-w-[200px]')}>
                                                    {row.is_closed ? (
                                                        <span className="text-slate-400">—</span>
                                                    ) : (
                                                        <>
                                                            <p className="truncate text-slate-800">{handlerLabel(row)}</p>
                                                            <p className="truncate text-xs text-slate-500">
                                                                {row.current_handler ? [row.current_handler_role, row.current_department].filter(Boolean).join(' · ') : 'No named handler'}
                                                            </p>
                                                            <p className="truncate text-xs text-slate-500">
                                                                {row.stage.label} · step {row.stage.step} of {row.stage.total}
                                                            </p>
                                                        </>
                                                    )}
                                                </td>
                                                <td className={tableStyles.td}>
                                                    {row.is_closed ? (
                                                        <p className="whitespace-nowrap text-slate-600">Done {formatDate(row.completed_at)}</p>
                                                    ) : (
                                                        <>
                                                            <p className="whitespace-nowrap text-slate-800">{formatShortDateTime(row.holder_since)}</p>
                                                            <p className={cn('text-xs whitespace-nowrap', (row.idle_days ?? 0) >= 2 ? 'font-medium text-amber-700' : 'text-slate-500')}>
                                                                for {elapsedSince(row.holder_since)}
                                                            </p>
                                                        </>
                                                    )}
                                                </td>
                                                <td className={tableStyles.td}>
                                                    <TimeMeter row={row} />
                                                    <p className="mt-1 text-xs whitespace-nowrap text-slate-500">
                                                        {row.allowed_days} days allowed · due {formatDate(row.deadline)}
                                                    </p>
                                                </td>
                                                <td className={tableStyles.td}>
                                                    <StatusBadge status={row.monitor_status} />
                                                    {isOpenRush(row) && <RushBadge className="mt-1" />}
                                                </td>
                                                <td className={cn(tableStyles.td, 'max-w-[220px]')}>
                                                    <NoticeCell row={row} />
                                                </td>
                                                <td className={cn(tableStyles.td, 'text-right')}>
                                                    <RowActions row={row} onFollowUp={openFollowUp} onResolve={openResolve} />
                                                </td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>

                            {/* Tablet / mobile cards */}
                            <ul className="divide-y divide-slate-100 lg:hidden">
                                {pageRows.map((row) => (
                                    <li key={row.id} className="space-y-2.5 px-4 py-3.5">
                                        <div className="flex items-start justify-between gap-3">
                                            <div className="min-w-0">
                                                <DocLink row={row} />
                                                <DocTitle row={row} />
                                            </div>
                                            <div className="flex shrink-0 flex-col items-end">
                                                <StatusBadge status={row.monitor_status} />
                                                {isOpenRush(row) && <RushBadge className="mt-1" />}
                                            </div>
                                        </div>
                                        {!row.is_closed && (
                                            <p className="text-xs text-slate-600">
                                                With <span className="font-medium text-slate-800">{handlerLabel(row)}</span> · {row.stage.label} · {elapsedSince(row.holder_since)}
                                            </p>
                                        )}
                                        <TimeMeter row={row} />
                                        {row.escalation && (
                                            <div className="flex items-start gap-2 text-xs text-slate-600">
                                                <LevelBadge level={row.escalation.level} />
                                                <span className="line-clamp-2">{row.escalation.reason}</span>
                                            </div>
                                        )}
                                        <RowActions row={row} onFollowUp={openFollowUp} onResolve={openResolve} className="justify-start" />
                                    </li>
                                ))}
                            </ul>

                            <TablePagination currentPage={page} pageSize={pageSize} totalItems={filtered.length} onPageChange={setPage} onPageSizeChange={setPageSize} itemLabel="documents" />
                        </>
                    )}
                </Panel>
            </div>

            {modals}
        </TrackngoLayout>
    );
}

/** The document's overdue notice: level, open / closed, when and why */
function NoticeCell({ row }: { row: MonitorRow }) {
    if (!row.escalation) {
        return <span className="text-xs text-slate-400">None</span>;
    }

    return (
        <div className="space-y-1">
            <div className="flex items-center gap-1.5">
                <LevelBadge level={row.escalation.level} />
                <span className={cn('text-xs font-medium', row.escalation.status === 'active' ? 'text-rose-700' : 'text-emerald-700')}>
                    {row.escalation.status === 'active' ? 'Open' : 'Closed'}
                </span>
            </div>
            <p className="text-xs text-slate-500">{formatDateTime(row.escalation.escalated_at)}</p>
            <p className="line-clamp-2 text-xs text-slate-600" title={row.escalation.reason ?? undefined}>
                {row.escalation.reason}
            </p>
        </div>
    );
}

function RowActions({
    row,
    onFollowUp,
    onResolve,
    className,
}: {
    row: MonitorRow;
    onFollowUp: (row: MonitorRow) => void;
    onResolve: (row: MonitorRow) => void;
    className?: string;
}) {
    return (
        <div className={cn('flex items-center justify-end gap-1', className)}>
            {row.escalation?.status === 'active' && (
                <button type="button" onClick={() => onResolve(row)} className={buttonStyles.ghost}>
                    <ShieldCheck className="h-3.5 w-3.5 text-emerald-600" />
                    Close notice
                </button>
            )}
            {!row.is_closed && (
                <button
                    type="button"
                    onClick={() => onFollowUp(row)}
                    disabled={!row.can_follow_up}
                    title={row.can_follow_up ? 'Send a follow-up to the handler' : 'A follow-up was sent recently'}
                    className={buttonStyles.ghost}
                >
                    <BellRing className="h-3.5 w-3.5 text-[#0066cc]" />
                    Follow up
                </button>
            )}
            <Link href={`/cart/monitoring/${row.id}`} aria-label={`Open ${row.tracking_number}`} className="rounded-md p-1 text-slate-400 hover:bg-slate-100 hover:text-[#0066cc]">
                <ChevronRight className="h-4 w-4" />
            </Link>
        </div>
    );
}
