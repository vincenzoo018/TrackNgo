import { useState } from 'react';
import { ApplyFilterForm } from '@/components/trackngo/ApplyFilterForm';
import { DateRangeFilter, SelectFilter } from '@/components/trackngo/cart/CartUi';

/** The Dashboard / Reports filters (App\Services\Document\DocumentMetrics::filters) */
export type ReportFilterValues = {
    /** Older preset range ('all', 'today', '7days', '30days', 'this_month'), kept for existing links */
    range?: string;
    department: string;
    from: string | null;
    to: string | null;
    type: number | null;
    status: string | null;
};

export type FilterOption = { id: number | string; name?: string; label?: string; code?: string };

type Props = {
    filters: ReportFilterValues;
    documentTypes: FilterOption[];
    statusOptions: FilterOption[];
    departments: FilterOption[];
    /** Admin & CART: the department filter too */
    isFullAccess: boolean;
    onApply: (query: Record<string, string>) => void;
};

/** The filters as query-string values (empty ones left out) */
export function filterQuery(filters: ReportFilterValues, changes: Partial<ReportFilterValues> = {}): Record<string, string> {
    const merged = { ...filters, ...changes };
    const query: Record<string, string> = {};

    for (const [key, value] of Object.entries(merged)) {
        if (value !== null && value !== undefined && value !== '' && value !== 'all') {
            query[key] = String(value);
        }
    }

    return query;
}

/** "Filed Nov 1, 2026 – Dec 11, 2026 · Permit · Completed" for exports; "All documents" without filters */
export function filterSummary(filters: ReportFilterValues, documentTypes: FilterOption[], statusOptions: FilterOption[], departments: FilterOption[]): string {
    const parts = filterParts(filters, documentTypes, statusOptions, departments);

    return parts.length ? parts.map((p) => p.value).join(' · ') : 'All documents';
}

/** Each applied filter as a label and value, for the downloaded report */
export function filterParts(filters: ReportFilterValues, documentTypes: FilterOption[], statusOptions: FilterOption[], departments: FilterOption[]): { label: string; value: string }[] {
    const day = (iso: string) => new Date(`${iso}T00:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
    const parts: { label: string; value: string }[] = [];

    if (filters.from || filters.to) {
        parts.push({ label: 'Filed', value: `${filters.from ? day(filters.from) : 'any time'} – ${filters.to ? day(filters.to) : 'today'}` });
    } else if (filters.range && filters.range !== 'all') {
        parts.push({ label: 'Filed', value: { today: 'Today', '7days': 'Past 7 days', '30days': 'Past 30 days', this_month: 'This month' }[filters.range] ?? filters.range });
    }

    const type = documentTypes.find((t) => String(t.id) === String(filters.type));

    if (type) {
        parts.push({ label: 'Document type', value: String(type.name) });
    }

    const status = statusOptions.find((s) => s.id === filters.status);

    if (status) {
        parts.push({ label: 'Status', value: String(status.label) });
    }

    const department = departments.find((d) => String(d.id) === String(filters.department));

    if (department) {
        parts.push({ label: 'Department', value: String(department.name) });
    }

    return parts;
}

type Draft = { from: string; to: string; type: string; status: string; department: string };

const draftOf = (filters: ReportFilterValues): Draft => ({
    from: filters.from ?? '',
    to: filters.to ?? '',
    type: filters.type ? String(filters.type) : '',
    status: filters.status ?? '',
    department: filters.department && filters.department !== 'all' ? String(filters.department) : '',
});

/**
 * Filed date range, document type, status and (Admin & CART) department. Choices wait until Apply (or Enter), so the
 * page reloads once with all of them; Clear filters goes back to everything at once.
 */
export function ReportFilters({ filters, documentTypes, statusOptions, departments, isFullAccess, onApply }: Props) {
    const [draft, setDraft] = useState<Draft>(() => draftOf(filters));
    const applied = draftOf(filters);
    const appliedKey = JSON.stringify(applied);

    // The applied filters changed (applied, cleared, a card's link): start again from them
    const [syncedKey, setSyncedKey] = useState(appliedKey);

    if (syncedKey !== appliedKey) {
        setSyncedKey(appliedKey);
        setDraft(JSON.parse(appliedKey) as Draft);
    }

    const appliedCount = [applied.from || applied.to || (filters.range && filters.range !== 'all'), applied.type, applied.status, isFullAccess && applied.department].filter(Boolean).length;
    const set = (changes: Partial<Draft>) => setDraft((current) => ({ ...current, ...changes }));

    return (
        <ApplyFilterForm
            changed={JSON.stringify(draft) !== appliedKey}
            appliedCount={appliedCount}
            onApply={() =>
                onApply(
                    filterQuery({
                        range: 'all',
                        from: draft.from || null,
                        to: draft.to || null,
                        type: draft.type ? Number(draft.type) : null,
                        status: draft.status || null,
                        department: isFullAccess && draft.department ? draft.department : 'all',
                    }),
                )
            }
            onClear={() => {
                setDraft(draftOf({ department: 'all', from: null, to: null, type: null, status: null }));

                if (appliedCount > 0) {
                    onApply({});
                }
            }}
        >
            <div className="sm:w-[21rem]">
                <DateRangeFilter label="Filed" from={draft.from} to={draft.to} onChange={(from, to) => set({ from, to })} />
            </div>
            <SelectFilter
                label="All types"
                value={draft.type}
                onChange={(type) => set({ type })}
                options={documentTypes.map((t) => ({ value: String(t.id), label: String(t.name) }))}
                className="sm:w-44"
            />
            <SelectFilter
                label="Any status"
                value={draft.status}
                onChange={(status) => set({ status })}
                options={statusOptions.map((s) => ({ value: String(s.id), label: String(s.label) }))}
                className="sm:w-40"
            />
            {isFullAccess && (
                <SelectFilter
                    label="All departments"
                    value={draft.department}
                    onChange={(department) => set({ department })}
                    options={departments.map((d) => ({ value: String(d.id), label: String(d.name) }))}
                    className="sm:w-52"
                />
            )}
        </ApplyFilterForm>
    );
}
