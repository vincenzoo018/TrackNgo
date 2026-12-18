<?php

namespace App\Http\Controllers;

use App\Models\Department;
use App\Models\Document;
use App\Models\DocumentType;
use App\Models\User;
use App\Services\Document\DocumentListQuery;
use Illuminate\Database\Eloquent\Collection;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Inertia\Inertia;
use Inertia\Response;

/**
 * The Documents and Archived list pages of each role area (/admin, /receiving, /department-head, /mayor, /hr).
 */
class DocumentListController extends Controller
{
    public function __construct(
        protected DocumentListQuery $lists
    ) {}

    public function admin(): Response
    {
        // Finished documents are on the Archived page (its own sidebar item), so All Documents lists the open ones
        // (the same finished statuses as DocumentListController::archived and isFinalizedOrArchived in the browser)
        $open = $this->lists->admin()->whereNotIn(DB::raw('LOWER(status)'), ['approved', 'completed', 'archived', Document::STATUS_VETOED]);

        return $this->renderList('admin/documents/Documents', $open->get());
    }

    public function receiving(Request $request): Response
    {
        return $this->renderList('receiving/documents/Documents', $this->lists->receiving($request->user())->get());
    }

    public function departmentHead(Request $request): Response
    {
        return $this->renderList('department-head/documents/Endorsements', $this->lists->departmentHead($request->user())->get());
    }

    public function mayor(Request $request): Response
    {
        return $this->renderList('mayor/documents/FinalApproval', $this->lists->mayor($request->user())->get());
    }

    public function hr(Request $request): Response
    {
        return $this->renderList('hr/documents/Documents', $this->lists->hr($request->user())->get());
    }

    /** Finished documents; $role is the archived page's role key (admin, receiving, department_head, mayor, hr). */
    public function archived(string $role): Response
    {
        $statuses = $role === 'department_head' ? ['completed', 'archived', Document::STATUS_VETOED] : ['approved', 'completed', 'archived', Document::STATUS_VETOED];

        $viewer = request()->user();
        $documents = Document::with(DocumentListQuery::RELATIONS)
            ->whereIn(DB::raw('LOWER(status)'), $statuses)
            // Only the finished documents the viewer took part in (the Admin and CART: all; the Receiving Clerk keeps
            // the records of every external document, which Receiving files and releases)
            ->when($viewer && !$viewer->hasFullAccess(), fn ($query) => $query->where(fn ($mine) => $mine
                ->whereIn('documents.document_id', Document::query()->personallyInvolving($viewer)->select('documents.document_id'))
                ->when($viewer->hasRole('Receiving Clerk'), fn ($clerk) => $clerk->orWhere('is_internal', false))))
            ->orderBy('completed_at', 'desc')
            ->orderBy('updated_at', 'desc')
            ->get();

        // Released / completed documents: Download / Print lets people choose the file (main, supporting, digital copy)
        $documents
            ->filter(fn (Document $document) => in_array(strtolower((string) $document->status), self::FILE_CHOICE_STATUSES, true))
            ->load(['attachments' => fn ($query) => $query
                ->whereNull('superseded_at')
                ->whereNotNull('file_path')
                ->orderBy('attachment_id')
                ->select(['attachment_id', 'document_id', 'file_name', 'file_path', 'signed_file_path', 'kind', 'source_attachment_id'])]);

        // Download / Print a paper copy (PIN asked first) for those who may open the document; a confidential one
        // keeps its title hidden from everyone else
        self::withoutContents($documents);
        foreach ($documents as $document) {
            $canOpen = $document->contentsVisibleTo($viewer);
            $document->setAttribute('can_download', $canOpen && (bool) ($document->signed_file_path ?: $document->attachment_path));
            if ($canOpen && $document->relationLoaded('attachments')) {
                $document->setAttribute('download_files', self::downloadFiles($document));
            }
            // The files themselves are not part of the list
            $document->unsetRelation('attachments');
            if (!$canOpen) {
                $document->setAttribute('title', $document->visibleTitle($viewer));
            }
        }

        return Inertia::render('archived/Index', [
            'dbDocuments'     => $documents,
            'dbDepartments'   => $this->activeDepartments(),
            'dbDocumentTypes' => $this->activeDocumentTypes(),
            'role'            => $role,
        ]);
    }

    /** Released documents are 'completed' too; 'archived' ones were finished before the Admin archived them */
    private const FILE_CHOICE_STATUSES = ['completed', 'archived'];

    /**
     * What a finished document's Download / Print can give: the main file, then each supporting file and digital copy
     * (named as on the document page). A signed file is given as its signed copy (variant=signed on the PIN export).
     *
     * @return list<array{key: string, label: string, signed: bool, attachment_id: int|null}>
     */
    private static function downloadFiles(Document $document): array
    {
        $files = [];
        if ($document->signed_file_path || $document->attachment_path) {
            $files[] = ['key' => 'main', 'label' => 'Main Document', 'signed' => (bool) $document->signed_file_path, 'attachment_id' => null];
        }

        $names = $document->attachments->pluck('file_name', 'attachment_id');
        foreach ($document->attachments as $attachment) {
            $label = match (true) {
                !$attachment->isDigitalCopy()          => $attachment->file_name,
                !$attachment->source_attachment_id     => 'Digital Copy (Word)',
                default                                => ($names[$attachment->source_attachment_id]
                    ?? preg_replace('/ - Digital copy\.docx$/i', '', (string) $attachment->file_name)) . ' — Digital Copy (Word)',
            };
            $files[] = [
                'key'           => "att-{$attachment->attachment_id}",
                'label'         => $label,
                'signed'        => (bool) $attachment->signed_file_path,
                'attachment_id' => $attachment->attachment_id,
            ];
        }

        return $files;
    }

    /**
     * The text read from each document (OCR) is not part of a list: it is often most of the page (hundreds of KB for
     * a few scanned documents, more with every upload) and no list shows it. The document page still has it, for
     * those who may open the document.
     */
    private static function withoutContents(Collection $documents): Collection
    {
        return $documents->makeHidden(['ocr_text']);
    }

    private function renderList(string $view, Collection $documents): Response
    {
        self::withoutContents($documents);

        return Inertia::render($view, [
            // Returned / Resent markers next to the status
            'dbDocuments'     => $this->lists->withReturnInfo($documents),
            'dbDepartments'   => $this->activeDepartments(),
            'dbDocumentTypes' => $this->activeDocumentTypes(),
            'dbUsers'         => User::leftJoin('roles', 'users.role_id', '=', 'roles.role_id')
                ->leftJoin('departments', 'users.department_id', '=', 'departments.department_id')
                ->select('users.*', 'roles.role_name', 'departments.department_name')
                ->where('users.is_active', true)
                ->get(),
            // Blank forms offered in the filing form for the chosen document type
            'dbTemplates'     => \App\Models\DocumentTemplate::where('is_active', true)->orderBy('name')->get(['id', 'name', 'type_id', 'file_name']),
        ]);
    }

    private function activeDepartments(): Collection
    {
        return Department::where('is_active', true)->orderBy('department_name')->get();
    }

    private function activeDocumentTypes(): Collection
    {
        return DocumentType::where('is_active', true)->orderBy('type_name')->get();
    }
}
