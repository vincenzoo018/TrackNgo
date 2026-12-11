<?php

namespace App\Services\Report;

use App\Contracts\ReportServiceInterface;
use App\Models\Department;
use App\Models\User;
use App\Services\Document\DocumentMetrics;

class ReportService implements ReportServiceInterface
{
    public function __construct(
        protected DocumentMetrics $metrics,
        protected ReportDocumentList $documentList,
        protected ReportFigures $figures
    ) {}

    /**
     * The Reports page: the figures, charts and plain-language findings of the filtered documents (ReportFigures),
     * and the documents themselves with the viewer's part in each.
     * Admin & CART see every document; everyone else the documents involving them.
     */
    public function getReportsPayload(User $user, array $filters = []): array
    {
        // Filed from – to, document type, status group, department (Admin & CART)
        $filters = $this->metrics->filters($filters);

        $documents = $this->metrics->scopedQuery($user, ['type'], $filters)->get();
        $departments = Department::where('is_active', true)->orderBy('department_name')->get();
        $figures = $this->figures->build($documents, $filters, $departments, $user->hasFullAccess() ? null : $user->department_id);

        return [
            'figures'      => $figures,
            // The documents behind these figures, with the viewer's part (routed / signed / reviewed) and ongoing
            'documentList' => $this->documentList->build($user, $filters),
            ...$this->metrics->viewerContext($user, $filters, $departments),
        ];
    }
}
