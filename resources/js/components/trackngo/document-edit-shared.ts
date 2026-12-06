/**
 * What the document page needs from the in-system editor without loading it: the editor itself (PDF / Word
 * editing, OCR) is fetched only when a returned document can be edited. DocumentEditor.tsx re-exports these.
 */
import { router } from '@inertiajs/react';

/** A file the uploader may edit (DocumentEditService::editableFiles) */
export type EditableFile = { target: string; name: string; type: string; attachment_id: number | null };
export type FileDraft = { draft_id: number; target: string; operations: any; changes: any; updated_at: string | null };
export type AnchoredComment = {
    id: number;
    user_id: number;
    user_name?: string;
    user_role?: string;
    comment: string;
    quoted_text: string;
    attachment_id: number | null;
    page_number: number | null;
    fixed_at: string | null;
    fixed_by: number | null;
    fixed_by_name?: string | null;
    created_at?: string;
};

/** The current version of a supporting file (an edited file replaces its earlier version) */
export function currentAttachmentId(attachments: any[], attachmentId: number): number {
    let id = attachmentId;

    for (let guard = 0; guard < 50; guard++) {
        const next = attachments.find((a) => Number(a.previous_attachment_id) === id);

        if (!next) {
            break;
        }

        id = Number(next.attachment_id);
    }

    return id;
}

/** Which file (editor target) an anchored comment is about */
export function commentTarget(attachments: any[], comment: { attachment_id: number | null }): string {
    return comment.attachment_id ? String(currentAttachmentId(attachments, Number(comment.attachment_id))) : 'main';
}

/** After the draft is saved or discarded, the page's data is refreshed */
export const reloadEditInfo = () => router.reload({ only: ['dbDocument', 'dbComments', 'dbAuditTrail', 'dbAttachments'] });
