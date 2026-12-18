<?php

namespace App\Services\Dashboard;

use App\Contracts\DashboardServiceInterface;
use App\Models\Department;
use App\Models\Document;
use App\Models\User;
use App\Services\Document\DocumentListQuery;
use App\Services\Document\DocumentMetrics;
use App\Services\Document\MayoralActionService;
use App\Services\Oic\OicService;
use App\Services\Report\ReportDocumentList;
use App\Services\Report\ReportFigures;

class DashboardService implements DashboardServiceInterface
{
    public function __construct(
        protected DocumentMetrics $metrics,
        protected DocumentListQuery $lists,
        protected ReportDocumentList $documentList,
        protected ReportFigures $figures
    ) {}

    /**
     * The Dashboard: status cards, the charts of the filtered documents (ReportFigures, the same figures as Reports)
     * and the documents themselves. Admin & CART see every document; everyone else the documents involving them.
     */
    public function getDashboardPayload(User $user, array $filters = []): array
    {
        $currentRole = $user->roleSlug();

        // Filed from – to, document type, status group, department (Admin & CART)
        $filters = $this->metrics->filters($filters);

        $documents = $this->metrics->scopedQuery($user, ['type'], $filters)->get();
        $departments = Department::where('is_active', true)->orderBy('department_name')->get();
        $figures = $this->figures->build($documents, $filters, $departments, $user->hasFullAccess() ? null : $user->department_id);
        $totals = $figures['totals'];

        // Documents / Completed / In Progress / Returned narrow this page to that status and go to its document table,
        // so the rows there are the ones counted on the card
        $here = function (array $changes) use ($currentRole, $filters): string {
            $query = array_filter(array_merge($filters, $changes), fn ($v) => $v !== null && $v !== '' && $v !== 'all');
            // In the order Laravel gives the page address back, so the browser keeps #documents and scrolls to the table
            ksort($query);

            return "/{$currentRole}" . ($query ? '?' . http_build_query($query) : '') . '#documents';
        };
        $kpiLinks = [
            'total'      => $here([]),
            'completed'  => $here(['status' => 'completed']),
            'inProgress' => $here(['status' => 'in_progress']),
            'returned'   => $here(['status' => 'returned']),
            // The Overdue card opens the list's Overdue tab, which counts the same documents. The Receiving Clerk's
            // overdue documents are on the ARTA Timeline page instead (every external document in process; internal
            // ones are record-only for the clerk, without deadlines)
            'overdue'    => $currentRole === 'receiving' ? '/receiving/arta-timeline' : "/{$currentRole}/documents?tab=overdue",
        ];

        // Open documents past their ARTA deadline right now, from the user's own document list (not the period filter);
        // for the clerk, the external documents the ARTA Timeline lists
        $overdueQuery = $currentRole === 'receiving'
            ? Document::query()->where('is_internal', false)
            : $this->lists->forUser($user);

        return [
            'kpiMetrics' => [
                'totalDocuments'      => $totals['documents'],
                'completedDocuments'  => $totals['completed'],
                'inProgressDocuments' => $totals['in_progress'],
                'returnedDocuments'   => $totals['returned'],
                'overdueDocuments'    => $overdueQuery ? $this->lists->overdue($overdueQuery)->count() : 0,
            ],
            'kpiLinks'     => $kpiLinks,
            'figures'      => $figures,
            // The documents behind the figures, in the same tabs as the Reports table (routed / signed / reviewed / ongoing)
            'documentList' => $this->documentList->build($user, $filters),
            ...$this->metrics->viewerContext($user, $filters, $departments),
            ...$this->compliancePanels($user),
        ];
    }

    /** Mayor (and an Acting Mayor): ordinances / resolutions waiting for a signature or veto, with the days left (LGC Sec. 54) */
    private function compliancePanels(User $user): array
    {
        $panels = [];
        $actingMayor = app(OicService::class)->coveredBy($user)->contains(fn ($d) => $d->role_covered === \App\Models\OicDesignation::ROLE_MAYOR);
        // The Mayor themself (an Executive Assistant passes ordinances to the Mayor), or a designated Acting Mayor
        if ($user->isOfficial('Mayor') || $actingMayor) {
            $panels['pendingOrdinances'] = app(MayoralActionService::class)->pendingFor($user);
        }

        return $panels;
    }
}
