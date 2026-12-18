import { Head, router, useForm } from '@inertiajs/react';
import { Check, Lock, Plus, ShieldCheck } from 'lucide-react';
import { useMemo, useState } from 'react';
import { BaseModal } from '@/components/trackngo/BaseModal';
import { ConfirmActionModal } from '@/components/trackngo/ConfirmActionModal';
import { FlashMessage } from '@/components/trackngo/FlashMessage';
import TableActionButtons from '@/components/trackngo/TableActionButtons';
import TrackngoLayout from '@/layouts/trackngo/TrackngoLayout';
import { cn } from '@/lib/utils';

type RoleRow = {
    role_id: number;
    name: string;
    custom: boolean;
    base_role: string;
    type: string;
    /** Custom roles: the module keys it opens (built-in roles open every module of their area) */
    modules: string[] | null;
    accounts: number;
};

type RoleType = {
    base_role: string;
    label: string;
    hint: string;
    modules: { key: string; title: string }[];
};

type Props = { roles: RoleRow[]; types: RoleType[] };

export default function RolesIndex({ roles, types }: Props) {
    const [editing, setEditing] = useState<RoleRow | null>(null);
    const [adding, setAdding] = useState(false);
    const [deleting, setDeleting] = useState<RoleRow | null>(null);
    const [busy, setBusy] = useState(false);

    const titleOf = useMemo(() => {
        const map: Record<string, Record<string, string>> = {};
        types.forEach((t) => {
            map[t.base_role] = Object.fromEntries(t.modules.map((m) => [m.key, m.title]));
        });

        return (base: string, key: string) => map[base]?.[key] ?? key;
    }, [types]);

    const custom = roles.filter((r) => r.custom);
    const builtIn = roles.filter((r) => !r.custom);

    const remove = () => {
        if (!deleting) return;
        setBusy(true);
        router.delete(`/admin/roles/${deleting.role_id}`, {
            preserveScroll: true,
            onFinish: () => {
                setBusy(false);
                setDeleting(null);
            },
        });
    };

    const row = (role: RoleRow) => (
        <tr key={role.role_id} className="transition-colors odd:bg-white even:bg-slate-50/75 hover:bg-blue-50/40">
            <td className="px-4 py-3 align-top">
                <div className="flex items-center gap-3">
                    <div className={cn('flex h-8 w-8 shrink-0 items-center justify-center rounded-lg', role.custom ? 'bg-[var(--tng-blue-50)] text-[var(--tng-blue-600)]' : 'bg-slate-100 text-slate-500')}>
                        {role.custom ? <ShieldCheck className="h-4 w-4" /> : <Lock className="h-4 w-4" />}
                    </div>
                    <div className="min-w-0">
                        <div className="text-[13px] font-medium text-slate-900">{role.name}</div>
                        {!role.custom && <div className="text-[12px] text-slate-500">Built-in</div>}
                    </div>
                </div>
            </td>
            <td className="px-4 py-3 align-top text-[13px] text-slate-700 whitespace-nowrap">
                {role.type}
                {role.custom && <div className="text-[12px] text-slate-500">works like {role.base_role}</div>}
            </td>
            <td className="px-4 py-3 align-top">
                {role.modules === null ? (
                    <span className="text-[13px] text-slate-500">All modules</span>
                ) : (
                    <div className="flex flex-wrap gap-1.5">
                        <span className="rounded-md bg-slate-100 px-2 py-0.5 text-[12px] text-slate-600">Dashboard</span>
                        {role.modules.map((key) => (
                            <span key={key} className="rounded-md bg-[var(--tng-blue-50)] px-2 py-0.5 text-[12px] text-[var(--tng-blue-700)]">
                                {titleOf(role.base_role, key)}
                            </span>
                        ))}
                    </div>
                )}
            </td>
            <td className="px-4 py-3 align-top text-right text-[13px] tabular-nums text-slate-700">{role.accounts}</td>
            <td className="px-4 py-3 align-top text-right whitespace-nowrap">
                {role.custom ? (
                    <TableActionButtons
                        onEdit={() => setEditing(role)}
                        editTitle="Edit role"
                        onDelete={() => setDeleting(role)}
                        deleteTitle={role.accounts > 0 ? 'Move its accounts to another role first' : 'Delete role'}
                        deleteDisabled={role.accounts > 0}
                    />
                ) : (
                    <span className="text-[12px] text-slate-400">—</span>
                )}
            </td>
        </tr>
    );

    return (
        <TrackngoLayout>
            <Head title="Roles — TrackNGo Mati" />
            <FlashMessage />

            <div className="space-y-6">
                <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                        <h1 className="text-[20px] font-bold text-[var(--tng-slate-900)]">Roles</h1>
                        <p className="mt-0.5 text-sm text-[var(--tng-slate-500)]">Add roles and choose the modules each one can open</p>
                    </div>
                    <button
                        onClick={() => setAdding(true)}
                        className="inline-flex items-center gap-2 rounded-lg bg-[#0066cc] px-4 py-2 text-[14px] font-medium text-white shadow-xs transition-all hover:bg-[#005bb5] hover:shadow-sm"
                    >
                        <Plus className="h-4 w-4" />
                        Add Role
                    </button>
                </div>

                <div className="tng-snap w-full overflow-hidden rounded-xl border border-[var(--tng-slate-200)] bg-white shadow-xs">
                    <div className="w-full overflow-x-auto">
                        <table className="w-full border-collapse text-left text-[13px] text-slate-700">
                            <thead className="border-b border-[var(--tng-slate-200)] bg-[var(--tng-slate-50)]">
                                <tr>
                                    <th className="px-4 py-3 text-[14px] font-normal text-slate-600">Role</th>
                                    <th className="px-4 py-3 text-[14px] font-normal text-slate-600">Type</th>
                                    <th className="px-4 py-3 text-[14px] font-normal text-slate-600">Modules</th>
                                    <th className="px-4 py-3 text-right text-[14px] font-normal text-slate-600">Accounts</th>
                                    <th className="px-4 py-3 text-right text-[14px] font-normal text-slate-600">Actions</th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-[var(--tng-slate-100)]">
                                {custom.length === 0 && (
                                    <tr>
                                        <td colSpan={5} className="px-4 py-6 text-center text-[13px] text-slate-500">
                                            No custom roles yet.
                                        </td>
                                    </tr>
                                )}
                                {custom.map(row)}
                                {builtIn.map(row)}
                            </tbody>
                        </table>
                    </div>
                </div>
            </div>

            {/* Keyed so the form starts from the role being edited (useForm keeps its first values) */}
            <RoleFormModal
                key={editing ? `edit-${editing.role_id}` : adding ? 'new' : 'closed'}
                open={adding || editing !== null}
                role={editing}
                types={types}
                onClose={() => {
                    setAdding(false);
                    setEditing(null);
                }}
            />

            <ConfirmActionModal
                isOpen={deleting !== null}
                onClose={() => setDeleting(null)}
                onConfirm={remove}
                title="Delete Role"
                message={`Delete the role ${deleting?.name ?? ''}? No account has it.`}
                confirmText="Delete"
                isDestructive
                isLoading={busy}
            />
        </TrackngoLayout>
    );
}

function RoleFormModal({ open, role, types, onClose }: { open: boolean; role: RoleRow | null; types: RoleType[]; onClose: () => void }) {
    const { data, setData, post, put, processing, errors, clearErrors } = useForm<{ name: string; base_role: string; modules: string[] }>({
        name: role?.name ?? '',
        base_role: role?.base_role ?? '',
        modules: role?.modules ?? [],
    });
    // An account has this role: its type is fixed (the accounts work like that built-in role)
    const typeLocked = Boolean(role && role.accounts > 0);
    const type = types.find((t) => t.base_role === data.base_role);

    const chooseType = (base: string) => {
        if (typeLocked || base === data.base_role) return;
        const next = types.find((t) => t.base_role === base);
        setData((d) => ({ ...d, base_role: base, modules: next ? next.modules.map((m) => m.key) : [] }));
        clearErrors('base_role', 'modules');
    };

    const toggle = (key: string) => {
        setData('modules', data.modules.includes(key) ? data.modules.filter((k) => k !== key) : [...data.modules, key]);
        clearErrors('modules');
    };
    const allTicked = Boolean(type) && type!.modules.every((m) => data.modules.includes(m.key));

    const submit = (e: React.FormEvent) => {
        e.preventDefault();
        const options = { preserveScroll: true, onSuccess: () => onClose() };
        if (role) {
            put(`/admin/roles/${role.role_id}`, options);
        } else {
            post('/admin/roles', options);
        }
    };

    const ready = data.name.trim() !== '' && Boolean(data.base_role) && data.modules.length > 0 && !processing;

    return (
        <BaseModal
            isOpen={open}
            onClose={onClose}
            title={role ? 'Edit Role' : 'Add Role'}
            identifier={role?.name}
            icon={<ShieldCheck className="h-5 w-5" />}
            maxWidth="max-w-2xl"
            formProps={{ onSubmit: submit }}
            footer={
                <>
                    <button type="button" onClick={onClose} className="rounded-lg px-4 py-2 text-sm font-medium text-slate-600 transition-colors hover:bg-slate-200">
                        Cancel
                    </button>
                    <button
                        type="submit"
                        disabled={!ready}
                        className={cn(
                            'rounded-lg px-6 py-2.5 text-sm font-medium text-white transition-all',
                            ready ? 'bg-[#0066cc] shadow-md shadow-blue-600/20 hover:bg-[#005bb5]' : 'cursor-not-allowed bg-slate-300',
                        )}
                    >
                        {processing ? 'Saving…' : role ? 'Save Role' : 'Add Role'}
                    </button>
                </>
            }
        >
            <div className="space-y-6">
                <div>
                    <label htmlFor="role-name" className="mb-1.5 block text-sm font-medium text-slate-700">
                        Role name <span className="text-red-500">*</span>
                    </label>
                    <input
                        id="role-name"
                        value={data.name}
                        onChange={(e) => setData('name', e.target.value)}
                        placeholder="e.g. Secretary, Executive Assistant"
                        maxLength={60}
                        autoFocus
                        className={cn(
                            'w-full rounded-lg border bg-white px-3 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[var(--tng-blue-500)]/20',
                            errors.name ? 'border-red-500' : 'border-slate-200 focus:border-[var(--tng-blue-500)]',
                        )}
                    />
                    {errors.name && <p className="mt-1 text-xs text-red-600">{errors.name}</p>}
                </div>

                <div>
                    <p className="mb-1.5 text-sm font-medium text-slate-700">
                        What does this role do? <span className="text-red-500">*</span>
                    </p>
                    <div role="radiogroup" aria-label="Role type" className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                        {types.map((t) => {
                            const selected = data.base_role === t.base_role;
                            const disabled = typeLocked && !selected;

                            return (
                                <button
                                    key={t.base_role}
                                    type="button"
                                    role="radio"
                                    aria-checked={selected}
                                    disabled={disabled}
                                    onClick={() => chooseType(t.base_role)}
                                    className={cn(
                                        'flex items-start gap-3 rounded-xl border p-3 text-left transition-colors',
                                        selected ? 'border-[var(--tng-blue-500)] bg-[var(--tng-blue-50)] ring-1 ring-[var(--tng-blue-500)]' : 'border-slate-200 bg-white hover:border-slate-300',
                                        disabled && 'cursor-not-allowed opacity-50 hover:border-slate-200',
                                    )}
                                >
                                    <span className={cn('mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border', selected ? 'border-[var(--tng-blue-600)] bg-[var(--tng-blue-600)]' : 'border-slate-300')}>
                                        {selected && <span className="h-1.5 w-1.5 rounded-full bg-white" />}
                                    </span>
                                    <span className="min-w-0">
                                        <span className="block text-sm font-semibold text-slate-900">{t.label}</span>
                                        <span className="mt-0.5 block text-xs text-slate-500">{t.hint}</span>
                                    </span>
                                </button>
                            );
                        })}
                    </div>
                    {typeLocked && <p className="mt-1.5 text-xs text-slate-500">The type stays fixed while accounts have this role.</p>}
                    {errors.base_role && <p className="mt-1 text-xs text-red-600">{errors.base_role}</p>}
                </div>

                {type && (
                    <div>
                        <div className="mb-1.5 flex items-center justify-between">
                            <p className="text-sm font-medium text-slate-700">
                                Modules <span className="text-red-500">*</span>
                            </p>
                            <button
                                type="button"
                                onClick={() => setData('modules', allTicked ? [] : type.modules.map((m) => m.key))}
                                className="text-xs font-medium text-[var(--tng-blue-600)] hover:underline"
                            >
                                {allTicked ? 'Clear all' : 'Select all'}
                            </button>
                        </div>
                        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                            <ModuleCheck title="Dashboard" checked disabled />
                            {type.modules.map((m) => (
                                <ModuleCheck key={m.key} title={m.title} checked={data.modules.includes(m.key)} onToggle={() => toggle(m.key)} />
                            ))}
                        </div>
                        {errors.modules && <p className="mt-1 text-xs text-red-600">{errors.modules}</p>}
                    </div>
                )}
            </div>
        </BaseModal>
    );
}

function ModuleCheck({ title, checked, disabled = false, onToggle }: { title: string; checked: boolean; disabled?: boolean; onToggle?: () => void }) {
    return (
        <button
            type="button"
            role="checkbox"
            aria-checked={checked}
            disabled={disabled}
            onClick={onToggle}
            className={cn(
                'flex items-center gap-2.5 rounded-lg border px-3 py-2 text-left text-sm transition-colors',
                checked ? 'border-[var(--tng-blue-200)] bg-[var(--tng-blue-50)]/60 text-slate-900' : 'border-slate-200 bg-white text-slate-600 hover:border-slate-300',
                disabled && 'cursor-default opacity-70',
            )}
        >
            <span className={cn('flex h-4 w-4 shrink-0 items-center justify-center rounded border', checked ? 'border-[var(--tng-blue-600)] bg-[var(--tng-blue-600)] text-white' : 'border-slate-300 bg-white')}>
                {checked && <Check className="h-3 w-3" strokeWidth={3} />}
            </span>
            {title}
        </button>
    );
}
