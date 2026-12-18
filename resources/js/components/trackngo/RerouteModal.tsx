import { router } from '@inertiajs/react';
import { ArrowRightLeft, Check, CornerDownRight, PenLine, UserPlus } from 'lucide-react';
import { useMemo, useState } from 'react';
import { actionButton } from '@/components/trackngo/DocumentDetailView';
import type { DocumentPage } from '@/hooks/use-document-page';
import { cn } from '@/lib/utils';
import { BaseModal } from './BaseModal';

type Mode = 'add' | 'pass';

type Desk = { official: string; official_id: number; you_assist: boolean; authority: string; mayor_only: boolean };

type Person = {
    id: number;
    name: string;
    department_id: number | null;
    department_name: string | null;
    role_name: string | null;
    role_label: string | null;
    has_signature: boolean;
    custom_role_id: number | null;
};

/** Accounts that never take a place on a route (StoreDocumentRequest::NOT_ON_ROUTE_ROLES) */
const NOT_ON_ROUTE = ['receiving clerk', 'admin', 'cart'];

const personOf = (u: any): Person => ({
    id: Number(u.id),
    name: String(u.name || [u.first_name, u.middle_name, u.last_name].filter(Boolean).join(' ')).replace(/\s+/g, ' ').trim(),
    department_id: u.department_id ? Number(u.department_id) : null,
    department_name: u.department_name ?? null,
    role_name: u.role_name ?? null,
    role_label: u.role_label ?? u.role_name ?? null,
    has_signature: Boolean(u.has_signature),
    custom_role_id: u.custom_role_id ? Number(u.custom_role_id) : null,
});

/**
 * "Reroute" at the Mayor's step: the Mayor (or the Executive Assistant) signs now and adds a signer the route did not
 * include, or passes the step to someone without signing (e.g. the Executive Assistant passes it up to the Mayor).
 * The server checks everything again (MayorRerouteService).
 */
export function RerouteButton({ page, primary = false, presetToMayor = false }: { page: DocumentPage; primary?: boolean; presetToMayor?: boolean }) {
    const [open, setOpen] = useState(false);

    return (
        <>
            <button type="button" onClick={() => setOpen(true)} className={primary ? actionButton.primary : actionButton.secondary}>
                <span className="inline-flex items-center justify-center gap-2">
                    <ArrowRightLeft className="h-4 w-4" />
                    {presetToMayor ? 'Pass to the Mayor' : 'Reroute'}
                </span>
            </button>
            {open && <RerouteModal page={page} onClose={() => setOpen(false)} presetToMayor={presetToMayor} />}
        </>
    );
}

function RerouteModal({ page, onClose, presetToMayor }: { page: DocumentPage; onClose: () => void; presetToMayor: boolean }) {
    const { doc, auth } = page;
    const info = doc.route_info ?? {};
    const desk: Desk = info.desk;
    const me = Number(auth?.user?.id);
    const deskIds: { mayors: number[]; assistants: number[] } = auth?.user?.mayor_desk ?? { mayors: [], assistants: [] };
    const stops: any[] = info.stops ?? [];
    const officialIdx = stops.findIndex((s) => Number(s.user_id) === desk.official_id && !s.approved_at);
    // People further on the route already get it later
    const later = new Set(stops.filter((s, i) => i !== officialIdx && !s.approved_at).map((s) => Number(s.user_id)));

    const people = useMemo(
        () => (page.users || [])
            .filter((u: any) => u.is_active !== false && u.is_active !== 0 && u.department_id && !NOT_ON_ROUTE.includes(String(u.role_name || '').toLowerCase()))
            .map(personOf)
            .filter((p: Person) => p.id !== me)
            .sort((a: Person, b: Person) => a.name.localeCompare(b.name)),
        [page.users, me],
    );
    const isDeskMember = (p?: Person | null) => Boolean(p) && (deskIds.mayors.includes(p!.id) || deskIds.assistants.includes(p!.id));
    const holderId = Number(doc.current_holder_id);

    const canSignNow = !(desk.you_assist && desk.mayor_only);
    const mayor = people.find((p) => p.id === desk.official_id) ?? null;
    const [mode, setMode] = useState<Mode>(presetToMayor || !canSignNow ? 'pass' : 'add');
    const [officeId, setOfficeId] = useState<string>(presetToMayor && mayor?.department_id ? String(mayor.department_id) : '');
    const [personId, setPersonId] = useState<string>(presetToMayor && mayor ? String(mayor.id) : '');
    const [signs, setSigns] = useState(true);
    const [remarks, setRemarks] = useState('');
    const [errors, setErrors] = useState<Record<string, string>>({});
    const [busy, setBusy] = useState(false);

    // Not offered: in Pass, whoever already has it; in Add, the Mayor whose step this is (it is signed for them now)
    // An ordinance / resolution is passed only to the Mayor or an assistant (the Mayor signs it personally)
    const choosableIn = (m: Mode, p: Person) => (m === 'pass'
        ? !(isDeskMember(p) && p.id === holderId) && (!desk.mayor_only || isDeskMember(p))
        : p.id !== desk.official_id);
    const choosable = (p: Person) => choosableIn(mode, p);
    // Someone further on the route gets it later anyway (handing it to the Mayor or an assistant is always possible)
    const pickableIn = (m: Mode, p: Person) => choosableIn(m, p) && !(later.has(p.id) && !(m === 'pass' && isDeskMember(p)));
    // Quick picks: the Mayor for an assistant; the assistants for the Mayor
    const quick = people.filter((p) => isDeskMember(p) && choosable(p));
    const person = people.find((p) => String(p.id) === personId && choosable(p)) ?? null;
    // To the Mayor or an assistant the step stays the Mayor's: nothing about signing changes
    const handOnly = mode === 'pass' && isDeskMember(person);
    // Only the offices with someone to choose (an ordinance: the Mayor's office alone)
    const officesIn = (m: Mode) => {
        const map = new Map<number, string>();
        people.forEach((p) => p.department_id && pickableIn(m, p) && map.set(p.department_id, p.department_name || 'Office'));

        return [...map.entries()].sort((a, b) => a[1].localeCompare(b[1]));
    };
    const offices = officesIn(mode);
    const inOffice = people.filter((p) => String(p.department_id) === officeId && pickableIn(mode, p));
    // One signature per person: someone already a signatory can only review
    const signatories = new Set((doc.signatories || []).map((s: any) => Number(s.user_id)));
    const canSign = (p: Person | null) => Boolean(p?.has_signature) && !signatories.has(p!.id);

    const pick = (p: Person) => {
        setOfficeId(p.department_id ? String(p.department_id) : '');
        setPersonId(String(p.id));
        setSigns(canSign(p));
        setErrors({});
    };

    const choose = (value: Mode) => {
        if (value === 'add' && !canSignNow) return;
        setMode(value);
        const current = people.find((p) => String(p.id) === personId);
        if (current && !pickableIn(value, current)) setPersonId('');
        if (officeId && !officesIn(value).some(([id]) => String(id) === officeId)) setOfficeId('');
        setErrors({});
    };

    const signsNow = signs && (handOnly || canSign(person));
    const ready = Boolean(person) && !busy && !(mode === 'add' && person && later.has(person.id));

    const submit = () => {
        if (!person) return;
        setBusy(true);
        setErrors({});
        // Signing now: the supporting files earlier signers chose get the signature too (as on Sign & Approve)
        const stamp = (page.attachments || []).filter((a: any) => a?.stampable && a.signed_before).map((a: any) => a.attachment_id);
        router.post(`/documents/${doc.document_id}/reroute`, {
            mode,
            user_id: person.id,
            signs: handOnly ? true : signsNow,
            remarks: remarks.trim() || null,
            stamp_attachments: mode === 'add' && info.holder_signs ? stamp : [],
        }, {
            preserveState: true,
            preserveScroll: true,
            onSuccess: () => {
                setBusy(false);
                onClose();
                ['tng:fsm-refresh', 'tng:document-sent'].forEach((name) => window.dispatchEvent(new CustomEvent(name)));
                page.setSuccessState({
                    isOpen: true,
                    title: 'Rerouted',
                    message: mode === 'add'
                        ? `${info.holder_signs ? 'Signed' : 'Approved'} and sent to ${person.name}. After them the route continues as filed.`
                        : `Passed to ${person.name}.`,
                });
            },
            onError: (e) => {
                setBusy(false);
                setErrors(e as Record<string, string>);
            },
        });
    };

    // ── The route after the change ─────────────────────────────────
    const preview = useMemo(() => {
        type Line = { name: string; note: string; state: 'done' | 'now' | 'new' | 'next' };
        const lines: Line[] = stops.map((s, i) => ({
            name: String(s.name || 'Unassigned'),
            note: s.approved_at ? (s.signs ? 'Signed' : 'Approved') : s.signs ? 'Signs' : 'Reviews',
            state: s.approved_at ? 'done' : i === officialIdx ? 'now' : 'next',
        }));
        if (officialIdx < 0) return lines;
        const verb = info.holder_signs ? 'Signs now' : 'Approves now';
        if (mode === 'add') {
            lines[officialIdx] = { ...lines[officialIdx], note: desk.you_assist ? `${verb} (Executive Assistant, for the Mayor)` : verb };
            if (person) lines.splice(officialIdx + 1, 0, { name: person.name, note: signsNow ? 'Signs · added' : 'Reviews · added', state: 'new' });
        } else if (person && handOnly) {
            const assistant = deskIds.assistants.includes(person.id);
            lines[officialIdx] = { ...lines[officialIdx], note: assistant ? `With ${person.name} (signs ${desk.authority.toLowerCase()})` : `With ${person.name}` };
        } else if (person) {
            lines[officialIdx] = { name: person.name, note: `${signsNow ? 'Signs' : 'Reviews'} in place of ${desk.official}`, state: 'new' };
        }

        return lines;
    }, [stops, officialIdx, mode, person, signsNow, handOnly, desk, info.holder_signs, deskIds.assistants]);

    const choice = (value: Mode, title: string, detail: string, Icon: typeof UserPlus, disabled = false) => (
        <button
            type="button"
            role="radio"
            aria-checked={mode === value}
            disabled={disabled}
            onClick={() => choose(value)}
            className={cn(
                'flex items-start gap-3 rounded-xl border p-3 text-left transition-colors',
                mode === value ? 'border-[var(--tng-blue-500)] bg-[var(--tng-blue-50)] ring-1 ring-[var(--tng-blue-500)]' : 'border-slate-200 bg-white hover:border-slate-300',
                disabled && 'cursor-not-allowed opacity-50 hover:border-slate-200',
            )}
        >
            <span className={cn('mt-0.5 rounded-lg p-1.5', mode === value ? 'bg-blue-100 text-[var(--tng-blue-600)]' : 'bg-slate-100 text-slate-500')}>
                <Icon className="h-4 w-4" />
            </span>
            <span className="min-w-0">
                <span className="block text-sm font-semibold text-slate-900">{title}</span>
                <span className="mt-0.5 block text-xs text-slate-500">{detail}</span>
            </span>
        </button>
    );

    const selectClass = 'w-full rounded-lg border border-slate-200 bg-white px-3 py-2.5 text-sm text-slate-900 focus:border-[var(--tng-blue-500)] focus:outline-none focus:ring-2 focus:ring-[var(--tng-blue-500)]/20';
    const errorText = errors.user_id || errors.route || errors.signature || errors.mode || errors.signs || Object.values(errors)[0];

    return (
        <BaseModal
            isOpen
            onClose={busy ? () => {} : onClose}
            title="Reroute"
            identifier={doc.reference_number}
            description={desk.you_assist ? `Mayor's step · ${desk.official}` : "Your step on this document"}
            icon={<ArrowRightLeft className="h-5 w-5" />}
            maxWidth="max-w-2xl"
            footer={
                <>
                    <button type="button" onClick={onClose} disabled={busy} className="rounded-lg px-4 py-2 text-sm font-medium text-slate-600 transition-colors hover:bg-slate-200">
                        Cancel
                    </button>
                    <button
                        type="button"
                        onClick={submit}
                        disabled={!ready}
                        className={cn(
                            'rounded-lg px-6 py-2.5 text-sm font-medium text-white transition-all',
                            ready ? 'bg-[#0066cc] shadow-md shadow-blue-600/20 hover:bg-[#005bb5]' : 'cursor-not-allowed bg-slate-300',
                        )}
                    >
                        {busy ? 'Rerouting…' : mode === 'add' ? (info.holder_signs ? 'Sign & Send' : 'Approve & Send') : 'Pass'}
                    </button>
                </>
            }
        >
            <div className="space-y-5">
                <div role="radiogroup" aria-label="How to reroute" className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    {choice(
                        'add',
                        info.holder_signs ? 'Sign and add a signer' : 'Approve and add a reviewer',
                        canSignNow
                            ? `${desk.you_assist ? 'You sign for the Mayor now' : info.holder_signs ? 'You sign now' : 'You approve now'}; they get it next, then the route continues.`
                            : 'Ordinances and resolutions are signed by the Mayor personally.',
                        UserPlus,
                        !canSignNow,
                    )}
                    {choice('pass', 'Pass without signing', desk.you_assist ? 'They take this step, e.g. the Mayor signs personally.' : 'They take this step instead of you.', CornerDownRight)}
                </div>

                <div className="space-y-3">
                    {quick.length > 0 && (
                        <div className="flex flex-wrap gap-2">
                            {quick.map((p) => (
                                <button
                                    key={p.id}
                                    type="button"
                                    onClick={() => pick(p)}
                                    className={cn(
                                        'inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition-colors',
                                        personId === String(p.id) ? 'border-[var(--tng-blue-500)] bg-[var(--tng-blue-50)] text-[var(--tng-blue-700)]' : 'border-slate-200 bg-white text-slate-700 hover:border-slate-300',
                                    )}
                                >
                                    {personId === String(p.id) && <Check className="h-3 w-3" />}
                                    {p.name}
                                    <span className="text-slate-400">· {p.role_label}</span>
                                </button>
                            ))}
                        </div>
                    )}

                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        <label className="block">
                            <span className="mb-1.5 block text-sm font-medium text-slate-700">Office</span>
                            <select
                                value={officeId}
                                onChange={(e) => {
                                    setOfficeId(e.target.value);
                                    setPersonId('');
                                    setErrors({});
                                }}
                                className={selectClass}
                            >
                                <option value="">Choose an office…</option>
                                {offices.map(([id, name]) => (
                                    <option key={id} value={id}>{name}</option>
                                ))}
                            </select>
                        </label>
                        <label className="block">
                            <span className="mb-1.5 block text-sm font-medium text-slate-700">
                                Person <span className="text-red-500">*</span>
                            </span>
                            <select
                                value={personId}
                                onChange={(e) => {
                                    const p = people.find((x) => String(x.id) === e.target.value);
                                    if (p) pick(p);
                                    else setPersonId('');
                                }}
                                disabled={!officeId}
                                className={cn(selectClass, !officeId && 'cursor-not-allowed bg-slate-50 text-slate-400')}
                            >
                                <option value="">{officeId ? 'Choose a person…' : 'Choose the office first'}</option>
                                {inOffice.map((p) => (
                                    <option key={p.id} value={p.id}>
                                        {p.name}{p.role_label ? ` — ${p.role_label}` : ''}
                                    </option>
                                ))}
                            </select>
                        </label>
                    </div>

                    {person && !handOnly && (
                        <div className="flex flex-wrap items-center gap-3">
                            <span className="text-sm font-medium text-slate-700">{person.name.split(' ')[0]}</span>
                            <div role="radiogroup" aria-label="Signs or reviews" className="inline-flex rounded-lg border border-slate-200 bg-slate-50 p-0.5">
                                {[
                                    { value: true, label: 'Signs', icon: PenLine, disabled: !canSign(person) },
                                    { value: false, label: 'Reviews', icon: Check, disabled: false },
                                ].map((o) => (
                                    <button
                                        key={o.label}
                                        type="button"
                                        role="radio"
                                        aria-checked={signsNow === o.value}
                                        disabled={o.disabled}
                                        onClick={() => setSigns(o.value)}
                                        className={cn(
                                            'inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors',
                                            signsNow === o.value ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-500 hover:text-slate-700',
                                            o.disabled && 'cursor-not-allowed opacity-50',
                                        )}
                                    >
                                        <o.icon className="h-3.5 w-3.5" />
                                        {o.label}
                                    </button>
                                ))}
                            </div>
                            {!canSign(person) && (
                                <span className="text-xs text-slate-500">{signatories.has(person.id) ? 'Already a signatory of this document' : 'No registered signature yet'}</span>
                            )}
                        </div>
                    )}
                </div>

                <div>
                    <label htmlFor="reroute-remarks" className="mb-1.5 block text-sm font-medium text-slate-700">Remarks</label>
                    <textarea
                        id="reroute-remarks"
                        value={remarks}
                        onChange={(e) => setRemarks(e.target.value)}
                        rows={2}
                        maxLength={500}
                        placeholder="Optional note for the next person"
                        className="w-full rounded-lg border border-slate-200 bg-white p-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-[var(--tng-blue-500)] focus:outline-none focus:ring-1 focus:ring-[var(--tng-blue-500)]"
                    />
                </div>

                <div className="rounded-xl border border-slate-200 bg-slate-50/70 px-4 py-3">
                    <p className="mb-2 text-xs font-medium uppercase tracking-wide text-slate-500">Route after this</p>
                    <ol className="space-y-1.5">
                        {preview.map((line, i) => (
                            <li key={i} className="flex items-baseline gap-2.5 text-sm">
                                <span
                                    className={cn(
                                        'flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[11px] font-semibold',
                                        line.state === 'done' && 'bg-emerald-100 text-emerald-700',
                                        line.state === 'now' && 'bg-[var(--tng-blue-600)] text-white',
                                        line.state === 'new' && 'bg-amber-400 text-white',
                                        line.state === 'next' && 'bg-white text-slate-500 ring-1 ring-slate-300',
                                    )}
                                >
                                    {line.state === 'done' ? <Check className="h-3 w-3" /> : i + 1}
                                </span>
                                <span className={cn('min-w-0', line.state === 'done' ? 'text-slate-500' : 'text-slate-900', line.state === 'new' && 'font-semibold')}>
                                    {line.name}
                                    <span className="font-normal text-slate-500"> · {line.note}</span>
                                </span>
                            </li>
                        ))}
                        <li className="flex items-baseline gap-2.5 text-sm text-slate-500">
                            <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-white text-[11px] ring-1 ring-slate-300">✓</span>
                            {info.ends_with === 'release' ? 'Release at Receiving' : 'Completed, back to the sender'}
                        </li>
                    </ol>
                </div>

                {errorText && <p className="text-sm text-red-600">{errorText}</p>}
            </div>
        </BaseModal>
    );
}
