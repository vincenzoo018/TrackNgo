import { Head, Link, useForm, usePage } from '@inertiajs/react';
import { useEffect, useRef, useState } from 'react';
import SignatureCanvas from 'react-signature-canvas';
import { EmployeeFormFields, EmployeeFieldValues, pinFieldsShown, validateEmployee } from '@/components/EmployeeFormFields';
import { VERIFY_FIRST, needsVerification } from '@/components/trackngo/ContactVerifier';
import type { VerifiedContacts, VerifyChannel } from '@/components/trackngo/ContactVerifier';
import TrackngoLayout from '@/layouts/trackngo/TrackngoLayout';
import { Save, ChevronRight, Home, Eraser, PenLine } from 'lucide-react';
import { toast } from 'sonner';

type Props = {
    dbEmployee: any;
    dbDepartments: any[];
    dbRoles: any[];
    /** Registered signature (PNG data URL); stamped on documents this employee approves as a signatory */
    currentSignature?: string | null;
    /** false: a changed mobile number is saved without its SMS code (System Configuration switch off) */
    newAccountSmsCode?: boolean;
};

export default function Edit({ dbEmployee, dbDepartments, dbRoles, currentSignature = null, newAccountSmsCode = true }: Props) {
    const signaturePadRef = useRef<any>(null);
    const [replacingSignature, setReplacingSignature] = useState(!currentSignature);

    // Match the canvas resolution to its box so strokes are not stretched
    useEffect(() => {
        const canvas = signaturePadRef.current?.getCanvas?.();
        if (replacingSignature && canvas && canvas.offsetWidth > 0) {
            canvas.width = canvas.offsetWidth;
            canvas.height = canvas.offsetHeight;
            signaturePadRef.current.clear();
        }
    }, [replacingSignature]);

    const { data, setData, put, processing, errors, transform, clearErrors, setError } = useForm({
        first_name: dbEmployee.first_name || '',
        middle_name: dbEmployee.middle_name || '',
        last_name: dbEmployee.last_name || '',
        email: dbEmployee.email || '',
        department_id: dbEmployee.department_id || '',
        // A custom role is shown and sent as itself (the server saves its built-in role)
        role_id: dbEmployee.role_choice || dbEmployee.role_id || '',
        mobile_number: dbEmployee.mobile_number || '',
        password: '',
        // Filled only to reset a forgotten document PIN
        document_pin: '',
        document_pin_confirmation: '',
        is_active: dbEmployee.is_active !== undefined ? dbEmployee.is_active : 1,
    });
    // HR changes their own PIN in Profile Settings (with the current one), not here
    const isOwnRecord = String(usePage<any>().props.auth?.user?.id) === String(dbEmployee.id);
    const pinMode = isOwnRecord ? 'hidden' : 'reset';
    // A changed mobile number or email is confirmed with a code before it is saved
    const [verified, setVerified] = useState<VerifiedContacts>({ email: null, mobile: null });
    const markVerified = (channel: VerifyChannel, value: string) => {
        setVerified(current => ({ ...current, [channel]: value }));
        clearErrors(channel === 'email' ? 'email' : 'mobile_number');
    };
    // Editing a field clears its message (the PIN and its confirmation share one)
    const updateField = (field: keyof EmployeeFieldValues, value: string) => {
        setData(field, value);
        clearErrors(field === 'document_pin_confirmation' ? 'document_pin' : field);
    };

    const handleSubmit = (e: React.FormEvent) => {
        e.preventDefault();

        clearErrors();
        const found = validateEmployee(data, { roles: dbRoles, pinMode, passwordRequired: false });
        if (!found.email && needsVerification('email', data.email, dbEmployee.email, verified)) {
            found.email = VERIFY_FIRST.email;
        }

        if (newAccountSmsCode && !found.mobile_number && needsVerification('mobile', data.mobile_number, dbEmployee.mobile_number, verified)) {
            found.mobile_number = VERIFY_FIRST.mobile;
        }

        if (Object.keys(found).length > 0) {
            setError(found as any);
            toast.error('Please fix the highlighted fields.');
            return;
        }

        if (!window.confirm('Are you sure you want to save these changes?')) {
            return;
        }

        // A newly drawn signature replaces the registered one; an untouched pad keeps it
        const pad = signaturePadRef.current;
        let signature = '';
        if (replacingSignature && pad && !pad.isEmpty?.()) {
            try {
                signature = pad.getTrimmedCanvas().toDataURL('image/png');
            } catch {
                signature = pad.getCanvas?.()?.toDataURL('image/png') ?? '';
            }
        }
        const showPin = pinFieldsShown(pinMode, dbRoles, data.role_id);
        transform(({ document_pin, document_pin_confirmation, ...form }) => ({
            ...form,
            ...(showPin ? { document_pin, document_pin_confirmation } : {}),
            ...(signature ? { signature } : {}),
        }));

        put(`/hr/employees/${dbEmployee.id}`, {
            onSuccess: () => {
                toast.success('Employee changes saved successfully!');
            },
            onError: (serverErrors) => {
                // Errors without a field on this page (e.g. a general refusal) are shown in the toast itself
                const general = Object.entries(serverErrors).filter(([key]) => !(key in data) && key !== 'signature').map(([, message]) => message);
                toast.error(general.length ? general.join(' ') : 'Failed to save. Please fix the errors highlighted below.');
            }
        });
    };

    return (
        <TrackngoLayout>
            <Head title={`Edit Employee: ${dbEmployee.name} — TrackNGo Mati`} />

            {/* Breadcrumbs */}
            <div className="flex items-center gap-2 text-sm text-[var(--tng-slate-500)] mb-6">
                <Link href="/hr" className="hover:text-[var(--tng-blue-600)] transition-colors flex items-center gap-1">
                    <Home className="h-4 w-4" /> Home
                </Link>
                <ChevronRight className="h-4 w-4" />
                <Link href="/hr/employees" className="hover:text-[var(--tng-blue-600)] transition-colors">
                    Employee Records
                </Link>
                <ChevronRight className="h-4 w-4" />
                <span className="text-[var(--tng-slate-800)] font-medium">Edit Employee</span>
            </div>

            <div className="mb-6">
                <h1 className="text-3xl font-bold text-[var(--tng-slate-900)]">
                    {dbEmployee.first_name} {dbEmployee.last_name}
                </h1>
                <p className="mt-2 text-[var(--tng-slate-500)]">
                    Update employee information and system access settings.
                </p>
            </div>

            <div className="bg-white rounded-2xl border border-[var(--tng-slate-200)] shadow-sm overflow-hidden">
                <form onSubmit={handleSubmit} noValidate className="p-6 md:p-8 space-y-6">
                    <EmployeeFormFields
                        data={data}
                        setData={updateField}
                        errors={errors}
                        departments={dbDepartments}
                        roles={dbRoles}
                        passwordPlaceholder="Leave blank to keep current password"
                        pinMode={pinMode}
                        hasPin={Boolean(dbEmployee.has_document_pin)}
                        verification={{
                            verified,
                            onVerified: markVerified,
                            savedEmail: dbEmployee.email,
                            savedMobile: dbEmployee.mobile_number,
                            userId: dbEmployee.id,
                            mobileCodeRequired: newAccountSmsCode,
                        }}
                    />

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                        <div className="space-y-2">
                            <label className="text-sm font-medium text-[var(--tng-slate-700)]">Status</label>
                            <select
                                value={data.is_active}
                                onChange={e => setData('is_active', Number(e.target.value))}
                                className="w-full rounded-xl border border-[var(--tng-slate-200)] px-4 py-3 text-sm focus:outline-none focus:ring-2 focus:ring-[var(--tng-blue-500)]/20"
                            >
                                <option value={1}>Active</option>
                                <option value={0}>Inactive</option>
                            </select>
                        </div>
                    </div>

                    {/* Registered digital signature: stamped automatically on documents this employee approves */}
                    <div className="space-y-3 rounded-xl border border-[var(--tng-slate-200)] p-4">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                            <div>
                                <p className="text-sm font-medium text-[var(--tng-slate-700)]">Digital Signature</p>
                                <p className="text-xs text-[var(--tng-slate-500)]">
                                    Stamped automatically on documents this employee forwards or approves as a signatory.
                                </p>
                            </div>
                            {currentSignature && (
                                <button
                                    type="button"
                                    onClick={() => setReplacingSignature(r => !r)}
                                    className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--tng-slate-200)] px-3 py-1.5 text-xs font-medium text-[var(--tng-slate-600)] hover:bg-[var(--tng-slate-50)]"
                                >
                                    <PenLine className="h-3.5 w-3.5" /> {replacingSignature ? 'Keep current signature' : 'Replace signature'}
                                </button>
                            )}
                        </div>

                        {currentSignature && !replacingSignature && (
                            <div className="flex h-28 items-center justify-center rounded-lg border border-[var(--tng-slate-200)] bg-[var(--tng-slate-50)]">
                                <img src={currentSignature} alt={`Signature of ${dbEmployee.name}`} className="max-h-24 max-w-[280px] object-contain mix-blend-multiply" />
                            </div>
                        )}

                        {replacingSignature && (
                            <div className="space-y-2">
                                {!currentSignature && (
                                    <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
                                        No signature registered yet. This employee cannot be chosen as a signatory until one is added.
                                    </p>
                                )}
                                <div className="relative overflow-hidden rounded-xl border-2 border-dashed border-[var(--tng-slate-300)] bg-[var(--tng-slate-50)]">
                                    <SignatureCanvas
                                        ref={signaturePadRef}
                                        canvasProps={{ className: 'h-40 w-full cursor-crosshair' }}
                                        backgroundColor="transparent"
                                        penColor="#0f172a"
                                    />
                                    <span className="pointer-events-none absolute inset-x-0 bottom-2 select-none text-center text-[11px] text-[var(--tng-slate-400)]">
                                        Draw the employee's signature above this line
                                    </span>
                                </div>
                                <button
                                    type="button"
                                    onClick={() => signaturePadRef.current?.clear()}
                                    className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--tng-slate-200)] px-2.5 py-1 text-xs font-medium text-[var(--tng-slate-600)] hover:bg-[var(--tng-slate-50)]"
                                >
                                    <Eraser className="h-3.5 w-3.5" /> Clear
                                </button>
                            </div>
                        )}
                        {(errors as Record<string, string>).signature && <p className="text-xs text-red-500">{(errors as Record<string, string>).signature}</p>}
                    </div>

                    <div className="pt-6 border-t border-[var(--tng-slate-100)] flex items-center justify-end gap-3">
                        <Link
                            href="/hr/employees"
                            className="px-5 py-2.5 text-sm font-medium text-[var(--tng-slate-600)] hover:bg-[var(--tng-slate-100)] rounded-xl transition-colors"
                        >
                            Cancel
                        </Link>
                        <button
                            type="submit"
                            disabled={processing}
                            className="flex items-center gap-2 px-6 py-2.5 bg-[var(--tng-blue-600)] text-white text-sm font-medium rounded-xl shadow-md shadow-blue-600/20 hover:bg-[var(--tng-blue-700)] transition-all active:scale-[0.98] disabled:opacity-70 disabled:cursor-not-allowed"
                        >
                            <Save className="h-4 w-4" />
                            {processing ? 'Saving...' : 'Save Changes'}
                        </button>
                    </div>
                </form>
            </div>
        </TrackngoLayout>
    );
}
