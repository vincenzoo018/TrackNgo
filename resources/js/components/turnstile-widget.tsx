import { Loader2 } from 'lucide-react';
import {
    useCallback,
    useEffect,
    useImperativeHandle,
    useRef,
    useState,
} from 'react';
import type { Ref } from 'react';

/** Form field the token is posted in (App\Services\Security\Turnstile::FIELD) */
export const TURNSTILE_FIELD = 'turnstile_token';

/** Must be loaded from this exact address: a proxied or cached copy breaks when Cloudflare updates it */
const SCRIPT_URL =
    'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';

type TurnstileTheme = 'light' | 'dark' | 'auto';

type TurnstileApi = {
    render: (
        container: HTMLElement,
        options: {
            sitekey: string;
            action: string;
            theme: TurnstileTheme;
            size: 'flexible';
            execution: 'execute';
            appearance: 'execute';
            'refresh-expired': 'manual';
            'response-field-name': string;
            callback: (token: string) => void;
            'expired-callback': () => void;
            'timeout-callback': () => void;
            'error-callback': () => void;
        },
    ) => string | null | undefined;
    execute: (container: HTMLElement) => void;
    reset: (widgetId: string) => void;
    remove: (widgetId: string) => void;
};

declare global {
    interface Window {
        turnstile?: TurnstileApi;
    }
}

let scriptLoading: Promise<TurnstileApi> | null = null;

/** Adds Cloudflare's script once; every widget on later pages reuses it */
function loadTurnstile(): Promise<TurnstileApi> {
    if (window.turnstile) {
        return Promise.resolve(window.turnstile);
    }

    scriptLoading ??= new Promise<TurnstileApi>((resolve, reject) => {
        const script = document.createElement('script');
        script.src = SCRIPT_URL;
        script.async = true;
        script.onload = () =>
            window.turnstile
                ? resolve(window.turnstile)
                : reject(new Error('Turnstile did not start'));
        script.onerror = () => {
            // Let the next page try again, e.g. once the connection is back
            script.remove();
            scriptLoading = null;
            reject(new Error('Turnstile could not be loaded'));
        };
        document.head.appendChild(script);
    });

    return scriptLoading;
}

export type TurnstileHandle = {
    /** Clears the tick: each token passes only once, so call it after every submit */
    reset: () => void;
};

type TurnstileWidgetProps = {
    siteKey: string;
    /** The form, checked by the server: 'login' or 'password_reset' */
    action: string;
    /** The current token, or '' while there is none (not ticked yet, expired or failed) */
    onTokenChange?: (token: string) => void;
    theme?: TurnstileTheme;
    className?: string;
    ref?: Ref<TurnstileHandle>;
};

/** What counts as the person starting to use the page (focus is left out: the first field focuses itself) */
const INTERACTION_EVENTS = ['pointerdown', 'pointermove', 'keydown', 'touchstart', 'wheel'] as const;

/**
 * Cloudflare Turnstile captcha with an "I'm not a robot" box: the person must tick it, then Cloudflare's own widget
 * takes its place (Success!, or Verifying… / its checkbox for a suspicious visitor). Cloudflare's check already runs,
 * hidden under the box, once its widget is ready, so the tick is usually instant; the token reaches the form only on
 * the tick, and the server verifies it the same way.
 * Inside a form it also adds a hidden `turnstile_token` input, so a plain <Form> posts the token by itself; with
 * useForm, keep it in the form data through onTokenChange.
 *
 * Cloudflare's script (about 250 KB with its challenge) is loaded only once the person starts using the page
 * (moves the mouse, taps, types) or ticks the box, not while the page first loads: the sign-in pages open faster.
 * The server still refuses every sign-in without a valid token, so nothing about the protection changes.
 */
export default function TurnstileWidget({
    siteKey,
    action,
    onTokenChange,
    theme = 'auto',
    className,
    ref,
}: TurnstileWidgetProps) {
    const containerRef = useRef<HTMLDivElement>(null);
    const widgetIdRef = useRef<string | null>(null);
    const onTokenChangeRef = useRef(onTokenChange);
    /** Ticked before Cloudflare's widget was ready: run the check as soon as it is */
    const tickWhenReadyRef = useRef(false);
    /** The box is ticked (callbacks read it; they were created with the widget) */
    const tickedRef = useRef(false);
    /** Cloudflare's check is running (started early, under the box, or by the tick) */
    const checkingRef = useRef(false);
    /** A token from the early check, handed to the form only when the box is ticked */
    const earlyTokenRef = useRef('');
    // Cloudflare's script is fetched only after the first interaction (or a tick)
    const [armed, setArmed] = useState(() => Boolean(typeof window !== 'undefined' && window.turnstile));
    const [ready, setReady] = useState(false);
    const [ticked, setTicked] = useState(false);
    const [loadFailed, setLoadFailed] = useState(false);

    useEffect(() => {
        if (armed) {
            return;
        }

        const arm = () => setArmed(true);
        INTERACTION_EVENTS.forEach((name) => window.addEventListener(name, arm, { once: true, passive: true }));

        return () => INTERACTION_EVENTS.forEach((name) => window.removeEventListener(name, arm));
    }, [armed]);

    useEffect(() => {
        onTokenChangeRef.current = onTokenChange;
    }, [onTokenChange]);

    /**
     * Cloudflare's check starts as soon as its widget is ready, hidden under the box, so ticking it is usually
     * instant. The token still reaches the form only when the box is ticked, and the server checks it as before.
     */
    const checkEarly = useCallback(() => {
        if (!widgetIdRef.current || !containerRef.current || !window.turnstile || tickedRef.current || checkingRef.current) {
            return;
        }

        checkingRef.current = true;
        window.turnstile.execute(containerRef.current);
    }, []);

    /** Back to the unticked box, with Cloudflare's widget waiting for the next tick */
    const untick = useCallback(() => {
        onTokenChangeRef.current?.('');
        tickedRef.current = false;
        checkingRef.current = false;
        earlyTokenRef.current = '';
        setTicked(false);

        if (widgetIdRef.current && window.turnstile) {
            window.turnstile.reset(widgetIdRef.current);
        }
    }, []);

    // After a submit (each token passes once) the next check starts at once, ready for the next tick
    useImperativeHandle(ref, () => ({
        reset: () => {
            untick();
            checkEarly();
        },
    }), [untick, checkEarly]);

    useEffect(() => {
        if (!armed) {
            return;
        }

        let cancelled = false;
        let widgetId: string | null = null;
        const emit = (token: string) => onTokenChangeRef.current?.(token);
        // An early check that ran out (token expired after 5 minutes, unsolved challenge): the next tick checks again
        const dropEarlyCheck = () => {
            checkingRef.current = false;
            earlyTokenRef.current = '';

            if (widgetId && window.turnstile) {
                window.turnstile.reset(widgetId);
            }
        };

        loadTurnstile()
            .then((turnstile) => {
                if (cancelled || !containerRef.current) {
                    return;
                }

                widgetId =
                    turnstile.render(containerRef.current, {
                        sitekey: siteKey,
                        action,
                        theme,
                        size: 'flexible',
                        // Nothing runs, and Cloudflare's widget stays hidden, until the box is ticked
                        execution: 'execute',
                        appearance: 'execute',
                        'refresh-expired': 'manual',
                        'response-field-name': TURNSTILE_FIELD,
                        // Passed: straight to the form once ticked; from the early check, kept until the tick
                        callback: (token: string) => {
                            checkingRef.current = false;

                            if (tickedRef.current) {
                                emit(token);
                            } else {
                                earlyTokenRef.current = token;
                            }
                        },
                        // An expired token (5 minutes) or an unsolved challenge needs a fresh tick
                        'expired-callback': () => (tickedRef.current ? untick() : dropEarlyCheck()),
                        'timeout-callback': () => (tickedRef.current ? untick() : dropEarlyCheck()),
                        // Cloudflare's widget shows the error itself and retries on its own
                        'error-callback': () => {
                            earlyTokenRef.current = '';
                            emit('');
                        },
                    }) ?? null;
                widgetIdRef.current = widgetId;
                setReady(widgetId !== null);

                // The box was ticked while Cloudflare was still loading: start its check now
                if (widgetId !== null && tickWhenReadyRef.current) {
                    tickWhenReadyRef.current = false;
                    tickedRef.current = true;
                    checkingRef.current = true;
                    setTicked(true);
                    turnstile.execute(containerRef.current);
                } else {
                    tickedRef.current = false;
                    setTicked(false);
                    checkEarly();
                }
            })
            .catch(() => {
                if (!cancelled) {
                    setLoadFailed(true);
                }
            });

        return () => {
            cancelled = true;

            if (widgetId && window.turnstile) {
                window.turnstile.remove(widgetId);
            }

            widgetIdRef.current = null;
            checkingRef.current = false;
            earlyTokenRef.current = '';
        };
    }, [armed, siteKey, action, theme, untick, checkEarly]);

    const tick = () => {
        if (
            !widgetIdRef.current ||
            !containerRef.current ||
            !window.turnstile
        ) {
            // Not loaded yet (e.g. the box was the first thing touched): load it and tick once it is ready
            tickWhenReadyRef.current = true;
            setArmed(true);

            return;
        }

        tickedRef.current = true;
        setTicked(true);

        // The early check already passed: the tick is instant
        if (earlyTokenRef.current) {
            const token = earlyTokenRef.current;
            earlyTokenRef.current = '';
            onTokenChangeRef.current?.(token);

            return;
        }

        // Still running (or showing a challenge to solve): its result reaches the form when it finishes
        if (checkingRef.current) {
            return;
        }

        checkingRef.current = true;
        window.turnstile.execute(containerRef.current);
    };

    const dark = theme === 'dark';

    return (
        <div className={className}>
            <div className={loadFailed ? undefined : 'relative min-h-[65px]'}>
                <div ref={containerRef} />
                {!ticked && !loadFailed && (
                    <button
                        type="button"
                        role="checkbox"
                        aria-checked="false"
                        aria-label="I'm not a robot"
                        aria-busy={armed && !ready}
                        onClick={tick}
                        className={`group absolute inset-0 flex w-full items-center justify-between gap-3 rounded-[4px] border px-3.5 text-left outline-none focus-visible:ring-4 focus-visible:ring-[var(--tng-blue-600)]/20 ${armed && !ready ? 'cursor-wait' : 'cursor-pointer'} ${dark ? 'border-[#3b3b3b] bg-[#232323] text-[#f2f2f2]' : 'border-[#e0e0e0] bg-[#fafafa] text-[#232323]'}`}
                    >
                        <span className="flex items-center gap-3">
                            {ready || !armed ? (
                                <span
                                    aria-hidden="true"
                                    className={`h-[26px] w-[26px] shrink-0 rounded-[3px] border-2 transition-colors ${dark ? 'border-[#8a8a8a] bg-[#2c2c2c] group-hover:border-[#c2c2c2]' : 'border-[#8a8a8a] bg-white group-hover:border-[#4a4a4a]'}`}
                                />
                            ) : (
                                <Loader2
                                    aria-hidden="true"
                                    className="h-[26px] w-[26px] shrink-0 animate-spin text-[#8a8a8a]"
                                />
                            )}
                            <span className="text-[14px]">I'm not a robot</span>
                        </span>
                        <span
                            className={`shrink-0 text-right text-[10px] leading-tight ${dark ? 'text-[#b5b5b5]' : 'text-[#6b6b6b]'}`}
                        >
                            Protected by
                            <br />
                            <span className="font-semibold tracking-wide">
                                Cloudflare
                            </span>
                        </span>
                    </button>
                )}
            </div>
            {loadFailed && (
                <p
                    role="alert"
                    className="mt-1.5 text-[13px] font-medium text-red-600"
                >
                    The security check couldn't load. Check your internet
                    connection, then refresh the page.
                </p>
            )}
        </div>
    );
}
