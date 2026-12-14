import { Head, Link, usePage } from '@inertiajs/react';
import {
    Archive,
    Download,
    Eye,
    FileText,
    ArrowUp,
    ArrowDown,
    ExternalLink,
    Printer,
} from 'lucide-react';
import { useState, useMemo, useRef } from 'react';
import { ApplyFilterForm } from '@/components/trackngo/ApplyFilterForm';
import { BaseModal, ModalSection, ModalSecondaryButton } from '@/components/trackngo/BaseModal';
import { DateRangeFilter, SearchInput, SelectFilter } from '@/components/trackngo/cart/CartUi';
import { ExportPasswordModal } from '@/components/trackngo/ExportPasswordModal';
import type { ExportFileChoice } from '@/components/trackngo/ExportPasswordModal';
import { SeverityPill } from '@/components/trackngo/SeverityPill';
import TablePagination from '@/components/trackngo/TablePagination';
import TabNavigation from '@/components/trackngo/TabNavigation';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import TrackngoLayout from '@/layouts/trackngo/TrackngoLayout';
import { getArtaDaysLate } from '@/lib/arta';

const ICON_BUTTON = 'p-1 text-slate-400 hover:text-[#0066cc] transition-colors rounded hover:bg-slate-100/70 focus:outline-none focus:ring-2 focus:ring-[#0066cc]/40 active:scale-95 cursor-pointer';

type SortOrder = 'finished_desc' | 'finished_asc' | 'filed_desc' | 'filed_asc' | 'ref_asc' | 'ref_desc';

const SORT_OPTIONS: { value: SortOrder; label: string }[] = [
    { value: 'finished_asc', label: 'Earliest finished' },
    { value: 'filed_desc', label: 'Latest filed' },
    { value: 'filed_asc', label: 'Earliest filed' },
    { value: 'ref_asc', label: 'Reference A–Z' },
    { value: 'ref_desc', label: 'Reference Z–A' },
];

/** The archive's filters: finished from – to, document type, department, ARTA standing and the order (applied together) */
type ArchiveFilters = { from: string; to: string; type: string; dept: string; arta: '' | 'compliant' | 'overdue'; sort: SortOrder };

const NO_FILTERS: ArchiveFilters = { from: '', to: '', type: '', dept: '', arta: '', sort: 'finished_desc' };

/** The office day ('Y-m-d', Asia/Manila) of a timestamp */
const officeDay = (value: string | null | undefined) =>
    value ? new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(value)) : '';

/** When the document was finished (its last change when no completion was recorded) */
const finishedAt = (doc: any): string | null => doc.completed_at || doc.updated_at || doc.created_at || null;

const filedAt = (doc: any): string | null => doc.date_filed || doc.created_at || null;

const shortDate = (value: string | null) =>
    value ? new Date(value).toLocaleDateString('en-US', { month: 'short', day: '2-digit', year: 'numeric' }) : '—';

/** A released / completed document's files for Download / Print (from the server); signed ones as their signed copy */
const fileChoices = (doc: any): ExportFileChoice[] =>
    ((doc.download_files ?? []) as { key: string; label: string; signed: boolean; attachment_id: number | null }[]).map((file) => ({
        key: file.key,
        label: file.label,
        attachmentId: file.attachment_id,
        variant: file.signed ? 'signed' : null,
        tag: file.signed ? 'Signed' : 'Reviewed',
    }));

export default function ArchivedDocumentsIndex() {
    const { props, url } = usePage();
    const documents = (props.dbDocuments || []) as any[];
    const departments = (props.dbDepartments || []) as any[];
    const documentTypes = (props.dbDocumentTypes || []) as any[];

    // Determine current role segment from URL or prop
    const urlSegment = url?.split('/')[1] || 'receiving';
    const currentRole = ((props.role as string) === 'department_head' || urlSegment === 'department-head') ? 'department-head' : ((props.role as string) || urlSegment || 'receiving');

    const [searchQuery, setSearchQuery] = useState('');
    const [currentPage, setCurrentPage] = useState(1);
    const [pageSize, setPageSize] = useState(20);
    const [activeTab, setActiveTab] = useState<'all' | 'approved' | 'completed' | 'archived'>('all');
    // Choices wait in the draft until Apply; the list shows the applied ones (the search works as you type)
    const [draft, setDraft] = useState<ArchiveFilters>(NO_FILTERS);
    const [applied, setApplied] = useState<ArchiveFilters>(NO_FILTERS);
    const [exportModalOpen, setExportModalOpen] = useState(false);
    const [previewDoc, setPreviewDoc] = useState<any | null>(null);
    // Paper copy of a finished document: the final signed copy (or the file when nothing was signed), PIN first
    const [fileAction, setFileAction] = useState<{ doc: any; mode: 'download' | 'print' } | null>(null);
    const [toast, setToast] = useState<string | null>(null);
    // A newer message restarts the timer instead of being hidden by the previous one
    const toastTimer = useRef<number | undefined>(undefined);
    const showToast = (message: string) => {
        setToast(message);
        window.clearTimeout(toastTimer.current);
        toastTimer.current = window.setTimeout(() => setToast(null), 4000);
    };

    // Finished on or before the ARTA due day (documents without a deadline count as on time)
    const onTime = useMemo(() => {
        const count = documents.filter((doc: any) => !getArtaDaysLate(doc)).length;

        return { count, rate: documents.length > 0 ? Math.round((count / documents.length) * 100) : 100 };
    }, [documents]);

    const tabCounts = useMemo(() => {
        const counts = { all: documents.length, approved: 0, completed: 0, archived: 0 };
        documents.forEach((doc: any) => {
            const s = (doc.status || '').toLowerCase();

            if (s === 'approved') {
counts.approved++;
} else if (s === 'completed') {
counts.completed++;
} else {
counts.archived++;
}
        });

        return counts;
    }, [documents]);

    const filteredDocs = useMemo(() => {
        const q = searchQuery.trim().toLowerCase();
        const result = documents.filter((doc: any) => {
            const s = (doc.status || '').toLowerCase();

            // Tab filtering
            if (activeTab === 'approved' && s !== 'approved') {
return false;
}

            if (activeTab === 'completed' && s !== 'completed') {
return false;
}

            if (activeTab === 'archived' && s !== 'archived' && s !== 'archive') {
return false;
}

            // Finished from – to (whole office days)
            const finishedDay = officeDay(finishedAt(doc));

            if (applied.from && finishedDay < applied.from) {
return false;
}

            if (applied.to && finishedDay > applied.to) {
return false;
}

            if (applied.type && String(doc.type_id) !== applied.type) {
return false;
}

            if (applied.dept && String(doc.department_id) !== applied.dept) {
return false;
}

            // ARTA standing
            const late = getArtaDaysLate(doc) ?? 0;

            if (applied.arta === 'compliant' && late > 0) {
return false;
}

            if (applied.arta === 'overdue' && late === 0) {
return false;
}

            return !q ||
                (doc.reference_number || '').toLowerCase().includes(q) ||
                (doc.tracking_number || '').toLowerCase().includes(q) ||
                (doc.title || '').toLowerCase().includes(q) ||
                (doc.department?.department_name || '').toLowerCase().includes(q) ||
                (doc.type?.type_name || '').toLowerCase().includes(q) ||
                (doc.sender || '').toLowerCase().includes(q);
        });

        const time = (value: string | null) => new Date(value || 0).getTime();
        const [field, direction] = applied.sort.split('_') as ['finished' | 'filed' | 'ref', 'asc' | 'desc'];
        const sign = direction === 'asc' ? 1 : -1;

        return result.sort((a: any, b: any) => {
            if (field === 'ref') {
                return sign * (a.reference_number || '').localeCompare(b.reference_number || '');
            }

            return sign * (field === 'filed' ? time(filedAt(a)) - time(filedAt(b)) : time(finishedAt(a)) - time(finishedAt(b)));
        });
    }, [documents, searchQuery, activeTab, applied]);

    const paginatedDocs = useMemo(() => {
        const start = (currentPage - 1) * pageSize;

        return filteredDocs.slice(start, start + pageSize);
    }, [filteredDocs, currentPage, pageSize]);

    const appliedCount = [applied.from || applied.to, applied.type, applied.dept, applied.arta, applied.sort !== NO_FILTERS.sort].filter(Boolean).length;
    const setFilter = (changes: Partial<ArchiveFilters>) => setDraft((current) => ({ ...current, ...changes }));

    const applyFilters = (next: ArchiveFilters) => {
        setDraft(next);
        setApplied(next);
        setCurrentPage(1);
    };

    // Column headings sort at once (the order is part of the filters too)
    const sortBy = (field: 'ref' | 'filed' | 'finished') => {
        const [current, direction] = applied.sort.split('_');
        const sort = `${field}_${current === field && direction === 'desc' ? 'asc' : field === 'ref' && current !== field ? 'asc' : 'desc'}` as SortOrder;
        applyFilters({ ...applied, sort });
    };

    const sortIcon = (field: 'ref' | 'filed' | 'finished') => {
        const [current, direction] = applied.sort.split('_');

        if (current !== field) {
            return null;
        }

        return direction === 'asc' ? <ArrowUp className="h-3 w-3" /> : <ArrowDown className="h-3 w-3" />;
    };

    const handleExportCSV = () => {
        const header = [
            'Reference Number',
            'Tracking Number',
            'Title',
            'Document Type',
            'Department',
            'Date Filed',
            'Date Finished',
            'Final Status',
            'ARTA Processing Days',
            'ARTA Status',
        ];
        const rows = filteredDocs.map((d: any) => {
            const late = getArtaDaysLate(d) ?? 0;
            const artaStatus = late > 0 ? `Late (${late}d)` : 'On time';

            return [
                d.reference_number,
                d.tracking_number ?? '',
                d.title ?? '',
                d.type?.type_name ?? '',
                d.department?.department_name ?? '',
                officeDay(filedAt(d)),
                officeDay(finishedAt(d)),
                d.status ?? '',
                d.type?.arta_processing_days ?? 3,
                artaStatus,
            ];
        });
        const csv = [header, ...rows].map((r) => r.map((v: any) => `"${String(v).replace(/"/g, '""')}"`).join(',')).join('\n');
        const blob = new Blob([csv], { type: 'text/csv' });
        const urlObj = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = urlObj;
        a.download = `archived-documents-${new Date().toISOString().slice(0, 10)}.csv`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(urlObj);
    };

    return (
        <TrackngoLayout>
            <Head title="Archived Documents — TrackNGo Mati" />

            <div className="space-y-5">
                {/* ── Page Header ────────────────────────────────────────── */}
                <div className="flex flex-wrap items-center justify-between gap-4">
                    <div>
                        <h1 className="text-[20px] font-bold text-[var(--tng-slate-900)]">Archived Documents</h1>
                        <p className="mt-0.5 text-sm text-slate-500" title="Finished on or before the ARTA due date">
                            {onTime.rate}% finished on time ({onTime.count} of {documents.length})
                        </p>
                    </div>

                    <button
                        onClick={() => setExportModalOpen(true)}
                        className="inline-flex items-center gap-2 rounded-lg bg-[#0066cc] px-4 py-2 text-[14px] font-medium text-white shadow-xs transition-all hover:bg-[#005bb5] hover:shadow-sm"
                    >
                        <Download className="h-4 w-4 text-white shrink-0" />
                        Export CSV
                    </button>
                </div>

                {/* ── Tabs (their counts replace the old stat cards) ── */}
                <TabNavigation
                    tabs={[
                        { id: 'all', label: 'All', count: tabCounts.all },
                        { id: 'approved', label: 'Approved', count: tabCounts.approved },
                        { id: 'completed', label: 'Completed', count: tabCounts.completed },
                    ]}
                    activeTab={activeTab}
                    onChange={(tab) => {
                        setActiveTab(tab as any);
                        setCurrentPage(1);
                    }}
                />

                {/* ── Filters: finished dates, type, department, ARTA and order, applied together ── */}
                <ApplyFilterForm
                    changed={JSON.stringify(draft) !== JSON.stringify(applied)}
                    appliedCount={appliedCount}
                    onApply={() => applyFilters(draft)}
                    onClear={() => applyFilters(NO_FILTERS)}
                    className="lg:grid lg:grid-cols-[minmax(19rem,1.5fr)_repeat(4,minmax(0,1fr))_auto]"
                >
                    <div className="sm:w-[20rem] lg:w-auto">
                        <DateRangeFilter label="Finished" from={draft.from} to={draft.to} onChange={(from, to) => setFilter({ from, to })} />
                    </div>
                    <SelectFilter
                        label="All types"
                        value={draft.type}
                        onChange={(type) => setFilter({ type })}
                        options={documentTypes.map((type: any) => ({ value: String(type.type_id), label: type.type_name }))}
                        className="sm:w-40 lg:w-auto"
                    />
                    <SelectFilter
                        label="All departments"
                        value={draft.dept}
                        onChange={(dept) => setFilter({ dept })}
                        options={departments.map((dept: any) => ({ value: String(dept.department_id), label: dept.department_name }))}
                        className="sm:w-44 lg:w-auto"
                    />
                    <SelectFilter
                        label="On time or late"
                        value={draft.arta}
                        onChange={(arta) => setFilter({ arta: arta as ArchiveFilters['arta'] })}
                        options={[{ value: 'compliant', label: 'On time' }, { value: 'overdue', label: 'Late' }]}
                        className="sm:w-40 lg:w-auto"
                    />
                    <SelectFilter
                        label="Latest finished"
                        value={draft.sort === NO_FILTERS.sort ? '' : draft.sort}
                        onChange={(sort) => setFilter({ sort: (sort || NO_FILTERS.sort) as SortOrder })}
                        options={SORT_OPTIONS}
                        className="sm:w-48 lg:w-auto"
                    />
                </ApplyFilterForm>

                {/* ── Main Data Table ────────────────────────────────────── */}
                <div className="tng-snap overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
                    {/* The search works as you type, within the applied filters */}
                    <div className="flex flex-col gap-3 border-b border-slate-100 bg-slate-50/50 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
                        <p className="text-[13px] text-slate-600">
                            {filteredDocs.length.toLocaleString()} {filteredDocs.length === 1 ? 'document' : 'documents'}
                        </p>
                        <SearchInput
                            value={searchQuery}
                            onChange={(value) => {
                                setSearchQuery(value);
                                setCurrentPage(1);
                            }}
                            placeholder="Search reference, tracking no. or title"
                            className="sm:w-80"
                        />
                    </div>
                    <div className="overflow-x-auto w-full">
                        <table className="w-full text-left border-collapse text-[13px] text-slate-700">
                            <thead className="border-b border-[var(--tng-slate-200)] bg-[var(--tng-slate-50)]">
                                <tr>
                                    <th className="px-4 py-3 text-[14px] font-normal text-slate-600">
                                        <button type="button" onClick={() => sortBy('ref')} className="inline-flex items-center gap-1 transition-colors hover:text-[#0066cc]">
                                            Reference Number {sortIcon('ref')}
                                        </button>
                                    </th>
                                    <th className="px-4 py-3 text-[14px] font-normal text-slate-600">Department</th>
                                    <th className="px-4 py-3 text-[14px] font-normal text-slate-600">
                                        <button type="button" onClick={() => sortBy('filed')} className="inline-flex items-center gap-1 whitespace-nowrap transition-colors hover:text-[#0066cc]">
                                            Filed {sortIcon('filed')}
                                        </button>
                                    </th>
                                    <th className="px-4 py-3 text-[14px] font-normal text-slate-600">
                                        <button type="button" onClick={() => sortBy('finished')} className="inline-flex items-center gap-1 whitespace-nowrap transition-colors hover:text-[#0066cc]">
                                            Finished {sortIcon('finished')}
                                        </button>
                                    </th>
                                    <th className="px-4 py-3 text-[14px] font-normal text-slate-600">Final Status</th>
                                    <th className="px-4 py-3 text-[14px] font-normal text-slate-600">ARTA</th>
                                    <th className="px-4 py-3 text-right text-[14px] font-normal text-slate-600">Actions</th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-100 font-normal">
                                {paginatedDocs.map((doc: any) => {
                                    const showUrl = `/${currentRole}/documents/${doc.document_id}`;
                                    const late = getArtaDaysLate(doc);

                                    return (
                                        <tr
                                            key={doc.document_id}
                                            className="group transition-colors odd:bg-white even:bg-slate-50/75 hover:bg-blue-50/40"
                                        >
                                            {/* Reference & Title */}
                                            <td className="px-4 py-3">
                                                <div className="flex items-start gap-2.5">
                                                    <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-slate-100 text-slate-700">
                                                        <FileText className="h-3.5 w-3.5" />
                                                    </div>
                                                    <div className="min-w-0">
                                                        <Link href={showUrl} className="text-[13px] font-normal text-[#0066cc] hover:underline">
                                                            {doc.reference_number}
                                                        </Link>
                                                        <p className="truncate text-[13px] text-slate-700 font-normal max-w-sm">
                                                            {doc.title || 'Untitled Document'}
                                                        </p>
                                                        <div className="flex items-center gap-2 mt-0.5">
                                                            <span className="text-[12px] text-slate-400 font-mono">
                                                                {doc.tracking_number || 'No Tracking #'}
                                                            </span>
                                                            <span className="text-[11px] rounded bg-slate-100 px-1.5 py-0.2 text-slate-600">
                                                                {doc.type?.type_name || 'General'}
                                                            </span>
                                                        </div>
                                                    </div>
                                                </div>
                                            </td>

                                            <td className="px-4 py-3 text-[13px] text-slate-700">{doc.department?.department_name || '—'}</td>
                                            <td className="whitespace-nowrap px-4 py-3 text-[13px] text-slate-700">{shortDate(filedAt(doc))}</td>
                                            <td className="whitespace-nowrap px-4 py-3 text-[13px] text-slate-700">{shortDate(finishedAt(doc))}</td>

                                            <td className="px-4 py-3">
                                                <SeverityPill status={doc.status} />
                                            </td>

                                            {/* ARTA Compliance */}
                                            <td className="px-4 py-3">
                                                {late === null ? (
                                                    <span className="text-slate-400">—</span>
                                                ) : late > 0 ? (
                                                    <span className="whitespace-nowrap rounded-full border border-red-200 bg-red-50 px-2 py-0.5 text-[12px] font-medium text-red-700">{late}d late</span>
                                                ) : (
                                                    <span className="whitespace-nowrap rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[12px] font-medium text-emerald-700">On time</span>
                                                )}
                                            </td>

                                            {/* Actions */}
                                            <td className="px-4 py-3 text-right whitespace-nowrap">
                                                {/* View: the quick overview (which opens the full document); Copy: download or print, PIN first */}
                                                <div className="flex items-center justify-end gap-3">
                                                    <button
                                                        type="button"
                                                        onClick={() => setPreviewDoc(doc)}
                                                        title="View"
                                                        aria-label="View"
                                                        className={ICON_BUTTON}
                                                    >
                                                        <Eye className="h-[18px] w-[18px]" />
                                                    </button>
                                                    {doc.can_download ? (
                                                        <DropdownMenu>
                                                            <DropdownMenuTrigger asChild>
                                                                <button
                                                                    type="button"
                                                                    title={(doc.download_files?.length ?? 0) > 1 ? 'Download or print a file' : doc.signed_file_path ? 'Download or print the final signed copy' : 'Download or print'}
                                                                    aria-label="Download or print"
                                                                    className={ICON_BUTTON}
                                                                >
                                                                    <Printer className="h-[18px] w-[18px]" />
                                                                </button>
                                                            </DropdownMenuTrigger>
                                                            <DropdownMenuContent align="end" className="w-40">
                                                                <DropdownMenuItem onSelect={() => setFileAction({ doc, mode: 'download' })} className="cursor-pointer">
                                                                    <Download className="h-4 w-4" />
                                                                    Download
                                                                </DropdownMenuItem>
                                                                <DropdownMenuItem onSelect={() => setFileAction({ doc, mode: 'print' })} className="cursor-pointer">
                                                                    <Printer className="h-4 w-4" />
                                                                    Print
                                                                </DropdownMenuItem>
                                                            </DropdownMenuContent>
                                                        </DropdownMenu>
                                                    ) : (
                                                        // Keeps the View buttons in one column
                                                        <span className="inline-block w-[26px]" aria-hidden="true" />
                                                    )}
                                                </div>
                                            </td>
                                        </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                    </div>

                    {/* Empty State */}
                    {filteredDocs.length === 0 && (
                        <div className="py-16 text-center">
                            <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-slate-100 text-slate-400">
                                <Archive className="h-6 w-6" />
                            </div>
                            <h3 className="mt-3 text-sm font-semibold text-slate-900">
                                {appliedCount > 0 || searchQuery ? 'No archived documents match' : 'No archived documents yet'}
                            </h3>
                            {(appliedCount > 0 || searchQuery) && (
                                <button
                                    onClick={() => {
 applyFilters(NO_FILTERS); setSearchQuery(''); 
}}
                                    className="mt-4 inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                                >
                                    Clear filters
                                </button>
                            )}
                        </div>
                    )}

                    <TablePagination
                        currentPage={currentPage}
                        pageSize={pageSize}
                        totalItems={filteredDocs.length}
                        onPageChange={setCurrentPage}
                        onPageSizeChange={setPageSize}
                        itemLabel="documents"
                    />
                </div>

                {/* ── Standardized Quick Overview Modal ────────────────────── */}
                <BaseModal
                    isOpen={!!previewDoc}
                    onClose={() => setPreviewDoc(null)}
                    title={previewDoc?.reference_number || 'Archived Document'}
                    description={previewDoc?.tracking_number ? `Tracking No: ${previewDoc.tracking_number}` : 'Archived document record overview'}
                    icon={<Archive className="h-5 w-5 text-blue-600" />}
                    badge="Archived"
                    badgeVariant="default"
                    maxWidth="lg"
                    footer={
                        previewDoc && (
                            <>
                                <ModalSecondaryButton onClick={() => setPreviewDoc(null)}>
                                    Close
                                </ModalSecondaryButton>
                                <Link
                                    href={`/${currentRole}/documents/${previewDoc.document_id}`}
                                    className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-slate-900 px-4 py-2 text-xs font-semibold text-white shadow-sm hover:bg-slate-800 transition-colors"
                                >
                                    <span>Open Document</span>
                                    <ExternalLink className="h-3.5 w-3.5" />
                                </Link>
                            </>
                        )
                    }
                >
                    {previewDoc && (
                        <div className="space-y-4">
                            <ModalSection title="Document Information">
                                <div className="space-y-3">
                                    <div>
                                        <span className="text-[10px] font-semibold text-slate-400 uppercase tracking-wider">
                                            Document Title
                                        </span>
                                        <p className="mt-0.5 text-sm font-semibold text-slate-900">
                                            {previewDoc.title || 'Untitled Document'}
                                        </p>
                                    </div>

                                    <div className="grid grid-cols-2 gap-3 rounded-xl bg-slate-50 p-3 border border-slate-100">
                                        <div>
                                            <span className="text-slate-400 text-[10px] font-medium uppercase">
                                                Department
                                            </span>
                                            <p className="font-semibold text-slate-800 text-xs mt-0.5">
                                                {previewDoc.department?.department_name || 'General'}
                                            </p>
                                        </div>
                                        <div>
                                            <span className="text-slate-400 text-[10px] font-medium uppercase">
                                                Document Type
                                            </span>
                                            <p className="font-semibold text-slate-800 text-xs mt-0.5">
                                                {previewDoc.type?.type_name || 'General'}
                                            </p>
                                        </div>
                                        <div>
                                            <span className="text-slate-400 text-[10px] font-medium uppercase">
                                                Date Filed
                                            </span>
                                            <p className="font-semibold text-slate-800 text-xs mt-0.5">
                                                {previewDoc.date_filed ? new Date(previewDoc.date_filed).toLocaleDateString('en-US', { month: 'short', day: '2-digit', year: 'numeric' }) : '—'}
                                            </p>
                                        </div>
                                        <div>
                                            <span className="text-slate-400 text-[10px] font-medium uppercase">
                                                Final Status
                                            </span>
                                            <div className="mt-1">
                                                <SeverityPill status={previewDoc.status} />
                                            </div>
                                        </div>
                                    </div>
                                </div>
                            </ModalSection>

                            <ModalSection title="ARTA">
                                <p className="text-sm text-slate-700">
                                    {(getArtaDaysLate(previewDoc) ?? 0) > 0
                                        ? <span className="font-medium text-red-700">Finished {getArtaDaysLate(previewDoc)} day(s) late</span>
                                        : <span className="font-medium text-emerald-700">Finished on time</span>}
                                    {previewDoc.type?.arta_processing_days ? ` · ${previewDoc.type.arta_processing_days} working days allowed` : ''}
                                </p>
                            </ModalSection>
                        </div>
                    )}
                </BaseModal>

                {/* ── Export Password Modal ──────────────────────────────── */}
                <ExportPasswordModal
                    isOpen={exportModalOpen}
                    onClose={() => setExportModalOpen(false)}
                    onSuccess={handleExportCSV}
                    documentId={0}
                />

                {/* ── Download / Print a finished document (document PIN first) ── */}
                {fileAction && (
                    <ExportPasswordModal
                        isOpen
                        onClose={() => setFileAction(null)}
                        onSuccess={showToast}
                        documentId={fileAction.doc.document_id}
                        variant={fileAction.doc.signed_file_path ? 'signed' : null}
                        mode={fileAction.mode}
                        identifier={fileAction.doc.reference_number}
                        files={fileChoices(fileAction.doc)}
                    />
                )}

                {toast && (
                    <div role="status" className="fixed right-4 bottom-4 z-50 rounded-lg bg-emerald-600 px-4 py-3 text-sm font-medium text-white shadow-lg">{toast}</div>
                )}
            </div>
        </TrackngoLayout>
    );
}
