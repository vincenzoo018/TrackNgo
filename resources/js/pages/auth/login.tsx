import { Head, useForm, Link } from '@inertiajs/react';
import { Mail, Lock, Eye, EyeOff, Loader2, ArrowRight, Search, AlertCircle, CheckCircle2 } from 'lucide-react';
import { useRef, useState } from 'react';
import type { FormEventHandler } from 'react';
import AuthShell, { authIconClass, authInputClass, authPrimaryButton } from '@/components/auth/AuthShell';
import TurnstileWidget from '@/components/turnstile-widget';
import type { TurnstileHandle } from '@/components/turnstile-widget';
import { Checkbox } from '@/components/ui/checkbox';
import { cn } from '@/lib/utils';

interface LoginProps {
    status?: string;
    canResetPassword?: boolean;
    /** Cloudflare Turnstile public key; null when the captcha is off */
    turnstileSiteKey?: string | null;
}

function FieldError({ id, message }: { id: string; message?: string }) {
    if (!message) return null;
    return (
        <p id={id} className="mt-1.5 flex items-center gap-1.5 text-[13px] font-medium text-red-600">
            <AlertCircle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            {message}
        </p>
    );
}

export default function Login({ status, canResetPassword = true, turnstileSiteKey = null }: LoginProps) {
    const [showPassword, setShowPassword] = useState(false);
    const captcha = useRef<TurnstileHandle>(null);

    const { data, setData, post, processing, errors, setError, clearErrors } = useForm({
        email: '',
        password: '',
        remember: false,
        turnstile_token: '',
    });

    const handleCaptchaToken = (token: string) => {
        setData('turnstile_token', token);

        if (token) {
            clearErrors('turnstile_token');
        }
    };

    const submit: FormEventHandler = (e) => {
        e.preventDefault();

        if (turnstileSiteKey && !data.turnstile_token) {
            setError('turnstile_token', 'Please complete the security check.');

            return;
        }

        try {
            sessionStorage.removeItem('tng_login_toasts_shown_for_session');
            sessionStorage.setItem('tng_just_logged_in', 'true');
        } catch (err) {}

        // A token passes only once: get a fresh one whenever the login does not go through
        post('/login', { onFinish: () => captcha.current?.reset() });
    };

    return (
        <AuthShell
            panel={{
                heading: 'Welcome Back!',
                text: 'Track, route and sign the documents of the City Government of Mati, all in one place.',
                action: { label: 'Track a document', href: '/track', icon: <Search className="h-4 w-4" aria-hidden="true" /> },
            }}
        >
            <Head title="Log in — TrackNGo Mati" />
            <div className="text-center">
                <h2 className="text-[32px] font-bold leading-tight tracking-tight text-[var(--tng-blue-800)]">Welcome</h2>
                <p className="mt-1.5 text-[15px] text-slate-500">Log in to your account to continue</p>
            </div>

            {status && (
                <div className="mt-6 flex items-start gap-2.5 rounded-2xl border border-green-200 bg-green-50 px-4 py-3 text-[14px] text-green-800">
                    <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-green-600" aria-hidden="true" />
                    <span>{status}</span>
                </div>
            )}

            <form onSubmit={submit} className="mt-8 space-y-4" aria-label="Login form">
                <div>
                    <label htmlFor="email" className="sr-only">
                        Email address
                    </label>
                    <div className="group relative">
                        <Mail className={authIconClass} aria-hidden="true" />
                        <input
                            id="email"
                            type="email"
                            name="email"
                            required
                            autoFocus
                            value={data.email}
                            onChange={(e) => setData('email', e.target.value)}
                            placeholder="Email address"
                            autoComplete="username"
                            aria-invalid={errors.email ? 'true' : 'false'}
                            aria-describedby={errors.email ? 'email-error' : undefined}
                            className={authInputClass}
                        />
                    </div>
                    <FieldError id="email-error" message={errors.email} />
                </div>

                <div>
                    <label htmlFor="password" className="sr-only">
                        Password
                    </label>
                    <div className="group relative">
                        <Lock className={authIconClass} aria-hidden="true" />
                        <input
                            id="password"
                            type={showPassword ? 'text' : 'password'}
                            name="password"
                            required
                            value={data.password}
                            onChange={(e) => setData('password', e.target.value)}
                            placeholder="Password"
                            autoComplete="current-password"
                            aria-invalid={errors.password ? 'true' : 'false'}
                            aria-describedby={errors.password ? 'password-error' : undefined}
                            className={cn(authInputClass, 'pr-12')}
                        />
                        <button
                            type="button"
                            onClick={() => setShowPassword(!showPassword)}
                            className="absolute right-2 top-1/2 grid h-8 w-8 -translate-y-1/2 cursor-pointer place-items-center rounded-full text-slate-400 transition-colors hover:bg-white hover:text-slate-600"
                            aria-label={showPassword ? 'Hide password' : 'Show password'}
                            tabIndex={-1}
                        >
                            {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                        </button>
                    </div>
                    <FieldError id="password-error" message={errors.password} />
                </div>

                <div className="flex items-center justify-between gap-3 px-1">
                    <div className="flex items-center gap-2">
                        <Checkbox
                            id="remember"
                            checked={data.remember}
                            onCheckedChange={(checked) => setData('remember', checked === true)}
                            className="border-slate-300"
                        />
                        <label htmlFor="remember" className="cursor-pointer select-none text-[13px] text-slate-600">
                            Remember me
                        </label>
                    </div>
                    {canResetPassword && (
                        <Link
                            href="/forgot-password"
                            className="rounded text-[13px] font-medium text-[var(--tng-blue-700)] hover:text-[var(--tng-blue-800)] hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--tng-blue-600)]"
                        >
                            Forgot your password?
                        </Link>
                    )}
                </div>

                {turnstileSiteKey && (
                    <div>
                        {/* Full width: the widget is "flexible" and fills its container */}
                        <TurnstileWidget
                            ref={captcha}
                            siteKey={turnstileSiteKey}
                            action="login"
                            theme="light"
                            onTokenChange={handleCaptchaToken}
                        />
                        <FieldError id="turnstile-error" message={errors.turnstile_token} />
                    </div>
                )}

                <div className="pt-2">
                    <button type="submit" disabled={processing} className={authPrimaryButton}>
                        {processing ? (
                            <>
                                <Loader2 className="h-4 w-4 animate-spin" />
                                <span>Logging in…</span>
                            </>
                        ) : (
                            <>
                                <span>Log in</span>
                                <ArrowRight className="h-4 w-4 transition-transform group-hover:translate-x-0.5" aria-hidden="true" />
                            </>
                        )}
                    </button>
                </div>
            </form>

            <p className="mt-8 text-center text-[13px] text-slate-500">
                Need an account? Contact the{' '}
                <span className="font-medium text-[var(--tng-blue-700)]">System Administrator</span>.
            </p>
        </AuthShell>
    );
}
