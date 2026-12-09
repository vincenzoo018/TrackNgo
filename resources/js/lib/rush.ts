import { isClosedStatus } from '@/lib/document-holder';

/**
 * Marked "Urgent / Rush" at filing. The server sends is_rush with every document (kept even when a confidential
 * document's contents are hidden); older payloads are read from the justification.
 */
export function isRush(doc: any): boolean {
    if (typeof doc?.is_rush === 'boolean') {
        return doc.is_rush;
    }

    return Boolean(String(doc?.urgency_justification ?? '').trim()) || String(doc?.classification ?? '').toLowerCase() === 'urgent';
}

/** A rush document still being handled: listed first and flagged until it is finished */
export function isOpenRush(doc: any): boolean {
    return isRush(doc) && !isClosedStatus(doc?.status);
}
