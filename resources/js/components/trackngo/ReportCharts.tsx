import { AlertTriangle, BarChart3, CheckCircle2, Clock, Table2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { Bar, BarChart, CartesianGrid, LabelList, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { FILING_UNIT_LABEL, OFFICE_STATUS_LABEL, daysLabel, documentsLabel, formatNumber } from '@/lib/report-figures';
import type { ReportFigures, ReportOfficeRow, ReportStatusPart } from '@/lib/report-figures';
import { cn } from '@/lib/utils';

/**
 * The Dashboard and Reports charts, drawn from the same exact figures (App\Services\Report\ReportFigures): documents
 * filed per day / week / month, the status split, and each office's days taken against days allowed. Every value is
 * printed or one click away (the filings table); nothing is estimated.
 */

const ACCENT = '#0066cc';
const DANGER = '#dc2626';
const AXIS_TEXT = '#64748b';
const GRID = '#eef2f6';

/** Text printed inside a status block: white on the darker fills, near-black on amber */
const STATUS_INK: Record<ReportStatusPart['key'], string> = { completed: '#ffffff', in_progress: '#ffffff', returned: '#191919', vetoed: '#ffffff' };

/** The offices shown in the days chart (the Reports table lists them all) */
const OFFICE_ROWS = 8;

export function ChartCard({ title, subtitle, action, children, className }: { title: string; subtitle?: ReactNode; action?: ReactNode; children: ReactNode; className?: string }) {
    return (
        <section className={cn('flex min-w-0 flex-col rounded-xl border border-[var(--tng-slate-200)] bg-white p-5 shadow-xs', className)}>
            <div className="mb-4 flex items-start justify-between gap-3">
                <div className="min-w-0">
                    <h2 className="text-[18px] font-medium text-[#0066cc] md:text-[20px]">{title}</h2>
                    {subtitle && <p className="mt-0.5 text-xs text-[var(--tng-slate-500)]">{subtitle}</p>}
                </div>
                {action}
            </div>
            {children}
        </section>
    );
}

function EmptyChart({ message }: { message: string }) {
    return <div className="flex min-h-[12rem] flex-1 items-center justify-center rounded-lg bg-slate-50/70 text-[13px] text-slate-500">{message}</div>;
}

/** Documents filed per day (a month or less), week or month, every period listed; a table view gives each number */
export function FilingsChart({ figures, className }: { figures: ReportFigures; className?: string }) {
    const [view, setView] = useState<'chart' | 'table'>('chart');
    const { rows, unit } = figures.filings;
    const total = rows.reduce((sum, row) => sum + row.count, 0);

    // A number on each bar while there are few of them; with many, only the busiest (the axis, tooltip and table carry
    // the rest). By value: the chart leaves out empty bars, so their positions do not match the rows
    const peak = Math.max(0, ...rows.map((row) => row.count));
    const labelled = (value: number) => value > 0 && (rows.length <= 14 || value === peak);

    return (
        <ChartCard
            title={`Documents Filed per ${FILING_UNIT_LABEL[unit]}`}
            subtitle={`${figures.period.label} · ${documentsLabel(total)}`}
            className={className}
            action={
                <div className="inline-flex shrink-0 rounded-lg border border-slate-200 p-0.5" role="group" aria-label="Show as">
                    {(['chart', 'table'] as const).map((option) => (
                        <button
                            key={option}
                            type="button"
                            onClick={() => setView(option)}
                            aria-pressed={view === option}
                            title={option === 'chart' ? 'Chart' : 'Table'}
                            className={cn('rounded-md p-1.5 transition-colors', view === option ? 'bg-slate-100 text-slate-900' : 'text-slate-400 hover:text-slate-700')}
                        >
                            {option === 'chart' ? <BarChart3 className="h-4 w-4" /> : <Table2 className="h-4 w-4" />}
                        </button>
                    ))}
                </div>
            }
        >
            {total === 0 ? (
                <EmptyChart message="No documents filed in this period" />
            ) : view === 'table' ? (
                <div className="max-h-72 overflow-y-auto rounded-lg border border-slate-100">
                    <table className="w-full text-left text-[13px] text-slate-700">
                        <thead className="sticky top-0 bg-slate-50 text-slate-500">
                            <tr>
                                <th className="px-3 py-2 font-medium">{FILING_UNIT_LABEL[unit]}</th>
                                <th className="px-3 py-2 text-right font-medium">Documents filed</th>
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 tabular-nums">
                            {rows.map((row) => (
                                <tr key={row.start}>
                                    <td className="px-3 py-1.5">{row.full}</td>
                                    <td className="px-3 py-1.5 text-right">{row.count.toLocaleString()}</td>
                                </tr>
                            ))}
                        </tbody>
                        <tfoot className="border-t border-slate-200 font-semibold text-slate-900">
                            <tr>
                                <td className="px-3 py-2">Total</td>
                                <td className="px-3 py-2 text-right tabular-nums">{total.toLocaleString()}</td>
                            </tr>
                        </tfoot>
                    </table>
                </div>
            ) : (
                <div className="h-72 w-full" role="img" aria-label={`Documents filed per ${unit}, ${figures.period.label}: ${total} in all`}>
                    <ResponsiveContainer width="100%" height="100%">
                        <BarChart data={rows} margin={{ top: 22, right: 8, left: 4, bottom: 0 }}>
                            <CartesianGrid vertical={false} stroke={GRID} />
                            <XAxis dataKey="label" tick={{ fontSize: 11, fill: AXIS_TEXT }} tickLine={false} axisLine={{ stroke: '#e2e8f0' }} interval="preserveStartEnd" minTickGap={10} />
                            <YAxis
                                allowDecimals={false}
                                width={44}
                                tick={{ fontSize: 11, fill: AXIS_TEXT }}
                                tickLine={false}
                                axisLine={false}
                                label={{ value: 'Documents filed', angle: -90, position: 'insideLeft', offset: 8, style: { fontSize: 11, fill: AXIS_TEXT, textAnchor: 'middle' } }}
                            />
                            <Tooltip
                                cursor={{ fill: '#f1f5f9' }}
                                content={({ active, payload }) => {
                                    const row = active ? (payload?.[0]?.payload as (typeof rows)[number] | undefined) : undefined;

                                    return row ? (
                                        <div className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs shadow-md">
                                            <p className="font-semibold text-slate-800">{row.full}</p>
                                            <p className="mt-0.5 text-slate-600">{documentsLabel(row.count)} filed</p>
                                        </div>
                                    ) : null;
                                }}
                            />
                            <Bar dataKey="count" name="Documents filed" fill={ACCENT} maxBarSize={24} radius={[4, 4, 0, 0]} isAnimationActive={false}>
                                <LabelList
                                    dataKey="count"
                                    content={({ x, y, width, value }) =>
                                        labelled(Number(value)) ? (
                                            <text x={Number(x) + Number(width) / 2} y={Number(y) - 6} textAnchor="middle" fontSize={11} fill="#334155">
                                                {Number(value).toLocaleString()}
                                            </text>
                                        ) : null
                                    }
                                />
                            </Bar>
                        </BarChart>
                    </ResponsiveContainer>
                </div>
            )}
        </ChartCard>
    );
}

/** One whole split into its statuses (a segmented bar with each share printed), the counts listed, and the deadline standing */
export function StatusSplit({ figures, className }: { figures: ReportFigures; className?: string }) {
    const { totals, status } = figures;
    const parts = status.filter((part) => part.count > 0);

    return (
        <ChartCard title="Documents by Status" subtitle={`${figures.period.label} · ${documentsLabel(totals.documents)}`} className={className}>
            {totals.documents === 0 ? (
                <EmptyChart message="No documents in this period" />
            ) : (
                <div className="flex flex-1 flex-col">
                    <div className="flex h-7 w-full gap-[2px]" role="img" aria-label={status.map((p) => `${p.label} ${p.count} (${formatNumber(p.percent)}%)`).join(', ')}>
                        {parts.map((part) => (
                            <div
                                key={part.key}
                                title={`${part.label}: ${documentsLabel(part.count)} (${formatNumber(part.percent)}%)`}
                                className="flex min-w-[4px] items-center overflow-hidden rounded-[4px] px-2 text-[12px] font-semibold"
                                style={{ flexGrow: part.count, flexBasis: 0, backgroundColor: part.color, color: STATUS_INK[part.key] }}
                            >
                                {part.percent >= 10 && <span className="whitespace-nowrap">{formatNumber(part.percent)}%</span>}
                            </div>
                        ))}
                    </div>

                    <ul className="mt-4 divide-y divide-slate-100 text-[13px]">
                        {status.map((part) => (
                            <li key={part.key} className="flex items-center gap-2.5 py-2">
                                <span className="h-2.5 w-2.5 shrink-0 rounded-sm" style={{ backgroundColor: part.color }} aria-hidden="true" />
                                <span className="flex-1 text-slate-700">{part.label}</span>
                                <span className="w-12 text-right font-semibold tabular-nums text-slate-900">{part.count.toLocaleString()}</span>
                                <span className="w-14 text-right tabular-nums text-slate-500">{formatNumber(part.percent)}%</span>
                            </li>
                        ))}
                    </ul>

                    {/* Against the ARTA deadline */}
                    <ul className="mt-auto divide-y divide-slate-100 border-t border-slate-200 pt-1 text-[13px]">
                        <DeadlineFigure
                            icon={<CheckCircle2 className="h-4 w-4 text-emerald-600" />}
                            label="On time"
                            value={totals.with_deadline > 0 ? `${totals.on_time} of ${totals.with_deadline}` : '—'}
                            detail={totals.on_time_rate === null ? '' : `${formatNumber(totals.on_time_rate)}%`}
                        />
                        <DeadlineFigure
                            icon={<AlertTriangle className={cn('h-4 w-4', totals.overdue > 0 ? 'text-red-600' : 'text-slate-400')} />}
                            label="Overdue, still open"
                            value={totals.overdue.toLocaleString()}
                        />
                        <DeadlineFigure
                            icon={<AlertTriangle className={cn('h-4 w-4', totals.finished_late > 0 ? 'text-amber-600' : 'text-slate-400')} />}
                            label="Finished late"
                            value={totals.finished_late.toLocaleString()}
                        />
                        <DeadlineFigure
                            icon={<Clock className={cn('h-4 w-4', totals.due_soon > 0 ? 'text-amber-600' : 'text-slate-400')} />}
                            label="Due within 2 days"
                            value={totals.due_soon.toLocaleString()}
                        />
                    </ul>
                </div>
            )}
        </ChartCard>
    );
}

function DeadlineFigure({ icon, label, value, detail = '' }: { icon: ReactNode; label: string; value: string; detail?: string }) {
    return (
        <li className="flex items-center gap-2.5 py-2">
            <span className="shrink-0">{icon}</span>
            <span className="flex-1 text-slate-700">{label}</span>
            <span className="text-right font-semibold tabular-nums text-slate-900">{value}</span>
            <span className="w-14 text-right tabular-nums text-slate-500">{detail}</span>
        </li>
    );
}

/**
 * Each office's completed documents: average working days taken from filing to completion (the bar) against the
 * days the ARTA allowed them (the tick), with both numbers printed. Red with a warning icon when it took longer.
 */
export function OfficeDaysChart({ figures, className }: { figures: ReportFigures; className?: string }) {
    const rows = useMemo(
        () =>
            figures.offices
                .filter((office): office is ReportOfficeRow & { avg_days_taken: number } => office.avg_days_taken !== null)
                .sort((a, b) => b.avg_days_taken - (b.avg_days_allowed ?? 0) - (a.avg_days_taken - (a.avg_days_allowed ?? 0)))
                .slice(0, OFFICE_ROWS),
        [figures.offices],
    );
    const scale = Math.max(1, ...rows.map((row) => Math.max(row.avg_days_taken, row.avg_days_allowed ?? 0))) * 1.1;

    return (
        <ChartCard title="Days Taken vs Allowed by Office" subtitle="Completed documents · average working days from filing to completion" className={className}>
            {rows.length === 0 ? (
                <EmptyChart message="No completed documents in this period" />
            ) : (
                <div className="flex flex-1 flex-col">
                    <div className="mb-3 flex flex-wrap items-center gap-x-5 gap-y-1 text-[12px] text-slate-600">
                        <span className="inline-flex items-center gap-1.5">
                            <span className="h-2.5 w-4 rounded-full" style={{ backgroundColor: ACCENT }} aria-hidden="true" />
                            Avg. days taken
                        </span>
                        <span className="inline-flex items-center gap-1.5">
                            <span className="h-3.5 w-[2px] bg-slate-700" aria-hidden="true" />
                            Avg. days allowed (ARTA)
                        </span>
                        <span className="inline-flex items-center gap-1.5">
                            <AlertTriangle className="h-3.5 w-3.5 text-red-600" />
                            Took longer than allowed
                        </span>
                    </div>
                    <ul className="space-y-3">
                        {rows.map((row) => {
                            const over = row.avg_days_allowed !== null && row.avg_days_taken > row.avg_days_allowed;

                            return (
                                <li
                                    key={row.id}
                                    className="grid grid-cols-[minmax(0,6.5rem)_minmax(0,1fr)_auto] items-center gap-3 sm:grid-cols-[minmax(0,10rem)_minmax(0,1fr)_auto]"
                                    title={`${row.name}: ${daysLabel(row.avg_days_taken)} taken on average, ${daysLabel(row.avg_days_allowed)} allowed · ${documentsLabel(row.timed_complete)} completed`}
                                >
                                    <span className="truncate text-[13px] text-slate-700">{row.code}</span>
                                    <div className={cn('relative h-2.5 rounded-full', over ? 'bg-red-50' : 'bg-blue-50')} role="img" aria-label={`${row.name}: ${daysLabel(row.avg_days_taken)} taken, ${daysLabel(row.avg_days_allowed)} allowed`}>
                                        <div className="h-full rounded-full" style={{ width: `${(row.avg_days_taken / scale) * 100}%`, backgroundColor: over ? DANGER : ACCENT }} />
                                        {row.avg_days_allowed !== null && (
                                            <span className="absolute -top-1 -bottom-1 w-[2px] bg-slate-700" style={{ left: `${(row.avg_days_allowed / scale) * 100}%` }} aria-hidden="true" />
                                        )}
                                    </div>
                                    <span className="inline-flex items-center justify-end gap-1 whitespace-nowrap text-[13px] tabular-nums text-slate-700">
                                        {over && <AlertTriangle className="h-3.5 w-3.5 text-red-600" aria-label={OFFICE_STATUS_LABEL.slow} />}
                                        <span className="font-semibold text-slate-900">{formatNumber(row.avg_days_taken)}</span>
                                        <span className="text-slate-500">/ {row.avg_days_allowed === null ? '—' : formatNumber(row.avg_days_allowed)} days</span>
                                    </span>
                                </li>
                            );
                        })}
                    </ul>
                </div>
            )}
        </ChartCard>
    );
}

/** The three charts, filings and status side by side, offices below */
export function ReportCharts({ figures }: { figures: ReportFigures }) {
    return (
        <div className="tng-snap grid grid-cols-1 gap-5 lg:grid-cols-5">
            <FilingsChart figures={figures} className="lg:col-span-3" />
            <StatusSplit figures={figures} className="lg:col-span-2" />
            <OfficeDaysChart figures={figures} className="lg:col-span-5" />
        </div>
    );
}
