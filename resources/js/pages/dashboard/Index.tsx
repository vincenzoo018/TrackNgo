import { Head, router } from '@inertiajs/react';
import { AlertTriangle, CheckCircle2, Clock, FileText, RotateCcw } from 'lucide-react';
import { useState } from 'react';
import { PendingOrdinancesPanel } from '@/components/trackngo/CompliancePanels';
import type { PendingOrdinance } from '@/components/trackngo/CompliancePanels';
import { ReportCharts } from '@/components/trackngo/ReportCharts';
import { ReportDocumentsTable, REPORT_LIST_TABS } from '@/components/trackngo/ReportDocumentsTable';
import type { ReportDocumentList, ReportListTab } from '@/components/trackngo/ReportDocumentsTable';
import { ReportDownload } from '@/components/trackngo/ReportDownload';
import { ReportFilters, filterParts, filterSummary } from '@/components/trackngo/ReportFilters';
import type { FilterOption, ReportFilterValues } from '@/components/trackngo/ReportFilters';
import { StatCard } from '@/components/trackngo/StatCard';
import TrackngoLayout from '@/layouts/trackngo/TrackngoLayout';
import { EMPTY_FIGURES } from '@/lib/report-figures';
import type { ReportFigures } from '@/lib/report-figures';

export interface KpiMetrics {
    totalDocuments: number;
    completedDocuments: number;
    inProgressDocuments: number;
    returnedDocuments: number;
    /** Still open past the ARTA deadline right now (the list's Overdue tab) */
    overdueDocuments: number;
}

export interface KpiLinks {
    total: string;
    completed: string;
    inProgress: string;
    returned: string;
    overdue: string;
}

export interface DashboardProps {
    kpiMetrics?: KpiMetrics;
    kpiLinks?: KpiLinks;
    /** The same exact figures as Reports (App\Services\Report\ReportFigures) */
    figures?: ReportFigures;
    /** The documents behind the figures, in the Reports table's tabs */
    documentList?: ReportDocumentList;
    isFullAccess?: boolean;
    currentRole?: string;
    userRoleName?: string;
    userName?: string;
    userDepartment?: string;
    filters?: ReportFilterValues;
    departments?: FilterOption[];
    documentTypes?: FilterOption[];
    statusOptions?: FilterOption[];
    /** Mayor / Acting Mayor: ordinances and resolutions to sign or veto (LGC Sec. 54) */
    pendingOrdinances?: PendingOrdinance[];
}

export default function UnifiedDashboard({
    kpiMetrics = { totalDocuments: 0, completedDocuments: 0, inProgressDocuments: 0, returnedDocuments: 0, overdueDocuments: 0 },
    kpiLinks = { total: '#documents', completed: '#documents', inProgress: '#documents', returned: '#documents', overdue: '/admin/documents?tab=overdue' },
    figures = EMPTY_FIGURES,
    documentList = { rows: [], total: 0, truncated: false, everyone: false },
    isFullAccess = false,
    currentRole = 'admin',
    userRoleName = 'User',
    userName = 'User',
    userDepartment = 'LGU Mati',
    filters = { range: 'all', department: 'all', from: null, to: null, type: null, status: null },
    departments = [],
    documentTypes = [],
    statusOptions = [],
    pendingOrdinances,
}: DashboardProps) {
    const [listTab, setListTab] = useState<ReportListTab>(() => {
        const requested = typeof window !== 'undefined' ? new URLSearchParams(window.location.search).get('list') : null;

        return REPORT_LIST_TABS.includes(requested as ReportListTab) ? (requested as ReportListTab) : 'all';
    });
    const department = departments.find((d) => String(d.id) === String(filters.department));

    const applyFilters = (query: Record<string, string>) => {
        router.get(window.location.pathname, query, { preserveState: true, preserveScroll: true, replace: true });
    };

    return (
        <TrackngoLayout>
            <Head title="Dashboard — TrackNGo Mati" />

            <div className="space-y-5 pb-12">
                <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
                    <div>
                        <h1 className="text-[20px] font-bold text-[var(--tng-slate-900)]">Dashboard</h1>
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

                {/* Documents / Completed / In Progress / Returned narrow this page to that status; Overdue turns red (instead of a banner) */}
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-5">
                    <StatCard label="Documents" value={kpiMetrics.totalDocuments} icon={FileText} href={kpiLinks.total} />
                    <StatCard label="Completed" value={kpiMetrics.completedDocuments} icon={CheckCircle2} href={kpiLinks.completed} />
                    <StatCard label="In Progress" value={kpiMetrics.inProgressDocuments} icon={Clock} href={kpiLinks.inProgress} />
                    <StatCard label="Returned" value={kpiMetrics.returnedDocuments} icon={RotateCcw} href={kpiLinks.returned} />
                    <StatCard
                        label="Overdue"
                        value={kpiMetrics.overdueDocuments}
                        subtitle={kpiMetrics.overdueDocuments > 0 ? 'Past ARTA deadline · View' : 'None past deadline'}
                        icon={AlertTriangle}
                        tone="alert"
                        href={kpiLinks.overdue}
                    />
                </div>

                {/* ── LEGAL DEADLINES: the Mayor's ordinances to sign or veto ── */}
                {pendingOrdinances && <PendingOrdinancesPanel items={pendingOrdinances} role={currentRole} />}

                <ReportCharts figures={figures} />

                {/* The documents counted above; each row opens the document */}
                <ReportDocumentsTable
                    list={documentList}
                    currentRole={currentRole}
                    tab={listTab}
                    onTabChange={setListTab}
                    filterLabel={filterSummary(filters, documentTypes, statusOptions, departments)}
                />
            </div>
        </TrackngoLayout>
    );
}
