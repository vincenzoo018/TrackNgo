import { Head, usePage } from '@inertiajs/react';
import { useState } from 'react';
import CreateDocumentModal from '@/components/trackngo/CreateDocumentModal';
import { DocumentListView } from '@/components/trackngo/DocumentListView';
import TrackngoLayout from '@/layouts/trackngo/TrackngoLayout';
import { describeHolder, isClosedStatus, isCurrentHolder } from '@/lib/document-holder';

export default function HrDocumentsIndex() {
    const { props } = usePage<any>();
    const documents = (props.dbDocuments || []) as any[];
    const departments = (props.dbDepartments || []) as any[];
    const documentTypes = (props.dbDocumentTypes || []) as any[];
    const users = (props.dbUsers || []) as any[];
    const authUser = props.auth?.user;
    const [isCreateModalOpen, setIsCreateModalOpen] = useState(false);

    // Sent: documents HR filed (internal requests, memos, paper slips), wherever they are now
    const isSentByMe = (doc: any) => String(doc.submitted_by) === String(authUser?.id);

    return (
        <TrackngoLayout>
            <Head title="HR Documents — TrackNGo Mati" />

            <DocumentListView
                title="HR Documents"
                documents={documents}
                departments={departments}
                documentTypes={documentTypes}
                basePath="/hr/documents"
                needsAction={(doc) => !isClosedStatus(doc.status) && isCurrentHolder(doc, authUser)}
                allLabel="All Records"
                tabs={[
                    { id: 'sent', label: 'Sent', match: isSentByMe },
                    // Finished documents (e.g. an internal request approved by the Mayor) stay here for the sender
                    { id: 'completed', label: 'Completed', match: (d) => isClosedStatus(d.status) },
                ]}
                // Where a document HR sent is now
                rowNote={(doc) => isSentByMe(doc) && !isClosedStatus(doc.status) && !isCurrentHolder(doc, authUser) && (
                    <span className="mt-1 block max-w-[220px] truncate text-[11px] text-slate-500" title={describeHolder(doc, users)}>
                        With {describeHolder(doc, users)}
                    </span>
                )}
                statusOptions={['Received', 'Ongoing', 'Sent', 'Returned', 'Archived']}
                createLabel="New Document"
                onCreate={() => setIsCreateModalOpen(true)}
                exportFileName="hr-documents.csv"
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
