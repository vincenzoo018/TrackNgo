import { CheckCircle2, Loader2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { csrfHeaders } from '@/lib/csrf';
import { emailError, mobileNumberError } from '@/lib/form-rules';

/**
 * "Send code" / "Verify" under an account's mobile number or email (App\Services\User\ContactVerificationService):
 * a 6-digit code goes to the number or address, the person reads it out, and it is typed in here. The form can be
 * saved only once every new or changed contact is verified; the server checks it again.
 */
export type VerifyChannel = 'email' | 'mobile';

/** Verified contacts of one form: the value each was verified for (a changed value needs a new code) */
export type VerifiedContacts = { email: string | null; mobile: string | null };

const FIELD: Record<VerifyChannel, string> = { email: 'email', mobile: 'mobile_number' };

/** The form a contact is compared in, as the server stores it (emails lower-case, numbers as 09XXXXXXXXX) */
export function normalizeContact(channel: VerifyChannel, value: string | null | undefined): string {
    const text = (value ?? '').trim();

    if (channel === 'email') {
        return text.toLowerCase();
    }

    const digits = text.replace(/\D/g, '');

    if (digits.length === 12 && digits.startsWith('63')) {
        return `0${digits.slice(2)}`;
    }

    return digits.length === 10 && digits.startsWith('9') ? `0${digits}` : digits;
}

function formatProblem(channel: VerifyChannel, value: string): string | null {
    return channel === 'email' ? emailError(value) : mobileNumberError(value);
}

/** Whether saving needs a code for this contact: it is new or changed, well-formed, and not verified yet */
export function needsVerification(channel: VerifyChannel, value: string, savedValue: string | null | undefined, verified: VerifiedContacts): boolean {
    const current = normalizeContact(channel, value);

    if (!current || formatProblem(channel, value)) {
        return false;
    }

    if (savedValue && normalizeContact(channel, savedValue) === current) {
        return false;
    }

    return verified[channel] !== current;
}

export const VERIFY_FIRST: Record<VerifyChannel, string> = {
    email: 'Send a code to this email address and enter it to verify.',
    mobile: 'Send a code to this mobile number and enter it to verify.',
};

type Props = {
    channel: VerifyChannel;
    value: string;
    /** The account's current value (edits): unchanged contacts need no code */
    savedValue?: string | null;
    /** The account being edited, whose own number / address does not count as "already used" */
    userId?: number | string | null;
    verified: VerifiedContacts;
    onVerified: (channel: VerifyChannel, value: string) => void;
};

async function post(url: string, body: Record<string, unknown>): Promise<{ ok: boolean; data: any; error: string | null }> {
    try {
        const response = await fetch(url, {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'X-Requested-With': 'XMLHttpRequest', ...csrfHeaders() },
            body: JSON.stringify(body),
        });
        const data = await response.json().catch(() => ({}));

        if (response.ok) {
            return { ok: true, data, error: null };
        }

        if (response.status === 429) {
            return { ok: false, data, error: 'Too many tries. Wait a minute and try again.' };
        }

        const fieldErrors = data?.errors ? (Object.values(data.errors)[0] as string[] | undefined) : undefined;

        return { ok: false, data, error: fieldErrors?.[0] ?? data?.message ?? 'Something went wrong. Try again.' };
    } catch {
        return { ok: false, data: null, error: 'Could not reach TrackNGo. Check the connection and try again.' };
    }
}

export function ContactVerifier({ channel, value, savedValue, userId, verified, onVerified }: Props) {
    const current = normalizeContact(channel, value);
    const [sentTo, setSentTo] = useState<string | null>(null);
    const [code, setCode] = useState('');
    const [busy, setBusy] = useState<'send' | 'check' | null>(null);
    // A message belongs to the number / address it was about: typing another one hides it
    const [problem, setProblem] = useState<{ about: string; text: string } | null>(null);
    const setError = (text: string | null) => setProblem(text ? { about: current, text } : null);
    const error = problem?.about === current ? problem.text : null;
    const [wait, setWait] = useState(0);
    const [simulated, setSimulated] = useState(false);

    useEffect(() => {
        if (wait <= 0) {
            return;
        }

        const timer = window.setTimeout(() => setWait(w => w - 1), 1000);

        return () => window.clearTimeout(timer);
    }, [wait]);

    if (!current || formatProblem(channel, value) || (savedValue && normalizeContact(channel, savedValue) === current)) {
        return null;
    }

    if (verified[channel] === current) {
        return (
            <p className="mt-1 inline-flex items-center gap-1 text-xs font-medium text-emerald-700">
                <CheckCircle2 className="h-3.5 w-3.5" /> Verified
            </p>
        );
    }

    const send = async () => {
        setBusy('send');
        setError(null);
        const result = await post('/contact-verification/send', { channel, value, user_id: userId ?? null });
        setBusy(null);

        if (!result.ok) {
            setError(result.error);

            return;
        }

        setSentTo(current);
        setCode('');
        setSimulated(Boolean(result.data?.simulated));
        setWait(Number(result.data?.resend_in) || 60);
    };

    const check = async () => {
        if (code.length !== 6) {
            setError('Enter the 6-digit code.');

            return;
        }

        setBusy('check');
        setError(null);
        const result = await post('/contact-verification/check', { channel, value, code });
        setBusy(null);

        if (!result.ok) {
            setError(result.error);

            return;
        }

        onVerified(channel, current);
    };

    const linkButton = 'text-xs font-semibold text-[var(--tng-blue-600)] hover:text-[var(--tng-blue-800)] disabled:cursor-not-allowed disabled:text-slate-400';

    return (
        <div className="mt-1.5 space-y-1" data-verify={FIELD[channel]}>
            {sentTo !== current ? (
                <button type="button" onClick={send} disabled={busy !== null} className={`inline-flex items-center gap-1.5 ${linkButton}`}>
                    {busy === 'send' && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                    Send code
                </button>
            ) : (
                <div className="flex flex-wrap items-center gap-2">
                    <input
                        type="text"
                        inputMode="numeric"
                        autoComplete="one-time-code"
                        maxLength={6}
                        value={code}
                        onChange={e => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                        onKeyDown={e => {
                            if (e.key === 'Enter') {
                                e.preventDefault();
                                check();
                            }
                        }}
                        placeholder="6-digit code"
                        aria-label={channel === 'email' ? 'Email verification code' : 'Mobile verification code'}
                        className="w-32 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-sm tracking-[0.3em] outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-500/15"
                    />
                    <button
                        type="button"
                        onClick={check}
                        disabled={busy !== null}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--tng-blue-600)] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[var(--tng-blue-700)] disabled:opacity-60"
                    >
                        {busy === 'check' && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                        Verify
                    </button>
                    <button type="button" onClick={send} disabled={busy !== null || wait > 0} className={linkButton}>
                        {wait > 0 ? `Resend in ${wait}s` : 'Resend'}
                    </button>
                </div>
            )}
            {simulated && sentTo === current && <p className="text-xs text-amber-700">Simulation: the code is in storage/logs/laravel.log</p>}
            {error && <p className="text-xs text-red-500">{error}</p>}
        </div>
    );
}
