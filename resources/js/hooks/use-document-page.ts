import { router, usePage } from '@inertiajs/react';
import { useEffect, useState } from 'react';
import type { ReturnKind } from '@/components/trackngo/ReturnModal';
import { useLiveUpdates } from '@/hooks/use-live-updates';
import { mockDocuments, mockAuditTrail } from '@/lib/mock-data';

/** Props every role's document page receives from DocumentController@page. */
export type DocumentPageProps = {
    dbDocument?: any;
    dbAuditTrail?: any[];
    dbComments?: any[];
    dbDepartments?: any[];
    dbUsers?: any[];
    dbAttachments?: any[];
};

type ConfirmedActionOptions = {
    /** Window events broadcast on success, e.g. 'tng:fsm-refresh' */
    events: string[];
    message: string;
    title?: string;
    /** Close the dialog on error too, so the reason (e.g. a signature still missing) shows in the Actions panel */
    closeOnError?: boolean;
};

/** Actions on a route-based document and their endpoints (DocumentController) */
export type RouteAction = 'route:accept' | 'route:approve' | 'route:release';

const ROUTE_ENDPOINTS: Record<RouteAction, string> = {
    'route:accept': 'accept',
    'route:approve': 'approve-next',
    'route:release': 'release',
};

const broadcast = (events: string[]) => events.forEach((name) => window.dispatchEvent(new CustomEvent(name)));

/**
 * State and workflow requests shared by the role document pages (Receiving, Department Head, Mayor):
 * modal / confirm / success dialogs, the 5-second live refresh, and posting FSM actions.
 */
export function useDocumentPage({ dbDocument, dbAuditTrail, dbComments, dbDepartments, dbUsers, dbAttachments }: DocumentPageProps) {
    const { auth } = usePage<any>().props;
    const doc = dbDocument || mockDocuments[0];
    const trail = dbAuditTrail || mockAuditTrail.filter((a: any) => a.document_ref === doc.reference_number);
    const comments = dbComments || [];
    const departments = dbDepartments || [];
    const users = dbUsers || [];
    const attachments = dbAttachments || doc.attachments || [];

    const [forwardModalOpen, setForwardModalOpen] = useState(false);
    const [returnModalOpen, setReturnModalOpen] = useState(false);
    const [returnError, setReturnError] = useState('');
    const [correctionModalOpen, setCorrectionModalOpen] = useState(false);
    // Returned to its uploader: editing the files in the system, and resubmitting the edited files
    const [editorOpen, setEditorOpen] = useState(false);
    const [resubmitEditsOpen, setResubmitEditsOpen] = useState(false);

    const [confirmState, setConfirmState] = useState({ isOpen: false, action: '', title: '', message: '', btnText: '' });
    const [successState, setSuccessState] = useState({ isOpen: false, title: '', message: '' });
    const [isActionLoading, setIsActionLoading] = useState(false);

    // Someone else acted on a document, commented or attached a file: reload this page's data
    useLiveUpdates(['documents', 'trail', 'comments', 'attachments'], () => {
        router.reload({ only: ['dbDocument', 'dbAuditTrail', 'dbComments', 'dbAttachments'] });
    });

    const requestAction = (action: string, title: string, message: string, btnText: string) => {
        setConfirmState({ isOpen: true, action, title, message, btnText });
    };

    // Route-based documents (see RouteActions): the same three actions on every role's page
    const [routeSuccessMessage, setRouteSuccessMessage] = useState('');

    const requestRouteAction = (action: RouteAction, title: string, message: string, btnText: string, successMessage: string) => {
        setRouteSuccessMessage(successMessage);
        requestAction(action, title, message, btnText);
    };

    // "Sign & Approve": the supporting files the signer ticked (the main document is always signed)
    const [stampAttachments, setStampAttachments] = useState<number[]>([]);

    const closeConfirm = () => setConfirmState((prev) => ({ ...prev, isOpen: false }));
    const closeSuccess = () => setSuccessState((prev) => ({ ...prev, isOpen: false }));

    /** Post a workflow transition (with an optional payload), then close the confirm dialog and show the success modal. */
    const postAction = (url: string, { events, message, title = 'Successfully', closeOnError = false }: ConfirmedActionOptions, data: Record<string, any> = {}) => {
        setIsActionLoading(true);
        router.post(url, data, {
            preserveState: true,
            preserveScroll: true,
            onSuccess: () => {
                broadcast(events);
                closeConfirm();
                setIsActionLoading(false);
                setSuccessState({ isOpen: true, title, message });
            },
            onError: () => {
                setIsActionLoading(false);

                if (closeOnError) {
                    closeConfirm();
                }
            },
        });
    };

    /** Forward / endorse through the given endpoint; onSent runs before the refresh events are broadcast. */
    const postEndorse = (url: string, destType: string, destId: string, rem: string, onSent: () => void) => {
        router.post(url, {
            destination_type: destType,
            destination_id: destId,
            remarks: rem
        }, {
            preserveState: true,
            preserveScroll: true,
            onSuccess: () => {
                onSent();
                broadcast(['tng:fsm-refresh', 'tng:document-sent']);
            }
        });
    };

    /**
     * Send the document back to its uploader with the reason logged; the success modal says who has it now.
     * type: 'content' (the returner's annotations say what to change) or 'supporting' (a supporting document is missing).
     */
    const postReturn = (reason: string, type: ReturnKind) => {
        const message = doc.return_to?.is_you
            ? 'The document stays with you for correction.'
            : `Document returned to ${doc.return_to?.name ?? 'the uploader'} for correction.`;
        setIsActionLoading(true);
        setReturnError('');
        router.post(`/documents/${doc.document_id}/return`, {
            reason,
            return_type: type,
        }, {
            preserveState: true,
            preserveScroll: true,
            onSuccess: () => {
                setReturnModalOpen(false);
                setIsActionLoading(false);
                setSuccessState({ isOpen: true, title: 'Returned', message });
            },
            onError: (errors) => {
                setIsActionLoading(false);
                setReturnError(errors.return_type || errors.reason || Object.values(errors)[0] || 'The document could not be returned.');
            }
        });
    };

    /**
     * Confirm handler for route-based documents. Each page's confirm handler calls it first; it returns
     * false when the pending action is not a route action, so the page handles it as before.
     */
    const confirmRouteAction = (): boolean => {
        const endpoint = ROUTE_ENDPOINTS[confirmState.action as RouteAction];

        if (!endpoint) {
            return false;
        }

        postAction(`/documents/${doc.document_id}/${endpoint}`, {
            events: ['tng:fsm-refresh', 'tng:document-sent'],
            message: routeSuccessMessage,
            // Close the dialog so the reason (e.g. a signature still missing) shows in the Actions panel
            closeOnError: true,
        }, confirmState.action === 'route:approve' && doc.route_info?.holder_signs ? { stamp_attachments: stampAttachments } : {});

        return true;
    };

    return {
        auth,
        doc,
        trail,
        comments,
        departments,
        users,
        attachments,
        forwardModalOpen,
        setForwardModalOpen,
        returnModalOpen,
        setReturnModalOpen,
        returnError,
        setReturnError,
        correctionModalOpen,
        setCorrectionModalOpen,
        editorOpen,
        setEditorOpen,
        resubmitEditsOpen,
        setResubmitEditsOpen,
        confirmState,
        successState,
        setSuccessState,
        closeConfirm,
        closeSuccess,
        isActionLoading,
        requestAction,
        requestRouteAction,
        confirmRouteAction,
        stampAttachments,
        setStampAttachments,
        postAction,
        postEndorse,
        postReturn,
    };
}

export type DocumentPage = ReturnType<typeof useDocumentPage>;
