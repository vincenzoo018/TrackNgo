import { Check, SlidersHorizontal } from 'lucide-react';
import { useState } from 'react';
import type { ReactNode } from 'react';
import { ResetButton, buttonStyles } from '@/components/trackngo/cart/CartUi';
import { cn } from '@/lib/utils';

type Props = {
    /** Filter controls: their choices wait until Apply (or Enter) */
    children: ReactNode;
    /** Shown first and always, e.g. a search box that works as you type */
    leading?: ReactNode;
    /** Whether the choices differ from the applied filters (Apply is off until they do) */
    changed: boolean;
    /** How many filters are applied (shown on the phone's Filters button; Clear filters appears with any) */
    appliedCount: number;
    onApply: () => void;
    /** Back to no filters at once */
    onClear: () => void;
    /** Layout of the row on wider screens, e.g. a grid that shares the width between the filters */
    className?: string;
};

/**
 * One row of filters with an Apply button, so the list or page changes once, with every choice together. On phones
 * the filters fold behind a Filters button.
 */
export function ApplyFilterForm({ children, leading, changed, appliedCount, onApply, onClear, className }: Props) {
    const [open, setOpen] = useState(false);

    return (
        <form
            onSubmit={(event) => {
                event.preventDefault();

                if (changed) {
                    onApply();
                }
            }}
            className={cn('flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center', className)}
        >
            {leading}
            <button
                type="button"
                onClick={() => setOpen((value) => !value)}
                aria-expanded={open}
                className="inline-flex h-9 w-full items-center justify-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 text-[13px] font-medium text-slate-700 shadow-2xs sm:hidden"
            >
                <SlidersHorizontal className="h-4 w-4 text-slate-500" />
                Filters
                {appliedCount > 0 && <span className="rounded-full bg-[#0066cc] px-1.5 text-[11px] font-semibold text-white">{appliedCount}</span>}
            </button>
            <div className={cn(open ? 'flex' : 'hidden', 'flex-col gap-2 sm:contents')}>
                {children}
                <div className="flex items-center gap-1.5">
                    <button type="submit" disabled={!changed} className={cn(buttonStyles.primary, 'h-9 py-0')}>
                        <Check className="h-4 w-4" />
                        Apply
                    </button>
                    {(appliedCount > 0 || changed) && <ResetButton onClick={onClear} />}
                </div>
            </div>
        </form>
    );
}
