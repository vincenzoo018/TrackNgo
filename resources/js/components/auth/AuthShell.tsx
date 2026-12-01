import { Link } from '@inertiajs/react';
import type { ReactNode } from 'react';

/**
 * The sign-in pages' frame (login, forgot password), filling the whole screen. On wide screens the City of Mati blue
 * panel takes the left side and the white form side overlaps it with a large curve; on phones and tablets the panel
 * is on top and the form slides over it as a sheet that fills the rest of the screen. The panel carries a heading, a
 * short line and an outlined pill button (e.g. "Track a document").
 */
export type AuthPanel = {
    heading: string;
    text: string;
    action?: { label: string; href: string; icon?: ReactNode };
};

const BLUE = 'bg-[linear-gradient(155deg,#0a1a40_0%,#12317a_55%,#1e40af_100%)]';

/** The City of Mati seal, sized for its largest use here (96 px on sharp screens); the full PNG is 190 KB */
const SEAL = '/image/mati-seal-192.webp';

export default function AuthShell({ panel, children }: { panel: AuthPanel; children: ReactNode }) {
    const year = new Date().getFullYear();

    return (
        <div className="flex min-h-dvh w-full flex-col overflow-x-hidden bg-white font-sans lg:flex-row">
            {/* Blue panel */}
            <aside className={`relative isolate flex shrink-0 flex-col items-center justify-center overflow-hidden px-6 pb-20 pt-10 text-center text-white sm:px-10 sm:pb-24 sm:pt-14 lg:w-[46%] lg:py-16 lg:pl-14 lg:pr-[180px] ${BLUE}`}>
                <div className="absolute -left-1/4 -top-1/4 -z-10 size-[80%] rounded-full bg-blue-400/20 blur-3xl" aria-hidden="true" />
                <div
                    className="absolute inset-0 -z-10 bg-[radial-gradient(rgba(255,255,255,0.5)_1px,transparent_1px)] [background-size:22px_22px] opacity-[0.12] [mask-image:radial-gradient(ellipse_at_center,black_20%,transparent_75%)]"
                    aria-hidden="true"
                />
                {/* Small WebP (14 KB) instead of the 190 KB PNG: at 5% opacity the faint watermark looks the same */}
                <img src={SEAL} width={192} height={214} alt="" aria-hidden="true" decoding="async" fetchPriority="low" className="absolute -bottom-[25%] -left-[25%] -z-10 h-auto w-[75%] opacity-[0.05] grayscale" />

                <span className="grid place-items-center rounded-full bg-white/10 p-2 ring-1 ring-white/20 backdrop-blur-sm">
                    <img src={SEAL} width={192} height={214} alt="Seal of the City of Mati" fetchPriority="high" className="h-14 w-14 drop-shadow-[0_8px_18px_rgba(0,0,0,0.35)] sm:h-16 sm:w-16 lg:h-24 lg:w-24" />
                </span>
                <p className="mt-3 text-[12px] font-semibold uppercase tracking-[0.3em] text-blue-100/80">TrackNGo</p>

                <h1 className="mt-6 text-[28px] font-bold leading-tight tracking-tight sm:text-[32px] lg:mt-10 lg:text-[40px]">{panel.heading}</h1>
                <span className="mt-3 h-[3px] w-10 rounded-full bg-amber-300" aria-hidden="true" />
                <p className="mt-3 max-w-[320px] text-[14px] leading-relaxed text-blue-100/85 lg:max-w-[340px] lg:text-[16px]">{panel.text}</p>

                {panel.action && (
                    <Link
                        href={panel.action.href}
                        className="mt-7 inline-flex items-center gap-2 rounded-full border-2 border-white/85 px-7 py-2.5 text-[13px] font-semibold uppercase tracking-[0.12em] text-white transition hover:bg-white hover:text-[var(--tng-blue-800)] focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-white/40"
                    >
                        {panel.action.icon}
                        {panel.action.label}
                    </Link>
                )}

                <p className="absolute bottom-6 hidden text-[11px] text-blue-200/60 lg:block">&copy; {year} City Government of Mati</p>
            </aside>

            {/* Form side: overlaps the panel with a large curve and fills the rest of the screen */}
            <main className="relative z-10 -mt-12 flex flex-1 flex-col rounded-tl-[64px] bg-white sm:-mt-14 sm:rounded-tl-[88px] lg:-ml-[140px] lg:mt-0 lg:rounded-l-[140px]">
                <span className={`pointer-events-none absolute right-0 top-0 h-14 w-14 rounded-bl-full opacity-95 sm:h-20 sm:w-20 lg:h-32 lg:w-32 ${BLUE}`} aria-hidden="true" />
                <div className="flex flex-1 items-start justify-center px-6 pb-8 pt-16 sm:px-10 sm:pt-20 lg:items-center lg:px-16 lg:py-14">
                    <div className="tng-fade-in w-full max-w-[400px]">{children}</div>
                </div>
                <p className="pb-6 text-center text-[12px] text-slate-400 lg:hidden">&copy; {year} City Government of Mati</p>
            </main>
        </div>
    );
}

/** Pill-shaped input with a light blue fill (the icon sits at the left) */
export const authInputClass =
    'block h-12 w-full rounded-full border border-transparent bg-[#eef3fb] pl-11 pr-4 text-[15px] text-slate-900 outline-none transition placeholder:text-slate-400 hover:bg-[#e7eefa] focus:border-[var(--tng-blue-600)] focus:bg-white focus:ring-4 focus:ring-[var(--tng-blue-600)]/15 aria-[invalid=true]:border-red-500 aria-[invalid=true]:bg-white aria-[invalid=true]:focus:ring-red-500/15';

export const authIconClass =
    'pointer-events-none absolute left-4 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400 transition-colors group-focus-within:text-[var(--tng-blue-600)]';

export const authPrimaryButton =
    'group mx-auto flex h-12 w-full max-w-[260px] cursor-pointer items-center justify-center gap-2 rounded-full bg-[var(--tng-blue-800)] px-6 text-[14px] font-semibold uppercase tracking-[0.12em] text-white shadow-lg shadow-blue-900/25 outline-none transition hover:bg-[#1e3a8a] focus-visible:ring-4 focus-visible:ring-[var(--tng-blue-600)]/30 active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-60';
