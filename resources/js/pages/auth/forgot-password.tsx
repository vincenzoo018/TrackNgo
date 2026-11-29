import { Head, router, useForm } from '@inertiajs/react';
import { REGEXP_ONLY_DIGITS } from 'input-otp';
import { AlertCircle, ArrowLeft, ArrowRight, AtSign, CheckCircle2, Eye, EyeOff, KeyRound, Loader2, Lock, Mail, Smartphone } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { FormEventHandler } from 'react';
import AuthShell, { authIconClass, authInputClass, authPrimaryButton } from '@/components/auth/AuthShell';
import TurnstileWidget from '@/components/turnstile-widget';
import type { TurnstileHandle } from '@/components/turnstile-widget';
import { InputOTP, InputOTPGroup, InputOTPSlot } from '@/components/ui/input-otp';
import { cn } from '@/lib/utils';

/**
 * Forgot password (App\Http\Controllers\Auth\ForgotPasswordController): email address or mobile number → the 6-digit
 * code sent there → a new password. The server keeps the step, so a reload continues where the user was.
 */
type Step = 'identify' | 'code' | 'password';

type Props = {
    step: Step;
    channel: 'email' | 'mobile' | null;
    /** The email / number the code went to, partly hidden */
    display: string | null;
    /** Seconds until another code may be requested */
    resendIn: number;
    status?: string | null;
    passwordHint: string;
    /** Cloudflare Turnstile public key; null when the captcha is off */
    turnstileSiteKey?: string | null;
};

const STEPS: { id: Step; label: string }[] = [
    { id: 'identify', label: 'Account' },
    { id: 'code', label: 'Code' },
    { id: 'password', label: 'New password' },
];

function FieldError({ id, message }: { id: string; message?: string }) {
    if (!message) {
        return null;
    }

    return (
        <p id={id} className="mt-1.5 flex items-center gap-1.5 text-[13px] font-medium text-red-600">
            <AlertCircle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            {message}
        </p>
    );
}

function StepIndicator({ step }: { step: Step }) {
    const current = STEPS.findIndex((s) => s.id === step);

    return (
        <ol className="mb-8 flex items-center gap-2" aria-label="Progress">
            {STEPS.map((s, i) => (
                <li key={s.id} className="flex flex-1 flex-col gap-1.5" aria-current={i === current ? 'step' : undefined}>
                    <span className={`h-1 rounded-full transition-colors ${i <= current ? 'bg-[var(--tng-blue-700)]' : 'bg-slate-200'}`} />
                    <span className={`text-[12px] font-medium ${i === current ? 'text-[var(--tng-blue-800)]' : i < current ? 'text-slate-500' : 'text-slate-400'}`}>
                        {s.label}
                    </span>
                </li>
            ))}
        </ol>
    );
}

function IdentifyStep({ turnstileSiteKey }: { turnstileSiteKey?: string | null }) {
    const captcha = useRef<TurnstileHandle>(null);
    const { data, setData, post, processing, errors, setError, clearErrors } = useForm({ identifier: '', turnstile_token: '' });
    const looksLikeEmail = data.identifier.includes('@');
    const looksLikeNumber = /^[+\d\s-]{3,}$/.test(data.identifier.trim());
    const Icon = looksLikeEmail ? Mail : looksLikeNumber ? Smartphone : AtSign;

    const submit: FormEventHandler = (e) => {
        e.preventDefault();

        if (!data.identifier.trim()) {
            setError('identifier', 'Enter your email address or mobile number.');

            return;
        }

        if (turnstileSiteKey && !data.turnstile_token) {
            setError('turnstile_token', 'Please complete the security check.');

            return;
        }

        // A token passes only once: get a fresh one whenever the request does not go through
        post('/forgot-password', { onFinish: () => captcha.current?.reset() });
    };

    return (
        <>
            <h2 className="text-center text-[28px] font-bold leading-tight tracking-tight text-[var(--tng-blue-800)]">Reset your password</h2>
            <p className="mt-2 text-center text-[15px] text-slate-500">Enter the email address or mobile number on your account and we&rsquo;ll send you a 6-digit code.</p>

            <form onSubmit={submit} className="mt-8 space-y-5" noValidate>
                <div>
                    <label htmlFor="identifier" className="mb-1.5 block text-[14px] font-medium text-slate-700">
                        Email or mobile number
                    </label>
                    <div className="group relative">
                        <Icon className={authIconClass} aria-hidden="true" />
                        <input
                            id="identifier"
                            type="text"
                            autoFocus
                            autoComplete="username"
                            inputMode={looksLikeNumber ? 'tel' : 'email'}
                            value={data.identifier}
                            onChange={(e) => {
                                setData('identifier', e.target.value);
                                clearErrors('identifier');
                            }}
                            placeholder="name@mati.gov.ph or 09XXXXXXXXX"
                            aria-invalid={errors.identifier ? 'true' : 'false'}
                            aria-describedby={errors.identifier ? 'identifier-error' : undefined}
                            className={authInputClass}
                        />
                    </div>
                    <FieldError id="identifier-error" message={errors.identifier} />
                </div>

                {turnstileSiteKey && (
                    <div>
                        <TurnstileWidget
                            ref={captcha}
                            siteKey={turnstileSiteKey}
                            action="password_reset"
                            theme="light"
                            onTokenChange={(token) => {
                                setData('turnstile_token', token);

                                if (token) {
                                    clearErrors('turnstile_token');
                                }
                            }}
                        />
                        <FieldError id="turnstile-error" message={errors.turnstile_token} />
                    </div>
                )}

                <button type="submit" disabled={processing} className={authPrimaryButton}>
                    {processing ? (
                        <>
                            <Loader2 className="h-4 w-4 animate-spin" />
                            <span>Sending code…</span>
                        </>
                    ) : (
                        <>
                            <span>Send code</span>
                            <ArrowRight className="h-4 w-4 transition-transform group-hover:translate-x-0.5" aria-hidden="true" />
                        </>
                    )}
                </button>
            </form>
        </>
    );
}

function CodeStep({ channel, display, resendIn, status }: Pick<Props, 'channel' | 'display' | 'resendIn' | 'status'>) {
    const { data, setData, post, processing, errors, clearErrors } = useForm({ code: '' });
    const [wait, setWait] = useState(resendIn);
    const [resending, setResending] = useState(false);
    const [resendError, setResendError] = useState<string | null>(null);

    useEffect(() => {
        if (wait <= 0) {
            return;
        }

        const timer = window.setTimeout(() => setWait((w) => w - 1), 1000);

        return () => window.clearTimeout(timer);
    }, [wait]);

    const submit: FormEventHandler = (e) => {
        e.preventDefault();
        post('/forgot-password/verify', { preserveScroll: true, onError: () => setData('code', '') });
    };

    const resend = () => {
        router.post('/forgot-password/resend', {}, {
            preserveScroll: true,
            onStart: () => {
                setResending(true);
                setResendError(null);
                clearErrors('code');
            },
            onSuccess: () => setWait(60),
            onError: (errs) => setResendError(errs.code ?? 'The code could not be resent.'),
            onFinish: () => setResending(false),
        });
    };

    return (
        <>
            <div className="mx-auto mb-5 grid h-14 w-14 place-items-center rounded-full bg-[var(--tng-blue-50)] text-[var(--tng-blue-700)]">
                {channel === 'mobile' ? <Smartphone className="h-5 w-5" aria-hidden="true" /> : <Mail className="h-5 w-5" aria-hidden="true" />}
            </div>
            <h2 className="text-center text-[28px] font-bold leading-tight tracking-tight text-[var(--tng-blue-800)]">Check your {channel === 'mobile' ? 'phone' : 'email'}</h2>
            <p className="mt-2 text-center text-[15px] text-slate-500">
                If an account uses <span className="font-medium text-slate-700">{display}</span>, we sent a 6-digit code to it. It is valid for 10 minutes.
            </p>

            {status && !errors.code && (
                <div className="mt-6 flex items-start gap-2.5 rounded-lg border border-green-200 bg-green-50 px-3.5 py-3 text-[14px] text-green-800">
                    <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-green-600" aria-hidden="true" />
                    <span>{status}</span>
                </div>
            )}

            <form onSubmit={submit} className="mt-8 space-y-5">
                <div>
                    <label className="mb-2 block text-[14px] font-medium text-slate-700">Verification code</label>
                    <InputOTP
                        maxLength={6}
                        value={data.code}
                        onChange={(value) => {
                            setData('code', value);
                            clearErrors('code');
                        }}
                        pattern={REGEXP_ONLY_DIGITS}
                        autoFocus
                        disabled={processing}
                        containerClassName="justify-between"
                        aria-invalid={errors.code ? 'true' : 'false'}
                    >
                        <InputOTPGroup className="w-full justify-between gap-2">
                            {Array.from({ length: 6 }, (_, index) => (
                                <InputOTPSlot
                                    key={index}
                                    index={index}
                                    className={`h-12 w-12 rounded-2xl border bg-[#eef3fb] text-lg font-semibold text-slate-900 first:rounded-2xl first:border-l last:rounded-2xl ${errors.code ? 'border-red-400 bg-white' : 'border-transparent'}`}
                                />
                            ))}
                        </InputOTPGroup>
                    </InputOTP>
                    <FieldError id="code-error" message={errors.code ?? resendError ?? undefined} />
                </div>

                <button type="submit" disabled={processing || data.code.length !== 6} className={authPrimaryButton}>
                    {processing ? (
                        <>
                            <Loader2 className="h-4 w-4 animate-spin" />
                            <span>Checking…</span>
                        </>
                    ) : (
                        <>
                            <span>Verify code</span>
                            <ArrowRight className="h-4 w-4 transition-transform group-hover:translate-x-0.5" aria-hidden="true" />
                        </>
                    )}
                </button>
            </form>

            <div className="mt-6 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 text-[13px]">
                <span className="text-slate-500">
                    Didn&rsquo;t get it?{' '}
                    <button
                        type="button"
                        onClick={resend}
                        disabled={wait > 0 || resending}
                        className="font-medium text-[var(--tng-blue-700)] hover:underline disabled:cursor-not-allowed disabled:text-slate-400 disabled:no-underline"
                    >
                        {resending ? 'Sending…' : wait > 0 ? `Resend in ${wait}s` : 'Resend code'}
                    </button>
                </span>
                <button
                    type="button"
                    onClick={() => router.post('/forgot-password/restart')}
                    className="font-medium text-[var(--tng-blue-700)] hover:underline"
                >
                    Use a different email or number
                </button>
            </div>
        </>
    );
}

function PasswordStep({ passwordHint }: Pick<Props, 'passwordHint'>) {
    const { data, setData, post, processing, errors, setError, clearErrors } = useForm({ password: '', password_confirmation: '' });
    const [show, setShow] = useState(false);

    const submit: FormEventHandler = (e) => {
        e.preventDefault();

        if (data.password && data.password !== data.password_confirmation) {
            setError('password', 'The two passwords do not match.');

            return;
        }

        post('/forgot-password/reset', { preserveScroll: true });
    };

    const field = (name: 'password' | 'password_confirmation', label: string, placeholder: string) => (
        <div>
            <label htmlFor={name} className="mb-1.5 block text-[14px] font-medium text-slate-700">
                {label}
            </label>
            <div className="group relative">
                <Lock className={authIconClass} aria-hidden="true" />
                <input
                    id={name}
                    type={show ? 'text' : 'password'}
                    autoComplete="new-password"
                    autoFocus={name === 'password'}
                    value={data[name]}
                    onChange={(e) => {
                        setData(name, e.target.value);
                        clearErrors('password');
                    }}
                    placeholder={placeholder}
                    aria-invalid={name === 'password' && errors.password ? 'true' : 'false'}
                    className={cn(authInputClass, 'pr-12')}
                />
                {name === 'password' && (
                    <button
                        type="button"
                        onClick={() => setShow(!show)}
                        className="absolute right-2 top-1/2 grid h-8 w-8 -translate-y-1/2 cursor-pointer place-items-center rounded-full text-slate-400 transition-colors hover:bg-white hover:text-slate-600"
                        aria-label={show ? 'Hide passwords' : 'Show passwords'}
                        tabIndex={-1}
                    >
                        {show ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                    </button>
                )}
            </div>
        </div>
    );

    return (
        <>
            <div className="mx-auto mb-5 grid h-14 w-14 place-items-center rounded-full bg-emerald-50 text-emerald-600">
                <KeyRound className="h-5 w-5" aria-hidden="true" />
            </div>
            <h2 className="text-center text-[28px] font-bold leading-tight tracking-tight text-[var(--tng-blue-800)]">Set a new password</h2>
            <p className="mt-2 text-center text-[15px] text-slate-500">Code confirmed. Choose a new password for your account.</p>

            <form onSubmit={submit} className="mt-8 space-y-5" noValidate>
                {field('password', 'New password', 'Enter a new password')}
                {field('password_confirmation', 'Confirm new password', 'Type it again')}
                {errors.password ? <FieldError id="password-error" message={errors.password} /> : <p className="-mt-2 text-[12px] text-slate-500">{passwordHint}</p>}

                <button type="submit" disabled={processing || !data.password || !data.password_confirmation} className={authPrimaryButton}>
                    {processing ? (
                        <>
                            <Loader2 className="h-4 w-4 animate-spin" />
                            <span>Saving…</span>
                        </>
                    ) : (
                        <span>Save new password</span>
                    )}
                </button>
            </form>
        </>
    );
}

export default function ForgotPassword({ step, channel, display, resendIn, status = null, passwordHint, turnstileSiteKey = null }: Props) {
    return (
        <AuthShell
            panel={{
                heading: 'Forgot your password?',
                text: 'We will send a 6-digit code to the email address or mobile number on your account.',
                action: { label: 'Back to log in', href: '/login', icon: <ArrowLeft className="h-4 w-4" aria-hidden="true" /> },
            }}
        >
            <Head title="Forgot password — TrackNGo Mati" />

            <StepIndicator step={step} />

            <div key={step} className="tng-fade-in">
                {step === 'identify' && <IdentifyStep turnstileSiteKey={turnstileSiteKey} />}
                {step === 'code' && <CodeStep channel={channel} display={display} resendIn={resendIn} status={status} />}
                {step === 'password' && <PasswordStep passwordHint={passwordHint} />}
            </div>
        </AuthShell>
    );
}
