<?php

namespace Tests\Feature;

use App\Models\Department;
use App\Models\Document;
use App\Models\DocumentType;
use App\Models\Holiday;
use App\Models\Role;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\Hash;
use Tests\TestCase;

/**
 * The Dashboard / Reports figures (App\Services\Report\ReportFigures) are exact: working days without weekends and
 * holidays, deadlines in office days, filings per day / week / month adding up to the documents counted, and no
 * stand-in numbers when nothing was completed.
 */
class ReportFiguresTest extends TestCase
{
    use RefreshDatabase;

    private Department $engineering;
    private Department $budget;
    private User $admin;
    private User $filer;
    private DocumentType $memo;

    protected function setUp(): void
    {
        parent::setUp();
        $this->withoutVite();
        // Friday
        Carbon::setTestNow('2026-12-11 10:00:00');

        $records = Department::create(['department_name' => 'Records Office', 'code' => 'REC', 'is_active' => true]);
        $this->engineering = Department::create(['department_name' => "City Engineer's Office", 'code' => 'CEO', 'is_active' => true]);
        $this->budget = Department::create(['department_name' => 'City Budget Office', 'code' => 'CBO', 'is_active' => true]);
        $this->admin = $this->makeUser('Ada', 'Admin', $records);
        $this->filer = $this->makeUser('Juan', 'Receiving Clerk', $records);
        $this->memo = DocumentType::create(['type_name' => 'Memo', 'arta_processing_days' => 3, 'is_active' => true]);
    }

    private function makeUser(string $firstName, string $roleName, Department $department): User
    {
        $role = Role::firstOrCreate(['role_name' => $roleName], ['position' => $roleName]);

        return User::forceCreate([
            'first_name' => $firstName, 'last_name' => 'Tester', 'email' => strtolower($firstName) . '@example.test',
            'password' => Hash::make('password'), 'role_id' => $role->role_id, 'department_id' => $department->department_id, 'is_active' => true,
        ]);
    }

    private function document(string $status, Department $office, string $filed, string $due, ?string $completed = null): Document
    {
        static $sequence = 0;
        $sequence++;

        return Document::forceCreate([
            'reference_number' => sprintf('DOC-2026-%04d', $sequence), 'tracking_number' => sprintf('RS-2026-%04d', $sequence),
            'title' => "Document {$sequence}", 'submitted_by' => $this->filer->id, 'department_id' => $office->department_id,
            'type_id' => $this->memo->type_id, 'classification' => 'normal', 'status' => $status, 'current_step_index' => 1,
            'total_steps' => 3, 'current_holder_id' => $this->filer->id, 'current_holder_department_id' => $office->department_id,
            'date_filed' => $filed, 'created_at' => "{$filed} 01:00:00", 'arta_due_date' => $due, 'completed_at' => $completed,
        ]);
    }

    private function figures(string $query = ''): array
    {
        return $this->actingAs($this->admin)->get("/admin/reports{$query}")->assertOk()->viewData('page')['props']['figures'];
    }

    public function test_the_figures_are_counted_not_estimated(): void
    {
        // Dec 4 (Friday) and Dec 8 (Tuesday) are holidays: not working days
        Holiday::create(['date' => '2026-12-04', 'name' => 'Office holiday', 'type' => 'special', 'year' => 2026]);
        Holiday::firstOrCreate(['date' => '2026-12-08'], ['name' => 'Feast of the Immaculate Conception', 'type' => 'special', 'year' => 2026]);

        // Filed Tue Dec 1, finished Thu Dec 3: 2 working days of the 3 allowed (due Mon Dec 7, past the holiday and weekend)
        $this->document('completed', $this->engineering, '2026-12-01', '2026-12-07', '2026-12-03 07:00:00');
        // Filed Wed Dec 2, due Thu Dec 3, finished Wed Dec 9: 3 working days (Dec 3, 7, 9) of 1 allowed — late
        $this->document('completed', $this->engineering, '2026-12-02', '2026-12-03', '2026-12-09 07:00:00');
        // Open past its deadline, held by the budget office
        $overdue = $this->document('Accepted', $this->budget, '2026-12-03', '2026-12-09');
        // Open, due tomorrow
        $dueSoon = $this->document('Accepted', $this->engineering, '2026-12-10', '2026-12-12');
        // Returned, due next week
        $this->document('Returned', $this->budget, '2026-12-10', '2026-12-18');

        $figures = $this->figures('?from=2026-12-01&to=2026-12-11');
        $t = $figures['totals'];

        $this->assertSame([5, 2, 2, 1, 0], [$t['documents'], $t['completed'], $t['in_progress'], $t['returned'], $t['vetoed']]);
        $this->assertSame([5, 3, 2, 1, 1, 1], [$t['with_deadline'], $t['on_time'], $t['late'], $t['finished_late'], $t['overdue'], $t['due_soon']]);
        $this->assertEquals(60.0, $t['on_time_rate']);
        $this->assertSame(2, $t['timed_complete']);
        $this->assertEquals(2.5, $t['avg_days_taken']);   // (2 + 3) / 2
        $this->assertEquals(2.0, $t['avg_days_allowed']); // (3 + 1) / 2

        $this->assertSame([
            '5 documents filed Dec 1 – Dec 11, 2026: 2 completed, 2 in progress, 1 returned, 0 vetoed.',
            'On time against the ARTA deadline: 3 of 5 documents (60%); 1 finished late, 1 still open past it.',
            'Completed documents took 2.5 working days on average from filing to completion (2 documents), against 2 allowed.',
            'Most filings: Thu, Dec 10, 2026, with 2 documents.',
            'City Budget Office holds the most overdue documents (1).',
        ], $figures['findings']);

        $this->assertSame(['from' => '2026-12-01', 'to' => '2026-12-11', 'filtered' => true, 'label' => 'Dec 1 – Dec 11, 2026'], $figures['period']);

        // The status breakdown adds up to every document
        $this->assertSame(['completed' => 2, 'in_progress' => 2, 'returned' => 1, 'vetoed' => 0], array_column($figures['status'], 'count', 'key'));
        $this->assertEquals([40.0, 40.0, 20.0, 0.0], array_column($figures['status'], 'percent'));

        // Day by day, every day listed, adding up to the documents counted
        $this->assertSame('day', $figures['filings']['unit']);
        $this->assertCount(11, $figures['filings']['rows']);
        $this->assertSame(5, array_sum(array_column($figures['filings']['rows'], 'count')));
        $this->assertSame(['start' => '2026-12-10', 'label' => 'Dec 10', 'full' => 'Thu, Dec 10, 2026', 'count' => 2], $figures['filings']['rows'][9]);

        // Offices: the one holding an overdue document first
        [$first, $second] = $figures['offices'];
        $this->assertSame(['CBO', 2, 0, 2, null, null, 2, 1, 'delayed'], [$first['code'], $first['filed'], $first['completed'], $first['open'], $first['avg_days_taken'], $first['avg_days_allowed'], $first['holding'], $first['holding_overdue'], $first['status']]);
        $this->assertSame(['CEO', 3, 2, 'slow'], [$second['code'], $second['filed'], $second['completed'], $second['status']]);
        $this->assertEquals([2.5, 2.0], [$second['avg_days_taken'], $second['avg_days_allowed']]);

        // Rows carry the completion, deadline and overdue standing for the downloaded report
        $rows = collect($this->actingAs($this->admin)->get('/admin/reports')->viewData('page')['props']['documentList']['rows']);
        $this->assertSame(['completed_at' => null, 'due_date' => '2026-12-09', 'overdue' => true], \Illuminate\Support\Arr::only($rows->firstWhere('id', $overdue->document_id), ['completed_at', 'due_date', 'overdue']));
        $this->assertFalse($rows->firstWhere('id', $dueSoon->document_id)['overdue']);
    }

    public function test_nothing_completed_gives_no_averages_and_longer_periods_count_by_week_or_month(): void
    {
        $this->document('Accepted', $this->engineering, '2026-10-01', '2026-10-06');
        $this->document('Accepted', $this->engineering, '2026-12-07', '2026-12-10');

        // Without dates: from the first filing to today, week by week (Oct 1 – Dec 11 is 72 days)
        $figures = $this->figures();
        $this->assertSame(['2026-10-01', '2026-12-11', false], [$figures['period']['from'], $figures['period']['to'], $figures['period']['filtered']]);
        $this->assertSame('week', $figures['filings']['unit']);
        $weeks = $figures['filings']['rows'];
        // Weeks start on Monday; the first is clipped to the period
        $this->assertSame(['2026-09-28', 'Oct 1 – Oct 4, 2026', 1], [$weeks[0]['start'], $weeks[0]['full'], $weeks[0]['count']]);
        $this->assertSame(['2026-12-07', 'Dec 7 – Dec 11, 2026', 1], [end($weeks)['start'], end($weeks)['full'], end($weeks)['count']]);
        $this->assertSame(2, array_sum(array_column($weeks, 'count')));

        // No completed documents: no average days, never a default
        $this->assertNull($figures['totals']['avg_days_taken']);
        $this->assertNull($figures['totals']['avg_days_allowed']);
        $this->assertNull($figures['offices'][0]['avg_days_taken']);

        // More than half a year: month by month
        $months = $this->figures('?from=2026-01-15')['filings'];
        $this->assertSame('month', $months['unit']);
        $this->assertSame(['Jan 2026', 'December 2026'], [$months['rows'][0]['label'], end($months['rows'])['full']]);
        $this->assertCount(12, $months['rows']);

        // No documents at all: zero counts and no rate
        $empty = $this->figures('?from=2026-12-11');
        $this->assertSame(0, $empty['totals']['documents']);
        $this->assertNull($empty['totals']['on_time_rate']);
        $this->assertEquals([0.0, 0.0, 0.0, 0.0], array_column($empty['status'], 'percent'));
    }

    public function test_the_dashboard_shows_the_same_figures(): void
    {
        $this->document('completed', $this->engineering, '2026-12-01', '2026-12-04', '2026-12-02 07:00:00');

        $dashboard = $this->actingAs($this->admin)->get('/admin?from=2026-12-01')->assertOk()->viewData('page')['props'];
        $this->assertSame($this->figures('?from=2026-12-01'), $dashboard['figures']);
        $this->assertCount(1, $dashboard['documentList']['rows']);
    }
}
