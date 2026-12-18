/**
 * Current-holder helpers shared by the role document pages.
 *
 * The FSM moves a document by reassigning current_holder_id / current_holder_department_id
 * (see DocumentWorkflowService). Only the holder may act on it; everyone else sees a read-only status.
 * The same rule is enforced server-side in DocumentService::executeWorkflowAction().
 */

type HolderUser = {
    id?: number | string;
    department_id?: number | string | null;
    /** The Mayor's account(s) and the Executive Assistants (shared props, for the Mayor's area only) */
    mayor_desk?: { mayors: number[]; assistants: number[] } | null;
} | null | undefined;

export function isCurrentHolder(doc: any, user: HolderUser): boolean {
    if (!doc || !user) return false;
    // The document page says when this viewer may act at the Mayor's step (MayorDesk::presentFor)
    if (doc.route_info?.desk) return true;
    if (doc.current_holder_id) {
        return String(doc.current_holder_id) === String(user.id) || onMayorDesk(doc, user);
    }
    // Unassigned within an office: its staff who were there when it arrived (Document::waitsInOfficeOf). The document
    // page says so; a list only holds the documents the viewer takes part in.
    if (typeof doc.viewer_in_office_queue === 'boolean') return doc.viewer_in_office_queue;
    return Boolean(doc.current_holder_department_id) &&
        String(doc.current_holder_department_id) === String(user.department_id);
}

/**
 * At the Mayor's step the Mayor and the Executive Assistants share the document: held by the Mayor, or by an
 * assistant for the Mayor. Mirrors App\Services\Document\MayorDesk (the server checks again on every action).
 */
function onMayorDesk(doc: any, user: NonNullable<HolderUser>): boolean {
    const desk = user.mayor_desk;
    const status = String(doc.status || '').toLowerCase();
    if (!desk || !doc.route_based || doc.is_physical || isClosedStatus(status) || ['returned', 'approved'].includes(status)) {
        return false;
    }
    const holder = Number(doc.current_holder_id);
    const heldFor = Number(doc.held_for_user_id || 0);
    const official = heldFor
        ? (desk.mayors.includes(heldFor) && desk.assistants.includes(holder) ? heldFor : 0)
        : (desk.mayors.includes(holder) ? holder : 0);
    if (!official) return false;
    const me = Number(user.id);

    return desk.assistants.includes(me) || me === official;
}

/** "Dr. Elena Pascual (Department Head, City Health Office)" — falls back to whatever is known. */
export function describeHolder(doc: any, users: any[] = []): string {
    const holder = doc?.current_holder;
    const holderUser = users.find((u: any) => String(u.id) === String(doc?.current_holder_id));
    const name = (holder?.name || holderUser?.name ||
        [holderUser?.first_name, holderUser?.last_name].filter(Boolean).join(' ')).replace(/\s+/g, ' ').trim();
    const role = holderUser?.role_label || holderUser?.role_name;
    const office = doc?.current_holder_department?.department_name || holderUser?.department_name;
    const details = [role, office].filter(Boolean).join(', ');

    if (name) return details ? `${name} (${details})` : name;
    // Finished documents have no holder any more
    if (!office && isClosedStatus(doc?.status)) return 'None (completed)';
    return office || 'the next office';
}

/** Nothing more happens to the document (a vetoed ordinance / resolution is closed too) */
export function isClosedStatus(status?: string | null): boolean {
    return ['completed', 'released', 'archived', 'vetoed'].includes((status || '').toLowerCase());
}
