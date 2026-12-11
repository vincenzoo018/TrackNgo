import { DateRangeFilter, FilterBar, ResetButton, SelectFilter } from '@/components/trackngo/cart/CartUi';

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
    const day = (iso: string) => new Date(`${iso}T00:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
    const parts: string[] = [];

    if (filters.from || filters.to) {
        parts.push(`Filed ${filters.from ? day(filters.from) : 'any time'} – ${filters.to ? day(filters.to) : 'today'}`);
    } else if (filters.range && filters.range !== 'all') {
        parts.push({ today: 'Today', '7days': 'Past 7 days', '30days': 'Past 30 days', this_month: 'This month' }[filters.range] ?? filters.range);
    }

    const type = documentTypes.find((t) => String(t.id) === String(filters.type));

    if (type) {
parts.push(String(type.name));
}

    const status = statusOptions.find((s) => s.id === filters.status);

    if (status) {
parts.push(String(status.label));
}

    const department = departments.find((d) => String(d.id) === String(filters.department));

    if (department) {
parts.push(String(department.name));
}

    return parts.length ? parts.join(' · ') : 'All documents';
}

/** Filed date range, document type, status and (Admin & CART) department, applied through the query string */
export function ReportFilters({ filters, documentTypes, statusOptions, departments, isFullAccess, onApply }: Props) {
    // A change starts from the current filters; the older preset range gives way to the dates
    const apply = (changes: Partial<ReportFilterValues>) => onApply(filterQuery({ ...filters, range: 'all' }, changes));
    const active = [filters.from || filters.to || (filters.range && filters.range !== 'all'), filters.type, filters.status, isFullAccess && filters.department !== 'all'].filter(Boolean).length;

    return (
        <FilterBar activeCount={active}>
            <DateRangeFilter label="Filed" from={filters.from ?? ''} to={filters.to ?? ''} onChange={(from, to) => apply({ from: from || null, to: to || null })} />
            <SelectFilter
                label="All types"
                value={filters.type ? String(filters.type) : ''}
                onChange={(v) => apply({ type: v ? Number(v) : null })}
                options={documentTypes.map((t) => ({ value: String(t.id), label: String(t.name) }))}
            />
            <SelectFilter
                label="Any status"
                value={filters.status ?? ''}
                onChange={(v) => apply({ status: v || null })}
                options={statusOptions.map((s) => ({ value: String(s.id), label: String(s.label) }))}
            />
            {isFullAccess && (
                <SelectFilter
                    label="All departments"
                    value={filters.department !== 'all' ? String(filters.department) : ''}
                    onChange={(v) => apply({ department: v || 'all' })}
                    options={departments.map((d) => ({ value: String(d.id), label: String(d.name) }))}
                />
            )}
            {active > 0 && <ResetButton onClick={() => onApply({})} />}
        </FilterBar>
    );
}
