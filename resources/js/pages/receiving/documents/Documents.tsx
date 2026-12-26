import { Head, usePage } from '@inertiajs/react';
import { useState } from 'react';
import { DocumentListView } from '@/components/trackngo/DocumentListView';
import TrackngoLayout from '@/layouts/trackngo/TrackngoLayout';
import { describeHolder, isClosedStatus, isCurrentHolder } from '@/lib/document-holder';
import CreateDocumentModal from './CreateDocumentModal';

// The clerk's Overdue tab looks at external documents only (the dashboard's Overdue card counts the same ones)
const isExternal = (doc: any) => !doc.is_internal;

export default function ReceivingDocumentsIndex() {
    const { props } = usePage<any>();
    const documents = (props.dbDocuments || []) as any[];
    const departments = (props.dbDepartments || []) as any[];
    const documentTypes = (props.dbDocumentTypes || []) as any[];
    const users = (props.dbUsers || []) as any[];
    const authUser = props.auth?.user;
    const authUserId = String(authUser?.id ?? '');
    const [isCreateModalOpen, setIsCreateModalOpen] = useState(false);

    /**
     * Receiving Clerk buckets:
     *  - Received:  documents with the clerk (e.g. approved and back for release)
     *  - Sent:      external documents filed at Receiving that are now with another office
     *  - Internal:  staff documents (registered automatically), monitored for status and location only
     *  - Returned:  documents returned for revision ("Returned to Me" tab)
     */
    const classifyDoc = (doc: any): 'received' | 'sent' | 'internal' | 'returned' | null => {
        const s = (doc.status || '').toLowerCase();

        if (['completed', 'archived', 'vetoed'].includes(s)) {
            return null;
        }

        if (doc.is_internal) {
            return 'internal';
        }

        if (s === 'returned') {
            return 'returned';
        }

        if (String(doc.current_holder_id ?? '') === authUserId ||
            ['received', 'pending', 'pending_registration', 'approved'].includes(s)) {
            return 'received';
        }

        return 'sent';
    };

    // Waiting on the clerk: held by them (e.g. approved and back for release); internal documents never are
    const needsAction = (doc: any) => {
        const s = (doc.status || '').toLowerCase();

        if (isClosedStatus(s) || doc.is_internal) {
            return false;
        }

        return isCurrentHolder(doc, authUser) || ['submitted', 'pending_registration'].includes(s);
    };

    return (
        <TrackngoLayout>
            <Head title="My Documents — TrackNGo Mati" />

            <DocumentListView
                title="My Documents"
                documents={documents}
                departments={departments}
                documentTypes={documentTypes}
                basePath="/receiving/documents"
                needsAction={needsAction}
                tabs={[
                    { id: 'received', label: 'Received', match: (d) => classifyDoc(d) === 'received' },
                    { id: 'sent', label: 'Sent', match: (d) => classifyDoc(d) === 'sent' },
                    { id: 'internal', label: 'Internal', match: (d) => classifyDoc(d) === 'internal' },
                ]}
                // Where an internal document is now
                rowNote={(doc) => doc.is_internal && !isClosedStatus(doc.status) && (
                    <span className="mt-1 block max-w-[220px] truncate text-[11px] text-slate-500" title={describeHolder(doc, users)}>
                        With {describeHolder(doc, users)}
                    </span>
                )}
                onCreate={() => setIsCreateModalOpen(true)}
                exportFileName="documents.csv"
                // Overdue tab: external documents only (internal ones are record-only for the clerk, without deadlines);
                // it replaced the separate ARTA Timeline page (Dec 2026)
                overdueScope={isExternal}
            />

            <CreateDocumentModal
                isOpen={isCreateModalOpen}
                onClose={() => setIsCreateModalOpen(false)}
                departments={departments}
                documentTypes={documentTypes}
                users={users}
            />
        </TrackngoLayout>
    );
}
