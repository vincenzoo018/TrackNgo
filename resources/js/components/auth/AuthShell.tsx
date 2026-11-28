import type { ReactNode } from 'react';

/**
 * The sign-in pages' frame (login, forgot password): the City of Mati brand panel on the left (a slim header on
 * phones and tablets) and the form centred on the right.
 */
export default function AuthShell({ children }: { children: ReactNode }) {
    const year = new Date().getFullYear();

    return (
        <div className="flex min-h-dvh flex-col bg-white font-sans lg:flex-row">
            {/* Brand panel (desktop) */}
            <aside className="relative isolate hidden overflow-hidden bg-[linear-gradient(155deg,#0a1a40_0%,#12317a_55%,#1e40af_100%)] text-white lg:flex lg:w-[48%] lg:flex-col lg:justify-between lg:p-12 xl:p-14">
                <div className="absolute -left-1/4 -top-1/4 -z-10 size-[80%] rounded-full bg-blue-400/20 blur-3xl" aria-hidden="true" />
                <div
                    className="absolute inset-0 -z-10 bg-[radial-gradient(rgba(255,255,255,0.5)_1px,transparent_1px)] [background-size:24px_24px] opacity-[0.12] [mask-image:radial-gradient(ellipse_at_center,black_20%,transparent_75%)]"
                    aria-hidden="true"
                />
                <img
                    src="/image/mati-seal.png"
                    alt=""
                    aria-hidden="true"
                    className="absolute -bottom-[22%] -right-[22%] -z-10 w-[70%] opacity-[0.04] grayscale"
                />

                <p className="flex items-center gap-2.5 text-xs font-semibold uppercase tracking-[0.2em] text-blue-100/80">
                    <span className="h-1.5 w-1.5 rounded-full bg-amber-300" aria-hidden="true" />
                    Office of the Mayor &middot; City of Mati
                </p>

                <div className="flex flex-col items-center text-center">
                    <div className="relative grid place-items-center">
                        <span className="absolute aspect-square w-[150%] rounded-full border border-white/10" aria-hidden="true" />
                        <span className="absolute aspect-square w-[205%] rounded-full border border-white/[0.06]" aria-hidden="true" />
                        <span className="absolute aspect-square w-[115%] rounded-full bg-blue-300/15 blur-2xl" aria-hidden="true" />
                        <img
                            src="/image/mati-seal.png"
                            alt="Seal of the City of Mati"
                            className="relative w-[clamp(160px,15vw,232px)] drop-shadow-[0_20px_35px_rgba(0,0,0,0.45)]"
                        />
                    </div>
                    <h1 className="mt-14 text-[40px] font-bold leading-none tracking-tight xl:text-[44px]">TrackNGo</h1>
                    <span className="mt-4 h-[3px] w-10 rounded-full bg-amber-300" aria-hidden="true" />
                    <p className="mt-4 text-[17px] text-blue-100/85">Document Management System</p>
                </div>

                <p className="text-xs text-blue-200/60">&copy; {year} City Government of Mati. All rights reserved.</p>
            </aside>

            {/* Brand header (mobile / tablet) */}
            <header className="relative isolate overflow-hidden bg-[linear-gradient(155deg,#0a1a40_0%,#12317a_55%,#1e40af_100%)] px-5 py-5 text-white sm:px-8 lg:hidden">
                <div className="absolute -right-10 -top-16 -z-10 size-48 rounded-full bg-blue-400/25 blur-3xl" aria-hidden="true" />
                <div className="mx-auto flex max-w-[400px] items-center gap-3.5">
                    <img src="/image/mati-seal.png" alt="Seal of the City of Mati" className="h-12 w-auto drop-shadow-md" />
                    <div className="min-w-0">
                        <p className="text-lg font-bold leading-tight tracking-tight">TrackNGo</p>
                        <p className="truncate text-xs text-blue-100/80">Office of the Mayor &middot; City of Mati</p>
                    </div>
                </div>
            </header>

            <main className="flex flex-1 flex-col">
                <div className="flex flex-1 items-start justify-center px-5 py-10 sm:items-center sm:px-8 lg:px-12">
                    <div className="tng-fade-in w-full max-w-[400px]">{children}</div>
                </div>

                <p className="pb-6 text-center text-[12px] text-slate-400 lg:hidden">&copy; {year} City Government of Mati</p>
            </main>
        </div>
    );
}

export const authInputClass =
    'block h-11 w-full rounded-lg border border-slate-300 bg-white pl-10 text-[15px] text-slate-900 shadow-xs outline-none transition placeholder:text-slate-400 hover:border-slate-400 focus:border-[var(--tng-blue-600)] focus:ring-4 focus:ring-[var(--tng-blue-600)]/15 aria-[invalid=true]:border-red-500 aria-[invalid=true]:focus:ring-red-500/15';

export const authIconClass =
    'pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400 transition-colors group-focus-within:text-[var(--tng-blue-600)]';

export const authPrimaryButton =
    'group flex h-11 w-full cursor-pointer items-center justify-center gap-2 rounded-lg bg-[var(--tng-blue-800)] px-4 text-[15px] font-semibold text-white shadow-md shadow-blue-900/20 outline-none transition hover:bg-[#1e3a8a] focus-visible:ring-4 focus-visible:ring-[var(--tng-blue-600)]/30 active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-70';
