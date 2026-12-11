<?php

namespace Tests\Feature;

use App\Models\DigitalSignature;
use App\Models\Department;
use App\Models\Document;
use App\Models\DocumentRouteStop;
use App\Models\DocumentSignatory;
use App\Models\DocumentType;
use App\Models\Role;
use App\Models\RoutingSlip;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\Hash;
use Tests\TestCase;

/**
 * Dashboard and Reports filters (filed from – to, document type, status group, department) and the Reports document
 * table: every document behind the figures, marked routed / signed / reviewed by the viewer (by anyone for the Admin),
 * and ongoing.
 */
class ReportFiltersTest extends TestCase
{
    use RefreshDatabase;

    private Department $engineering;
    private Department $budget;
    private User $admin;
    private User $clerk;
    private User $head;
    private User $budgetHead;
    private DocumentType $permit;
    private DocumentType $memo;
    private Document $reviewed;
    private Document $signed;
    private Document $otherOffice;
    private Document $vetoed;

    protected function setUp(): void
    {
        parent::setUp();
        $this->withoutVite();
        Carbon::setTestNow('2026-12-11 10:00:00');

        $records = Department::create(['department_name' => 'Records Office', 'code' => 'REC', 'is_active' => true]);
        $this->engineering = Department::create(['department_name' => "City Engineer's Office", 'code' => 'CEO', 'is_active' => true]);
        $this->budget = Department::create(['department_name' => 'City Budget Office', 'code' => 'CBO', 'is_active' => true]);

        $this->admin = $this->makeUser('Ada', 'Admin', $records);
        $this->clerk = $this->makeUser('Juan', 'Receiving Clerk', $records);
        $this->head = $this->makeUser('Ricardo', 'Department Head', $this->engineering);
        $this->budgetHead = $this->makeUser('Bea', 'Department Head', $this->budget);
        $this->permit = DocumentType::create(['type_name' => 'Permit', 'arta_processing_days' => 7, 'is_active' => true]);
        $this->memo = DocumentType::create(['type_name' => 'Memo', 'arta_processing_days' => 3, 'is_active' => true]);

        // Filed by the clerk, reviewed (not signed) by the engineering head, still moving
        $this->reviewed = $this->document('Accepted', $this->permit, $this->engineering, $this->clerk, '2026-11-05');
        $this->slip($this->reviewed, $this->clerk, $this->head, 'route');
        DocumentRouteStop::create(['document_id' => $this->reviewed->document_id, 'user_id' => $this->head->id, 'position' => 1, 'signs' => false, 'approved_at' => '2026-11-06 09:00:00']);

        // Signed and sent on by the engineering head, finished
        $this->signed = $this->document('completed', $this->memo, $this->engineering, $this->head, '2026-12-02');
        $this->slip($this->signed, $this->head, $this->budgetHead, 'forward');
        DocumentSignatory::create(['document_id' => $this->signed->document_id, 'user_id' => $this->head->id, 'sign_order' => 1, 'signed_at' => '2026-12-03 08:00:00']);

        // The budget office's own document, returned: nothing to do with the engineering head
        $this->otherOffice = $this->document('Returned', $this->permit, $this->budget, $this->budgetHead, '2026-12-05');

        // Vetoed: closed, neither ongoing nor completed
        $this->vetoed = $this->document('vetoed', $this->permit, $this->engineering, $this->head, '2026-10-01');
    }

    private function makeUser(string $firstName, string $roleName, Department $department): User
    {
        $role = Role::firstOrCreate(['role_name' => $roleName], ['position' => $roleName]);

        return User::forceCreate([
            'first_name'    => $firstName,
            'last_name'     => 'Tester',
            'email'         => strtolower($firstName) . '@example.test',
            'password'      => Hash::make('password'),
            'role_id'       => $role->role_id,
            'department_id' => $department->department_id,
            'is_active'     => true,
        ]);
    }

    private function document(string $status, DocumentType $type, Department $office, User $filer, string $filed): Document
    {
        static $sequence = 0;
        $sequence++;

        return Document::forceCreate([
            'reference_number'             => sprintf('%s-2026-%04d', $office->code, $sequence),
            'tracking_number'              => sprintf('RS-2026-%04d', $sequence),
            'title'                        => "Document {$sequence}",
            'submitted_by'                 => $filer->id,
            'department_id'                => $office->department_id,
            'type_id'                      => $type->type_id,
            'classification'               => 'normal',
            'status'                       => $status,
            'current_step_index'           => 2,
            'total_steps'                  => 4,
            'current_holder_id'            => $filer->id,
            'current_holder_department_id' => $office->department_id,
            'date_filed'                   => $filed,
            'created_at'                   => "{$filed} 09:00:00",
        ]);
    }

    private function slip(Document $document, User $from, User $to, string $action): void
    {
        RoutingSlip::create([
            'document_id'          => $document->document_id,
            'tracking_number'      => $document->tracking_number,
            'from_user_id'         => $from->id,
            'from_department_id'   => $from->department_id,
            'to_user_id'           => $to->id,
            'target_department_id' => $to->department_id,
            'sender_name'          => $from->name,
            'action'               => $action,
            'status'               => 'pending',
            'date_received'        => now(),
        ]);
    }

    private function props(User $user, string $url): array
    {
        return $this->actingAs($user)->get($url)->assertOk()->viewData('page')['props'];
    }

    /** Reference numbers of the Reports table rows */
    private function rows(array $props, ?callable $filter = null): array
    {
        return collect($props['documentList']['rows'])->filter($filter ?? fn () => true)->pluck('id')->sort()->values()->all();
    }

    private function ids(Document ...$documents): array
    {
        return collect($documents)->pluck('document_id')->sort()->values()->all();
    }

    public function test_the_reports_filters_narrow_the_figures_and_the_documents_alike(): void
    {
        $all = $this->props($this->admin, '/admin/reports');
        $this->assertSame($this->ids($this->reviewed, $this->signed, $this->otherOffice, $this->vetoed), $this->rows($all));
        $this->assertSame(['all', null, null, null, null], [$all['filters']['department'], $all['filters']['from'], $all['filters']['to'], $all['filters']['type'], $all['filters']['status']]);
        $this->assertSame(['in_progress', 'returned', 'overdue', 'completed', 'vetoed'], array_column($all['statusOptions'], 'id'));
        $this->assertSame(['Memo', 'Permit'], array_column($all['documentTypes'], 'name'));
        // A vetoed document is neither completed nor in progress
        $totals = $all['figures']['totals'];
        $this->assertSame([4, 1, 1, 1, 1], [$totals['documents'], $totals['completed'], $totals['in_progress'], $totals['returned'], $totals['vetoed']]);

        $type = $this->props($this->admin, "/admin/reports?type={$this->permit->type_id}");
        $this->assertSame($this->ids($this->reviewed, $this->otherOffice, $this->vetoed), $this->rows($type));
        $this->assertSame(3, $type['figures']['totals']['documents']);

        // Filed from – to (whole days)
        $this->assertSame($this->ids($this->signed, $this->otherOffice), $this->rows($this->props($this->admin, '/admin/reports?from=2026-12-01')));
        $this->assertSame($this->ids($this->reviewed, $this->signed), $this->rows($this->props($this->admin, '/admin/reports?from=2026-11-05&to=2026-12-02')));
        // Dates the wrong way round are swapped
        $this->assertSame($this->ids($this->reviewed, $this->signed), $this->rows($this->props($this->admin, '/admin/reports?from=2026-12-02&to=2026-11-05')));

        // Status groups
        foreach (['in_progress' => [$this->reviewed], 'completed' => [$this->signed], 'returned' => [$this->otherOffice], 'vetoed' => [$this->vetoed]] as $status => $expected) {
            $this->assertSame($this->ids(...$expected), $this->rows($this->props($this->admin, "/admin/reports?status={$status}")), $status);
        }

        // Department (Admin): owned by or held by it
        $this->assertSame($this->ids($this->otherOffice), $this->rows($this->props($this->admin, "/admin/reports?department={$this->budget->department_id}")));

        // Nonsense is ignored
        $junk = $this->props($this->admin, '/admin/reports?from=yesterday&status=lost&type=abc');
        $this->assertSame([null, null, null], [$junk['filters']['from'], $junk['filters']['status'], $junk['filters']['type']]);
        $this->assertCount(4, $junk['documentList']['rows']);
    }

    public function test_the_document_table_marks_the_viewers_own_part_and_the_admin_sees_everyones(): void
    {
        $head = $this->props($this->head, '/department-head/reports');
        // Their office's documents, not the budget office's own
        $this->assertSame($this->ids($this->reviewed, $this->signed, $this->vetoed), $this->rows($head));
        $this->assertSame($this->ids($this->signed, $this->vetoed), $this->rows($head, fn ($r) => $r['routed_at'])); // sent on / filed by them
        $this->assertSame($this->ids($this->signed), $this->rows($head, fn ($r) => $r['signed_at']));
        $this->assertSame($this->ids($this->reviewed), $this->rows($head, fn ($r) => $r['reviewed_at']));
        $this->assertSame($this->ids($this->reviewed), $this->rows($head, fn ($r) => in_array($r['group'], ['in_progress', 'returned'], true)));
        $this->assertFalse($head['documentList']['everyone']);

        // Someone else's signature on a document is not the head's
        DigitalSignature::create(['document_id' => $this->reviewed->document_id, 'signed_by_user_id' => $this->clerk->id, 'signature_image' => 'x', 'signature_hash' => str_repeat('a', 64), 'action_type' => 'Approve', 'signed_at' => now()]);
        $this->assertSame($this->ids($this->signed), $this->rows($this->props($this->head, '/department-head/reports'), fn ($r) => $r['signed_at']));

        // The Admin: anyone's part (the clerk routed the first one and signed it)
        $admin = $this->props($this->admin, '/admin/reports');
        $this->assertTrue($admin['documentList']['everyone']);
        $this->assertSame($this->ids($this->reviewed, $this->signed), $this->rows($admin, fn ($r) => $r['routed_at']));
        $this->assertSame($this->ids($this->reviewed, $this->signed), $this->rows($admin, fn ($r) => $r['signed_at']));
        $this->assertSame($this->ids($this->reviewed, $this->otherOffice), $this->rows($admin, fn ($r) => in_array($r['group'], ['in_progress', 'returned'], true)));

        $row = collect($admin['documentList']['rows'])->firstWhere('id', $this->reviewed->document_id);
        $this->assertSame(['RS-2026-' . substr($this->reviewed->reference_number, -4), 'Permit', 'CEO', 'in_progress', 'Juan Tester'], [$row['reference'], $row['type'], $row['office'], $row['group'], $row['holder']]);
        $this->assertArrayNotHasKey('ocr_text', $row);
    }

    public function test_the_dashboard_uses_the_same_filters_and_lists_the_documents_it_counts(): void
    {
        $props = $this->props($this->head, '/department-head?status=in_progress');
        $this->assertSame(1, $props['kpiMetrics']['totalDocuments']);
        $this->assertSame($this->ids($this->reviewed), $this->rows($props));
        $this->assertSame($this->ids($this->reviewed), $this->rows($props, fn ($r) => $r['reviewed_at']));
        // The cards narrow the Dashboard itself to their status and go to its document table
        $this->assertSame('/department-head?status=in_progress#documents', $props['kpiLinks']['total']);
        $this->assertSame('/department-head?status=completed#documents', $props['kpiLinks']['completed']);

        $props = $this->props($this->admin, "/admin?from=2026-12-01&type={$this->memo->type_id}");
        $this->assertSame(1, $props['kpiMetrics']['totalDocuments']);
        $this->assertSame("/admin?from=2026-12-01&status=returned&type={$this->memo->type_id}#documents", $props['kpiLinks']['returned']);
        $this->assertSame($this->ids($this->signed), $this->rows($props));
        $this->assertSame($this->ids($this->signed), $this->rows($props, fn ($r) => $r['routed_at'] && $r['signed_at']));
        $this->assertSame($props['figures']['totals'], $this->props($this->admin, "/admin/reports?from=2026-12-01&type={$this->memo->type_id}")['figures']['totals']);
    }

    public function test_cart_reports_list_everyones_routed_signed_reviewed_and_ongoing_documents(): void
    {
        $cart = $this->makeUser('Maria', 'CART', $this->budget);
        $ids = fn (string $report, string $query = '') => collect($this->props($cart, "/cart/reports?report={$report}{$query}")['report']['rows'])->pluck('id')->sort()->values()->all();

        $this->assertSame($this->ids($this->reviewed, $this->signed), $ids('routed'));
        $this->assertSame($this->ids($this->signed), $ids('signed'));
        $this->assertSame($this->ids($this->reviewed), $ids('reviewed'));
        $this->assertSame($this->ids($this->reviewed, $this->otherOffice), $ids('ongoing'));
        // CART's own filters apply too
        $this->assertSame($this->ids($this->signed), $ids('routed', "&type={$this->memo->type_id}"));

        $signed = $this->props($cart, '/cart/reports?report=signed')['report'];
        $this->assertSame('Signed', collect($signed['columns'])->firstWhere('key', 'acted_at')['label']);
        $this->assertSame(1, $signed['summary'][0]['value']);
    }
}
