import { Head, useForm, usePage } from '@inertiajs/react';
import { User, Mail, Phone, Building, KeyRound, Save, CheckCircle2, History, X, ShieldCheck, AlertTriangle, Lock } from 'lucide-react';
import { useState } from 'react';
import { DocumentPinFields, PIN_RULES_HINT, PinInput } from '@/components/trackngo/DocumentPinFields';
import { ContactVerifier, VERIFY_FIRST, needsVerification } from '@/components/trackngo/ContactVerifier';
import type { VerifiedContacts, VerifyChannel } from '@/components/trackngo/ContactVerifier';
import TabNavigation from '@/components/trackngo/TabNavigation';
import TrackngoLayout from '@/layouts/trackngo/TrackngoLayout';
import { MOBILE_LENGTH, finishedName, mobileDigits, typedEmail, typedName } from '@/lib/form-rules';
import { cn } from '@/lib/utils';
import { ROLE_LABELS } from '@/types/trackngo';
import type { UserRole } from '@/types/trackngo';

const fieldClass = 'w-full rounded-lg border border-[var(--tng-slate-200)] bg-white px-3.5 py-2 text-sm text-[var(--tng-slate-900)] focus:border-[var(--tng-blue-500)] focus:outline-none focus:ring-2 focus:ring-[var(--tng-blue-500)]/20';
const labelClass = 'mb-1.5 block text-sm font-medium text-[var(--tng-slate-700)]';
const errorClass = 'mt-1 text-xs font-medium text-red-600';
const primaryButton = 'inline-flex items-center gap-2 rounded-lg bg-[var(--tng-blue-600)] px-4 py-2 text-sm font-medium text-white shadow-xs transition-colors hover:bg-[var(--tng-blue-700)] disabled:cursor-not-allowed disabled:opacity-60';
const secondaryButton = 'inline-flex items-center gap-2 rounded-lg border border-[var(--tng-slate-200)] bg-white px-4 py-2 text-sm font-medium text-[var(--tng-slate-700)] transition-colors hover:bg-[var(--tng-slate-50)] disabled:cursor-not-allowed disabled:opacity-50';

// ── Role avatar colors ──────────────────────────────────────────────
const ROLE_COLORS: Record<string, string> = {
    admin: 'bg-purple-600',
    receiving: 'bg-blue-600',
    department_head: 'bg-emerald-600',
    mayor: 'bg-amber-600',
    cart: 'bg-rose-600',
    hr: 'bg-teal-600',
};

type ProfileTab = 'info' | 'password' | 'pin' | 'activity';
const TABS: ProfileTab[] = ['info', 'password', 'pin', 'activity'];

/** "Saved." beside a form's button, shown for a moment after a successful save */
function Saved({ show, children }: { show: boolean; children: React.ReactNode }) {
    if (!show) {
        return null;
    }

    return (
        <p className="flex items-center gap-1.5 text-sm font-medium text-emerald-600 animate-in fade-in">
            <CheckCircle2 className="h-4 w-4" />
            {children}
        </p>
    );
}

/** A field HR or the Administrator assigns: shown, never edited here */
function LockedField({ label, value }: { label: string; value: string }) {
    return (
        <div>
            <span className={labelClass}>{label}</span>
            <p
                className="flex items-center justify-between gap-2 rounded-lg border border-[var(--tng-slate-200)] bg-[var(--tng-slate-50)] px-3.5 py-2 text-sm text-[var(--tng-slate-700)]"
                title="Assigned by HR or the Administrator"
            >
                <span className="truncate">{value}</span>
                <Lock className="h-3.5 w-3.5 shrink-0 text-[var(--tng-slate-400)]" aria-label="Assigned by HR or the Administrator" />
            </p>
        </div>
    );
}

export default function ProfileShow() {
    const { props } = usePage<any>();
    const user = props.user;
    const recentActivity = props.recentActivity || [];
    // false: a changed mobile number is saved without its SMS code (System Configuration switch off)
    const smsCodeRequired = props.newAccountSmsCode !== false;

    // The server's role key (admin, receiving, department_head, …)
    const userRole = (props.auth?.user?.role ?? 'receiving') as UserRole;

    // Ensure we handle case where user structure varies
    const firstName = user.first_name || user.name?.split(' ')[0] || '';
    const lastName = user.last_name || user.name?.split(' ').slice(1).join(' ') || '';
    const middleName = user.middle_name || '';
    const fullName = [firstName, middleName, lastName].filter(Boolean).join(' ') || user.name || '';

    const roleName = user.role_label ?? user.role?.role_name ?? ROLE_LABELS[userRole] ?? 'User';
    const deptName = user.department?.department_name ?? 'Not Assigned';

    // Document PIN asked before downloads / exports
    const documentPin = props.documentPin || { required: false, is_set: false, updated_at: null };
    const pinMissing = documentPin.required && !documentPin.is_set;

    // Opens on ?tab=… (or the old #document-pin link); a missing PIN opens its tab first
    const [tab, setTab] = useState<ProfileTab>(() => {
        if (typeof window !== 'undefined') {
            const requested = new URLSearchParams(window.location.search).get('tab') as ProfileTab | null;
            if (requested && TABS.includes(requested)) {
                return requested;
            }
            if (window.location.hash === '#document-pin') {
                return 'pin';
            }
        }

        return pinMissing ? 'pin' : 'info';
    });

    // Form for Profile Info (department and role are assigned by HR / the Administrator, not here)
    const profileForm = useForm({
        first_name: firstName,
        last_name: lastName,
        middle_name: middleName,
        email: user.email,
        mobile_number: user.mobile_number || '',
    });

    // A changed mobile number or email is confirmed with a code before it is saved
    const [verified, setVerified] = useState<VerifiedContacts>({ email: null, mobile: null });
    const markVerified = (channel: VerifyChannel, value: string) => {
        setVerified(current => ({ ...current, [channel]: value }));
        profileForm.clearErrors(channel === 'email' ? 'email' : 'mobile_number');
    };

    const updateProfile = (e: React.FormEvent) => {
        e.preventDefault();
        const unverified = {
            ...(needsVerification('email', profileForm.data.email ?? '', user.email, verified) ? { email: VERIFY_FIRST.email } : {}),
            ...(smsCodeRequired && needsVerification('mobile', profileForm.data.mobile_number, user.mobile_number, verified) ? { mobile_number: VERIFY_FIRST.mobile } : {}),
        };
        if (Object.keys(unverified).length > 0) {
            profileForm.setError(unverified);
            return;
        }
        profileForm.put('/profile', {
            preserveScroll: true,
        });
    };

    // Leaving a name box puts the name in proper case ("jUAN dela CRUZ" → "Juan Dela Cruz")
    const tidyName = (field: 'first_name' | 'middle_name' | 'last_name') => (e: React.FocusEvent<HTMLInputElement>) => {
        const name = finishedName(e.target);
        if (name !== profileForm.data[field]) profileForm.setData(field, name);
    };

    const cancelProfile = () => {
        profileForm.reset();
        profileForm.clearErrors();
    };

    // Form for Password Update
    const passwordForm = useForm({
        current_password: '',
        password: '',
        password_confirmation: '',
    });

    const updatePassword = (e: React.FormEvent) => {
        e.preventDefault();
        passwordForm.put('/profile/password', {
            preserveScroll: true,
            onSuccess: () => passwordForm.reset(),
        });
    };

    // Form for the document PIN: changing it needs the current PIN, the first one the login password
    const pinForm = useForm({
        current_pin: '',
        current_password: '',
        pin: '',
        pin_confirmation: '',
    });

    const updateDocumentPin = (e: React.FormEvent) => {
        e.preventDefault();
        pinForm.put('/profile/document-pin', {
            preserveScroll: true,
            onSuccess: () => pinForm.reset(),
        });
    };

    return (
        <TrackngoLayout
            breadcrumbs={[
                { title: 'Home', href: '#' },
                { title: 'My Profile', href: '/profile' },
            ]}
        >
            <Head title="My Profile — TrackNGo Mati" />

            <div className="mx-auto max-w-6xl space-y-5">
                <h1 className="text-[20px] font-bold text-[var(--tng-slate-900)]">My Profile</h1>

                {/* Who is signed in, in one row */}
                <section className="flex flex-col gap-4 rounded-xl border border-[var(--tng-slate-200)] bg-white p-5 shadow-xs sm:flex-row sm:items-center">
                    <div
                        className={cn(
                            'flex h-16 w-16 shrink-0 items-center justify-center rounded-full text-2xl font-bold text-white',
                            ROLE_COLORS[userRole] ?? 'bg-[var(--tng-blue-600)]',
                        )}
                        aria-hidden="true"
                    >
                        {(firstName.charAt(0) || user.name?.charAt(0) || 'U').toUpperCase()}
                    </div>

                    <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                            <h2 className="truncate text-lg font-semibold text-[var(--tng-slate-900)]">{fullName}</h2>
                            <span className="rounded-full bg-[var(--tng-blue-50)] px-2.5 py-0.5 text-xs font-semibold text-[var(--tng-blue-700)]">
                                {roleName}
                            </span>
                        </div>
                        <div className="mt-1.5 flex flex-wrap items-center gap-x-5 gap-y-1 text-sm text-[var(--tng-slate-600)]">
                            <span className="flex min-w-0 items-center gap-1.5">
                                <Building className="h-4 w-4 shrink-0 text-[var(--tng-slate-400)]" />
                                <span className="truncate">{deptName}</span>
                            </span>
                            <span className="flex min-w-0 items-center gap-1.5">
                                <Mail className="h-4 w-4 shrink-0 text-[var(--tng-slate-400)]" />
                                <span className="truncate">{user.email}</span>
                            </span>
                            {user.mobile_number && (
                                <span className="flex items-center gap-1.5">
                                    <Phone className="h-4 w-4 shrink-0 text-[var(--tng-slate-400)]" />
                                    {user.mobile_number}
                                </span>
                            )}
                        </div>
                    </div>

                    {(documentPin.required || documentPin.is_set) && (
                        <button
                            type="button"
                            onClick={() => setTab('pin')}
                            className={cn(
                                'inline-flex shrink-0 items-center gap-1.5 self-start rounded-full border px-3 py-1 text-xs font-semibold transition-colors sm:self-center',
                                documentPin.is_set
                                    ? 'border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100'
                                    : 'border-amber-200 bg-amber-50 text-amber-800 hover:bg-amber-100',
                            )}
                        >
                            {documentPin.is_set ? <ShieldCheck className="h-3.5 w-3.5" /> : <AlertTriangle className="h-3.5 w-3.5" />}
                            {documentPin.is_set ? 'Document PIN set' : 'Document PIN not set'}
                        </button>
                    )}
                </section>

                <TabNavigation<ProfileTab>
                    tabs={[
                        { id: 'info', label: 'Personal Information', icon: <User /> },
                        { id: 'password', label: 'Password', icon: <KeyRound /> },
                        { id: 'pin', label: 'Document PIN', icon: <ShieldCheck /> },
                        { id: 'activity', label: 'Recent Activity', icon: <History /> },
                    ]}
                    activeTab={tab}
                    onChange={setTab}
                    ariaLabel="Profile sections"
                />

                <div className={cn(
                    'tng-snap rounded-xl border border-[var(--tng-slate-200)] bg-white shadow-xs',
                    // The activity table runs edge to edge; the forms get padding
                    tab === 'activity' && recentActivity.length > 0 ? 'overflow-hidden' : 'p-5 sm:p-6',
                )}>
                    {/* Personal Information */}
                    {tab === 'info' && (
                        <form onSubmit={updateProfile} className="space-y-5">
                            <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                                <div>
                                    <label htmlFor="first_name" className={labelClass}>First Name</label>
                                    <input id="first_name" type="text" autoCapitalize="words" value={profileForm.data.first_name} onChange={(e) => profileForm.setData('first_name', typedName(e.target))} onBlur={tidyName('first_name')} className={fieldClass} />
                                    {profileForm.errors.first_name && <p className={errorClass}>{profileForm.errors.first_name}</p>}
                                </div>
                                <div>
                                    <label htmlFor="middle_name" className={labelClass}>Middle Name</label>
                                    <input id="middle_name" type="text" autoCapitalize="words" value={profileForm.data.middle_name} onChange={(e) => profileForm.setData('middle_name', typedName(e.target))} onBlur={tidyName('middle_name')} className={fieldClass} />
                                    {profileForm.errors.middle_name && <p className={errorClass}>{profileForm.errors.middle_name}</p>}
                                </div>
                                <div>
                                    <label htmlFor="last_name" className={labelClass}>Last Name</label>
                                    <input id="last_name" type="text" autoCapitalize="words" value={profileForm.data.last_name} onChange={(e) => profileForm.setData('last_name', typedName(e.target))} onBlur={tidyName('last_name')} className={fieldClass} />
                                    {profileForm.errors.last_name && <p className={errorClass}>{profileForm.errors.last_name}</p>}
                                </div>
                            </div>

                            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                                <div>
                                    <label htmlFor="email" className={labelClass}>Email Address</label>
                                    <div className="relative">
                                        <Mail className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--tng-slate-400)]" />
                                        <input id="email" type="email" autoCapitalize="none" spellCheck={false} value={profileForm.data.email} onChange={(e) => profileForm.setData('email', typedEmail(e.target))} className={cn(fieldClass, 'pl-9')} />
                                    </div>
                                    {profileForm.errors.email && <p className={errorClass}>{profileForm.errors.email}</p>}
                                    <ContactVerifier channel="email" value={profileForm.data.email ?? ''} savedValue={user.email} userId={user.id} verified={verified} onVerified={markVerified} />
                                </div>
                                <div>
                                    <label htmlFor="mobile_number" className={labelClass}>
                                        Contact Number <span className="text-red-500">*</span>
                                    </label>
                                    <div className="relative">
                                        <Phone className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--tng-slate-400)]" />
                                        <input
                                            id="mobile_number"
                                            type="text"
                                            inputMode="numeric"
                                            maxLength={MOBILE_LENGTH}
                                            value={profileForm.data.mobile_number}
                                            // Digits only, at most 11: 09XXXXXXXXX
                                            onChange={(e) => profileForm.setData('mobile_number', mobileDigits(e.target.value))}
                                            className={cn(fieldClass, 'pl-9')}
                                            placeholder="09171234567"
                                        />
                                    </div>
                                    {profileForm.errors.mobile_number && <p className={errorClass}>{profileForm.errors.mobile_number}</p>}
                                    {smsCodeRequired && (
                                        <ContactVerifier channel="mobile" value={profileForm.data.mobile_number} savedValue={user.mobile_number} userId={user.id} verified={verified} onVerified={markVerified} />
                                    )}
                                </div>
                            </div>

                            {/* Assigned by HR / the Administrator */}
                            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                                <LockedField label="Department" value={deptName} />
                                <LockedField label="Role" value={roleName} />
                            </div>

                            <div className="flex flex-wrap items-center justify-end gap-3 border-t border-[var(--tng-slate-100)] pt-5">
                                <div className="mr-auto">
                                    <Saved show={profileForm.recentlySuccessful}>Profile saved.</Saved>
                                </div>
                                <button type="button" onClick={cancelProfile} disabled={profileForm.processing || !profileForm.isDirty} className={secondaryButton}>
                                    <X className="h-4 w-4" />
                                    Cancel
                                </button>
                                <button type="submit" disabled={profileForm.processing || !profileForm.isDirty} className={primaryButton}>
                                    <Save className="h-4 w-4" />
                                    Save Changes
                                </button>
                            </div>
                        </form>
                    )}

                    {/* Change Password */}
                    {tab === 'password' && (
                        <form onSubmit={updatePassword} className="space-y-5">
                            <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
                                <div>
                                    <label htmlFor="current_password" className={labelClass}>Current Password</label>
                                    <input id="current_password" type="password" autoComplete="current-password" value={passwordForm.data.current_password} onChange={(e) => passwordForm.setData('current_password', e.target.value)} className={fieldClass} />
                                    {passwordForm.errors.current_password && <p className={errorClass}>{passwordForm.errors.current_password}</p>}
                                </div>
                                <div>
                                    <label htmlFor="password" className={labelClass}>New Password</label>
                                    <input id="password" type="password" autoComplete="new-password" value={passwordForm.data.password} onChange={(e) => passwordForm.setData('password', e.target.value)} className={fieldClass} />
                                    {passwordForm.errors.password && <p className={errorClass}>{passwordForm.errors.password}</p>}
                                </div>
                                <div>
                                    <label htmlFor="password_confirmation" className={labelClass}>Confirm New Password</label>
                                    <input id="password_confirmation" type="password" autoComplete="new-password" value={passwordForm.data.password_confirmation} onChange={(e) => passwordForm.setData('password_confirmation', e.target.value)} className={fieldClass} />
                                    {passwordForm.errors.password_confirmation && <p className={errorClass}>{passwordForm.errors.password_confirmation}</p>}
                                </div>
                            </div>

                            <div className="flex flex-wrap items-center justify-end gap-3 border-t border-[var(--tng-slate-100)] pt-5">
                                <div className="mr-auto">
                                    <Saved show={passwordForm.recentlySuccessful}>Password updated.</Saved>
                                </div>
                                <button type="submit" disabled={passwordForm.processing} className={primaryButton}>
                                    <Save className="h-4 w-4" />
                                    Update Password
                                </button>
                            </div>
                        </form>
                    )}

                    {/* Document PIN: asked before any document is downloaded or exported */}
                    {tab === 'pin' && (
                        <form onSubmit={updateDocumentPin} className="space-y-5">
                            <p className="text-sm text-[var(--tng-slate-600)]">
                                Asked every time you download or export a document.
                                {documentPin.updated_at && ` Last changed ${new Date(documentPin.updated_at).toLocaleString()}.`}
                            </p>

                            <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
                                {documentPin.is_set ? (
                                    <div>
                                        <label htmlFor="current_pin" className={labelClass}>Current Document PIN</label>
                                        <PinInput
                                            id="current_pin"
                                            value={pinForm.data.current_pin}
                                            onValueChange={(v) => pinForm.setData('current_pin', v)}
                                            autoComplete="off"
                                            aria-label="Current Document PIN"
                                            className={fieldClass}
                                        />
                                        {pinForm.errors.current_pin
                                            ? <p className={errorClass}>{pinForm.errors.current_pin}</p>
                                            : <p className="mt-1 text-[12px] text-[var(--tng-slate-500)]">Forgot it? Ask HR or the Administrator to reset it.</p>}
                                    </div>
                                ) : (
                                    <div>
                                        <label htmlFor="pin_login_password" className={labelClass}>Login Password</label>
                                        <input
                                            id="pin_login_password"
                                            type="password"
                                            autoComplete="current-password"
                                            value={pinForm.data.current_password}
                                            onChange={(e) => pinForm.setData('current_password', e.target.value)}
                                            className={fieldClass}
                                        />
                                        {pinForm.errors.current_password && <p className={errorClass}>{pinForm.errors.current_password}</p>}
                                    </div>
                                )}

                                <div className="md:col-span-2">
                                    <DocumentPinFields
                                        label={documentPin.is_set ? 'New Document PIN' : 'Document PIN'}
                                        pin={pinForm.data.pin}
                                        confirmation={pinForm.data.pin_confirmation}
                                        onPinChange={(v) => pinForm.setData('pin', v)}
                                        onConfirmationChange={(v) => pinForm.setData('pin_confirmation', v)}
                                        required
                                        hint={PIN_RULES_HINT}
                                        error={pinForm.errors.pin}
                                        inputClassName={fieldClass}
                                        labelClassName="block text-sm font-medium text-[var(--tng-slate-700)]"
                                    />
                                </div>
                            </div>

                            <div className="flex flex-wrap items-center justify-end gap-3 border-t border-[var(--tng-slate-100)] pt-5">
                                <div className="mr-auto">
                                    <Saved show={pinForm.recentlySuccessful}>Document PIN saved.</Saved>
                                </div>
                                <button type="submit" disabled={pinForm.processing} className={primaryButton}>
                                    <Save className="h-4 w-4" />
                                    {documentPin.is_set ? 'Change Document PIN' : 'Set Document PIN'}
                                </button>
                            </div>
                        </form>
                    )}

                    {/* Recent Activity: the last 10 things this account did */}
                    {tab === 'activity' && (
                        recentActivity.length > 0 ? (
                            <div className="overflow-x-auto">
                                <table className="w-full border-collapse text-left text-[13px] text-slate-700">
                                    <thead className="border-b border-[var(--tng-slate-200)] bg-[var(--tng-slate-50)]">
                                        <tr>
                                            <th className="px-4 py-3 text-[14px] font-normal text-slate-600 sm:pl-6">Date &amp; Time</th>
                                            <th className="px-4 py-3 text-[14px] font-normal text-slate-600">Action</th>
                                            <th className="px-4 py-3 text-[14px] font-normal text-slate-600">Document</th>
                                            <th className="px-4 py-3 text-[14px] font-normal text-slate-600 sm:pr-6">Details</th>
                                        </tr>
                                    </thead>
                                    <tbody className="divide-y divide-[var(--tng-slate-100)]">
                                        {recentActivity.map((log: any) => (
                                            <tr key={log.id} className="odd:bg-white even:bg-slate-50/75">
                                                <td className="whitespace-nowrap px-4 py-3 text-slate-500 sm:pl-6">{new Date(log.timestamp).toLocaleString()}</td>
                                                <td className="whitespace-nowrap px-4 py-3 font-medium text-slate-900">{log.action}</td>
                                                <td className="whitespace-nowrap px-4 py-3 font-mono text-[12px]">{log.document?.reference_number ?? '—'}</td>
                                                <td className="max-w-md truncate px-4 py-3 text-slate-500 sm:pr-6" title={log.description ?? undefined}>{log.description || "—"}</td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                        ) : (
                            <p className="py-6 text-center text-sm text-[var(--tng-slate-500)]">No recent activity.</p>
                        )
                    )}
                </div>
            </div>
        </TrackngoLayout>
    );
}
