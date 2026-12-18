import { usePage } from '@inertiajs/react';
import { lazy, Suspense } from 'react';
import type { ReactNode } from 'react';
import { ConfirmActionModal } from '@/components/trackngo/ConfirmActionModal';
import { reloadEditInfo } from '@/components/trackngo/document-edit-shared';
import type { AnchoredComment } from '@/components/trackngo/document-edit-shared';
import { DocumentDetailView, actionButton } from '@/components/trackngo/DocumentDetailView';
import { ForwardModal } from '@/components/trackngo/ForwardModal';
import { HolderStatusCard } from '@/components/trackngo/HolderStatusCard';
import { PaperRouteActions } from '@/components/trackngo/PaperRouteActions';
import { RerouteButton } from '@/components/trackngo/RerouteModal';
import { ResubmitEditsModal } from '@/components/trackngo/ResubmitEditsModal';
import { ReturnModal } from '@/components/trackngo/ReturnModal';
import type { ReturnKind } from '@/components/trackngo/ReturnModal';
import { SignFilesModal } from '@/components/trackngo/SignFilesModal';
import { SuccessModal } from '@/components/trackngo/SuccessModal';
import type { DocumentPage } from '@/hooks/use-document-page';
import { describeHolder } from '@/lib/document-holder';
import type { SignableAttachment } from '@/lib/signature-layout';

// The editor (PDF / Word editing, OCR) is fetched only for a returned document its uploader can edit
const DocumentEditor = lazy(() => import('@/components/trackngo/DocumentEditor').then((m) => ({ default: m.DocumentEditor })));

/** The files a signer may choose to sign besides the main document: supporting PDF, Word and photo files, then the digital copy */
export function signableFiles(attachments: any[] = []): SignableAttachment[] {
    const files = attachments.filter((a) => a?.stampable && a.file_path);

    return [...files.filter((a) => a.kind !== 'digital_copy'), ...files.filter((a) => a.kind === 'digital_copy')];
}

export function ReturnButton({ page }: { page: DocumentPage }) {
    return (
        <button onClick={() => page.setReturnModalOpen(true)} className={actionButton.secondary}>
            Return Document
        </button>
    );
}

/**
 * A returned document is always with its uploader: they upload the correction (and, on the fixed-flow documents,
 * may re-route it); anyone else sees who has it.
 */
export function ReturnedActions({ page, isHolder, rerouteLabel }: { page: DocumentPage; isHolder: boolean; rerouteLabel?: string }) {
    const { doc, users } = page;

    // Returned for content correction: only the annotated files went back
    const correctionNames: string[] = (doc.correction_files ?? []).map((f: any) => String(f.name));

    if (!isHolder) {
        return (
            <HolderStatusCard
                variant="waiting"
                title="Returned for Correction"
                holder={describeHolder(doc, users)}
                message={doc.return_type === 'supporting'
                    ? 'Waiting for the missing supporting document.'
                    : correctionNames.length > 0
                        ? `Waiting for corrections to ${correctionNames.join(', ')}.`
                        : doc.return_type === 'content' ? 'Waiting for the annotated corrections.' : 'Waiting for the missing / corrected files to be uploaded.'}
            />
        );
    }

    // Only the files they uploaded can be edited in the system; edits are drafts until resubmitted. A return for a
    // missing supporting document lets them change the main document too (the server lists only that one)
    const drafts: any[] = doc.edit_info?.drafts ?? [];
    const missingSupporting = doc.return_type === 'supporting';
    const editable: any[] = doc.edit_info?.files ?? [];

    return (
        <>
            {drafts.length > 0 && (
                <button type="button" onClick={() => page.setResubmitEditsOpen(true)} className={actionButton.primary}>
                    Resubmit Corrections ({drafts.length} edited)
                </button>
            )}
            {editable.length > 0 && (
                <button type="button" onClick={() => page.setEditorOpen(true)} className={drafts.length > 0 ? actionButton.secondary : actionButton.primary}>
                    {drafts.length > 0 ? 'Continue Editing' : 'Edit Document'}
                </button>
            )}
            <button type="button" onClick={() => page.setCorrectionModalOpen(true)} className={actionButton.danger}>
                {missingSupporting ? 'Attach Missing Document' : 'Upload Correction'}
            </button>
            {rerouteLabel && (
                <button onClick={() => page.setForwardModalOpen(true)} className={actionButton.secondary}>
                    {rerouteLabel}
                </button>
            )}
        </>
    );
}

const CLOSED_STATUSES = ['completed', 'released', 'archived', 'vetoed'];
const AWAITING_ACCEPTANCE = ['sent', 'submitted', 'registered', 'pending', 'endorsed', 'forwarded'];

/**
 * Actions on a document that follows the route chosen at filing. Nobody picks the next person: approving
 * (and signing, when this person signs) sends it to the next one on the route, and after the last person it
 * goes to Receiving for release (external) or is completed (internal). Returning stays available.
 */
export function RouteActions({ page, isHolder }: { page: DocumentPage; isHolder: boolean }) {
    const { doc, users, auth } = page;
    const info = doc.route_info ?? {};
    const status = String(doc.status || '').toLowerCase();

    // Paper-only: received by scanning the routing slip QR, then forwarded / returned with remarks
    if (doc.is_physical) {
        return <PaperRouteActions page={page} isHolder={isHolder} />;
    }

    if (CLOSED_STATUSES.includes(status)) {
        return (
            <p className="rounded-lg border border-slate-200 bg-slate-50 px-4 py-3 text-center text-[14px] font-medium text-slate-600">
                {status === 'vetoed' ? 'Vetoed — returned to the filer' : info.ends_with === 'release' ? 'Released / Completed' : 'Completed'}
            </p>
        );
    }

    if (status === 'returned') {
        return <ReturnedActions page={page} isHolder={isHolder} />;
    }

    if (!isHolder) {
        const sentByMe = String(doc.submitted_by) === String(auth?.user?.id);

        return (
            <HolderStatusCard
                variant={sentByMe ? 'sent' : 'forwarded'}
                title={sentByMe ? 'Sent' : 'On its route'}
                holder={describeHolder(doc, users)}
                message="It moves to the next person on its route automatically when they approve it."
            />
        );
    }

    // External route finished: Receiving releases it to the applicant
    if (status === 'approved' && info.ends_with === 'release') {
        return (
            <>
                <button
                    onClick={() => page.requestRouteAction('route:release', 'Release Document', 'Are you sure you want to release this document to the applicant?', 'Release', 'Document successfully released to applicant.')}
                    className={actionButton.primary}
                >
                    Release to Applicant
                </button>
                <ReturnButton page={page} />
            </>
        );
    }

    // At the Mayor's step: the Mayor or an Executive Assistant (who signs by authority of the City Mayor) acts, and
    // either may Reroute (add a signer, or pass the step on). An assistant cannot approve an ordinance / resolution.
    const desk = info.desk ?? null;
    // An assistant has nobody to pass an ordinance / resolution to while the Mayor still has it
    const reroute = desk && !(desk.you_assist && desk.mayor_only && Number(doc.current_holder_id) === Number(desk.official_id))
        ? <RerouteButton page={page} />
        : null;

    if (AWAITING_ACCEPTANCE.includes(status)) {
        return (
            <>
                <button
                    onClick={() => page.requestRouteAction('route:accept', 'Accept Document', 'Are you sure you want to receive and accept this document?', 'Receive', 'Document received and accepted.')}
                    className={actionButton.primary}
                >
                    Receive / Accept Document
                </button>
                {reroute}
                <ReturnButton page={page} />
            </>
        );
    }

    if (desk?.you_assist && desk.mayor_only) {
        return (
            <>
                <p className="rounded-lg border border-slate-200 bg-slate-50 px-4 py-3 text-center text-[13px] text-slate-600">
                    The Mayor signs ordinances and resolutions personally.
                </p>
                <RerouteButton page={page} primary presetToMayor />
                <ReturnButton page={page} />
            </>
        );
    }

    const forMayor = Boolean(desk?.you_assist);
    const verb = forMayor
        ? (info.holder_signs ? 'Sign for the Mayor' : 'Approve for the Mayor')
        : info.holder_signs ? 'Sign & Approve' : 'Approve';
    const next: string | null = info.next_name ?? null;
    const destination = next ?? (info.ends_with === 'release' ? 'Receiving for release' : null);
    const label = destination ? `${verb} — send to ${destination}` : `${verb} & Complete`;
    const success = next
        ? `Document ${info.holder_signs ? 'signed, ' : ''}approved and sent to ${next}.`
        : info.ends_with === 'release'
            ? 'Document approved and sent to Receiving for release.'
            : 'Document approved and completed. It has been returned to the sender.';
    // A signer with supporting files chooses which of them get the signature too (SignFilesModal)
    const choosesFiles = Boolean(info.holder_signs) && signableFiles(page.attachments).length > 0;
    const then = destination ? `It then goes to ${destination}.` : 'This completes the document and returns it to the sender.';

    return (
        <>
            <button
                onClick={() => {
                    if (choosesFiles) {
                        // Starts with the files earlier signers chose
                        page.setStampAttachments(signableFiles(page.attachments).filter((f) => f.signed_before).map((f) => f.attachment_id));
                    }

                    page.requestRouteAction(
                        'route:approve',
                        verb,
                        choosesFiles || !info.holder_signs
                            ? then
                            : forMayor
                                ? `Your registered signature will be stamped ${String(desk.authority).toLowerCase()}. ${then}`
                                : `Your registered signature will be stamped on the document. ${then}`,
                        info.holder_signs ? (forMayor ? 'Sign for the Mayor' : 'Sign & Approve') : 'Approve',
                        success,
                    );
                }}
                className={actionButton.primary}
            >
                {label}
            </button>
            {reroute}
            <ReturnButton page={page} />
        </>
    );
}

export function NoActionsAvailable() {
    return (
        <p className="rounded-lg border border-dashed border-slate-300 bg-slate-50 px-4 py-3 text-center text-sm font-medium text-slate-500">
            No actions available
        </p>
    );
}

type DocumentPageViewProps = {
    page: DocumentPage;
    /** Role key for the official routing slip modal links */
    role: string;
    backUrl: string;
    actionsTitle: string;
    actions: ReactNode;
    onEndorse: (destType: string, destId: string, rem: string) => void;
    onReturn: (reason: string, type: ReturnKind) => void;
    onConfirm: () => void;
};

/** A role's document detail view with its Forward, Return, confirm and success dialogs. */
export function DocumentPageView({ page, role, backUrl, actionsTitle, actions, onEndorse, onReturn, onConfirm }: DocumentPageViewProps) {
    const { doc, confirmState, successState } = page;
    const signFiles = signableFiles(page.attachments);
    // Signed this version already (a re-check): those files keep the signature, the others may still get it
    const me = String(usePage<any>().props.auth?.user?.id ?? '');
    const mySignatureIds = (doc.signatories || [])
        .filter((s: any) => s.signed_at && s.signature_id && String(s.signature?.signed_by_user_id ?? s.user_id) === me)
        .map((s: any) => Number(s.signature_id));
    // ...also a file that kept my signature from before a new version of the main document
    const signedByMe = signFiles
        .filter((f) => (f.signature_ids ?? []).some((id) => mySignatureIds.includes(Number(id))) || (f.signed_by ?? []).map(String).includes(me))
        .map((f) => f.attachment_id);
    // The main file's own name (the current version), shown first and locked in the Sign & Approve choice
    const mainFileName: string = doc.revision_info?.versions?.find((v: any) => v.is_current)?.file_name || doc.title || doc.reference_number;
    // Editing in the system: the reviewers' anchored comments guide it
    const anchoredComments: AnchoredComment[] = (page.comments || [])
        .filter((c: any) => c.is_anchored && c.quoted_text)
        .map((c: any) => ({ ...c, id: Number(c.id), user_id: Number(c.user_id), attachment_id: c.attachment_id ? Number(c.attachment_id) : null, page_number: c.page_number ? Number(c.page_number) : null, fixed_by: c.fixed_by ? Number(c.fixed_by) : null }));
    // A content return needs the returner's own open annotations on the files as they are now, and sends back only
    // those files (DocumentWorkflowService::annotatedFiles: a note on an earlier version is about a replaced file;
    // the digital copy counts as the main document)
    const currentVersion = Number(doc.revision_info?.current) || 1;
    const fileOf = (c: AnchoredComment) => (c.attachment_id ? page.attachments.find((a: any) => Number(a.attachment_id) === c.attachment_id) : null);
    const onCurrentFile = (c: AnchoredComment) => {
        const file = fileOf(c);
        const version = (c as any).version_number;

        return c.attachment_id ? Boolean(file) && (Boolean(file.kind) || !file.superseded_at) : !version || Number(version) === currentVersion;
    };
    const myOpenAnnotations = anchoredComments
        .filter((c) => String(c.user_id) === me && !c.fixed_at && onCurrentFile(c))
        .map((c) => {
            const file = fileOf(c);

            return { quoted_text: String(c.quoted_text), comment: String(c.comment ?? ''), file: file && !file.kind ? String(file.file_name) : mainFileName };
        });
    const editedFileName = (target: string) => target === 'main'
        ? `Main document: ${mainFileName}`
        : page.attachments.find((a: any) => String(a.attachment_id) === target)?.file_name ?? 'Supporting file';

    return (
        <>
            <DocumentDetailView
                doc={doc}
                trail={page.trail}
                comments={page.comments}
                attachments={page.attachments}
                users={page.users}
                role={role}
                backUrl={backUrl}
                actionsTitle={actionsTitle}
                actions={actions}
                correctionOpen={page.correctionModalOpen}
                onCorrectionOpenChange={page.setCorrectionModalOpen}
            />

            <ForwardModal
                open={page.forwardModalOpen}
                onClose={() => page.setForwardModalOpen(false)}
                departments={page.departments}
                users={page.users}
                identifier={doc.reference_number}
                onConfirm={onEndorse}
            />

            <ReturnModal
                open={page.returnModalOpen}
                onClose={() => page.setReturnModalOpen(false)}
                onConfirm={onReturn}
                identifier={doc.reference_number}
                returnTo={doc.return_to}
                annotations={myOpenAnnotations}
                isPaper={Boolean(doc.is_physical)}
                error={page.returnError}
                isLoading={page.isActionLoading}
            />

            {confirmState.action === 'route:approve' && doc.route_info?.holder_signs && signFiles.length > 0 ? (
                <SignFilesModal
                    isOpen={confirmState.isOpen}
                    onClose={page.closeConfirm}
                    onConfirm={onConfirm}
                    identifier={doc.reference_number}
                    mainLabel={mainFileName}
                    files={signFiles}
                    mainSigned={mySignatureIds.length > 0}
                    locked={signedByMe}
                    selected={page.stampAttachments}
                    onChange={page.setStampAttachments}
                    message={confirmState.message}
                    confirmText={confirmState.btnText}
                    isLoading={page.isActionLoading}
                />
            ) : (
                <ConfirmActionModal
                    isOpen={confirmState.isOpen}
                    onClose={page.closeConfirm}
                    onConfirm={onConfirm}
                    title={confirmState.title}
                    message={confirmState.message}
                    confirmText={confirmState.btnText}
                    identifier={doc.reference_number}
                    isLoading={page.isActionLoading}
                />
            )}

            {(doc.edit_info?.files?.length ?? 0) > 0 && (
                <Suspense fallback={null}>
                    <DocumentEditor
                        isOpen={page.editorOpen}
                        onClose={() => page.setEditorOpen(false)}
                        doc={doc}
                        files={doc.edit_info.files}
                        drafts={doc.edit_info.drafts ?? []}
                        attachments={page.attachments}
                        comments={anchoredComments}
                        currentUserId={Number(page.auth?.user?.id)}
                        isUploader={Boolean(doc.return_to?.is_you)}
                        onChanged={reloadEditInfo}
                    />
                </Suspense>
            )}

            <ResubmitEditsModal
                open={page.resubmitEditsOpen}
                onClose={() => page.setResubmitEditsOpen(false)}
                doc={doc}
                fileNames={(doc.edit_info?.drafts ?? []).map((d: any) => editedFileName(d.target))}
                onSent={(message) => page.setSuccessState({ isOpen: true, title: 'Resubmitted', message })}
            />

            <SuccessModal
                isOpen={successState.isOpen}
                onClose={page.closeSuccess}
                title={successState.title}
                identifier={doc.reference_number}
                message={successState.message}
            />
        </>
    );
}
