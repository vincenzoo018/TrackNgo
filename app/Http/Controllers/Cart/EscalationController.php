<?php

namespace App\Http\Controllers\Cart;

use App\Http\Controllers\Controller;
use App\Services\Cart\CartMonitoringService;
use Illuminate\Http\RedirectResponse;
use Illuminate\Http\Request;

class EscalationController extends Controller
{
    public function __construct(
        protected CartMonitoringService $monitoring
    ) {}

    /**
     * The old "Overdue Documents" board showed the same rows as Document Monitoring and was merged into it (Dec 2026).
     * Old links and alerts land on the same view there, most urgent first as the board was.
     */
    public function index(Request $request): RedirectResponse
    {
        $view = (string) $request->query('view', '');
        $status = (string) $request->query('status', '');
        $query = ['sort' => 'urgent'];

        if ($view === 'resolved' || $status === 'completed') {
            $query['view'] = 'completed';
        } elseif ($view === 'within') {
            $query['status'] = 'within_time';
        } elseif (in_array($view, ['active', 'escalated', 'delayed', 'near'], true)) {
            $query['view'] = $view;
        }
        if ($status !== '' && $status !== 'completed' && !isset($query['status'])) {
            $query['status'] = $status;
        }

        return redirect('/cart/monitoring?' . http_build_query($query));
    }

    /** Close the document's open overdue notice with CART's notes; the workflow itself is untouched. */
    public function resolve(Request $request, int $id): RedirectResponse
    {
        $validated = $request->validate(['notes' => 'required|string|min:5|max:1000']);
        $this->monitoring->resolveEscalation($id, $request->user(), $validated['notes']);

        return redirect()->back()->with('success', 'Overdue notice closed.');
    }
}
