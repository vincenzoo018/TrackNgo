<?php

namespace Tests\Feature;

use App\Models\AuditTrail;
use App\Models\Department;
use App\Models\Document;
use App\Models\DocumentType;
use App\Models\Role;
use App\Models\RoutingSlip;
use App\Models\User;
use App\Services\Document\DocumentRoute;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Http\UploadedFile;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Facades\Storage;
use Inertia\Testing\AssertableInertia as Assert;
use Tests\TestCase;

/**
 * Paper-only documents: a routing slip created for a thick original that is not uploaded. Each stop scans the QR in
 * the app to receive the paper, then forwards / returns / completes it with remarks.
 */
class PaperRoutingSlipTest extends TestCase
{
    use RefreshDatabase;

    private User $clerk;
    private User $mayor;
    private User $engineer;
    private User $engineerStaff;
    private User $budget;
    private User $healthHead;
    private DocumentType $type;
    private string $barangay;

    protected function setUp(): void
    {
        parent::setUp();
        Storage::fake('local');
        $this->withoutVite();
        $this->withoutDefer();

        $records = Department::create(['department_name' => 'Records Office', 'code' => 'REC', 'is_active' => true]);
        $mayorOffice = Department::create(['department_name' => 'Office of the City Mayor', 'code' => 'OCM', 'is_active' => true]);
        $engineering = Department::create(['department_name' => "City Engineer's Office", 'code' => 'CEO', 'is_active' => true]);
        $budgetOffice = Department::create(['department_name' => 'City Budget Office', 'code' => 'CBO', 'is_active' => true]);
        $health = Department::create(['department_name' => 'City Health Office', 'code' => 'CHO', 'is_active' => true]);

        $this->clerk = $this->makeUser('Juan', 'Receiving Clerk', $records);
        $this->mayor = $this->makeUser('Michelle', 'Mayor', $mayorOffice);
        $this->engineer = $this->makeUser('Ricardo', 'Department Head', $engineering);
        $this->engineerStaff = $this->makeUser('Lito', 'HR', $engineering);
        $this->budget = $this->makeUser('Bea', 'Department Head', $budgetOffice);
        $this->healthHead = $this->makeUser('Elena', 'Department Head', $health);
        $this->type = DocumentType::create(['type_name' => 'Permit', 'arta_processing_days' => 5, 'is_active' => true]);

        $province = DB::table('ph_provinces')->where('name', 'Davao Oriental')->first();
        if (!$province) {
            DB::table('ph_provinces')->insert(['code' => '112500000', 'name' => 'Davao Oriental']);
            DB::table('ph_cities')->insert(['code' => '112505000', 'name' => 'City of Mati', 'province_code' => '112500000', 'is_city' => true]);
            DB::table('ph_barangays')->insert(['code' => '1125050001', 'name' => 'Central', 'city_code' => '112505000']);
            $province = DB::table('ph_provinces')->where('name', 'Davao Oriental')->first();
        }
        $city = DB::table('ph_cities')->where('province_code', $province->code)->where('name', 'City of Mati')->first();
        $this->barangay = DB::table('ph_barangays')->where('city_code', $city->code)->value('name');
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
            'mobile_number' => null,
            'is_active'     => true,
        ]);
    }

    private function stop(User $user, bool $signs = true): array
    {
        return ['user_id' => $user->id, 'signs' => $signs];
    }

    private function createInternalPaper(User $sender, array $route, array $overrides = []): \Illuminate\Testing\TestResponse
    {
        return $this->actingAs($sender)->post('/documents', array_merge([
            'is_physical'    => true,
            'paper_contents' => '2 folders, about 250 pages',
            'title'          => 'Infrastructure Bid Documents',
            'type_id'        => $this->type->type_id,
            'department_id'  => $sender->department_id,
            'classification' => 'normal',
            'route'          => $route,
        ], $overrides));
    }

    private function latest(): Document
    {
        return Document::latest('document_id')->firstOrFail();
    }

    private function receive(User $user, Document $doc): \Illuminate\Testing\TestResponse
    {
        return $this->actingAs($user)->postJson("/documents/{$doc->document_id}/paper-receive");
    }

    private function lookup(User $user, Document $doc): array
    {
        return $this->actingAs($user)
            ->getJson('/api/paper/lookup?code=' . urlencode("http://192.168.1.5:8000/track?tn={$doc->tracking_number}"))
            ->assertOk()
            ->json('document');
    }

    private function labels(Document $doc): array
    {
        return collect(app(DocumentRoute::class)->steps($doc->refresh()))
            ->map(fn ($s) => "{$s['label']}:{$s['actor']}:{$s['status']}" . ($s['detail'] ? ":{$s['detail']}" : ''))
            ->all();
    }

    public function test_a_paper_only_routing_slip_is_created_without_a_file_and_waits_for_a_scan(): void
    {
        // "signs" is ignored: paper is signed by hand on the printed slip
        $this->createInternalPaper($this->healthHead, [$this->stop($this->engineer), $this->stop($this->budget)])
            ->assertSessionHasNoErrors();
        $doc = $this->latest();

        $this->assertTrue($doc->is_physical);
        $this->assertTrue($doc->route_based);
        $this->assertFalse($doc->requires_signature);
        $this->assertNull($doc->attachment_path);
        $this->assertNull($doc->paper_received_at);
        $this->assertSame('2 folders, about 250 pages', $doc->paper_contents);
        $this->assertSame([$this->engineer->id, 'Sent'], [$doc->current_holder_id, $doc->status]);
        $this->assertNotNull($doc->tracking_number);
        $this->assertNotNull($doc->arta_due_date); // same deadline rules as uploads
        $this->assertSame(0, $doc->signatories()->count());
        $this->assertSame([false, false], $doc->routeStops->pluck('signs')->all());
        $this->assertContains('Review:Ricardo Tester:current:Paper on the way · awaiting scan', $this->labels($doc));
    }

    public function test_creation_rules(): void
    {
        $this->createInternalPaper($this->healthHead, [$this->stop($this->engineer)], ['paper_contents' => ''])
            ->assertSessionHasErrors('paper_contents');
        $this->createInternalPaper($this->healthHead, [])->assertSessionHasErrors('route');
        // The creator hands the paper over; they are never a stop on its route
        $this->createInternalPaper($this->healthHead, [$this->stop($this->healthHead), $this->stop($this->engineer)])
            ->assertSessionHasErrors('route');
        $this->createInternalPaper($this->healthHead, [$this->stop($this->engineer)], [
            'file' => UploadedFile::fake()->create('bid.pdf', 20, 'application/pdf'),
        ])->assertSessionHasErrors('file');
        $this->assertSame(0, Document::count());
    }

    public function test_only_the_recipient_their_office_or_oic_can_receive_and_the_paper_must_be_in_hand_to_act(): void
    {
        $this->createInternalPaper($this->healthHead, [$this->stop($this->engineer), $this->stop($this->budget)]);
        $doc = $this->latest();

        // Receiving is by scanning, never the old Receive / Accept button
        $this->actingAs($this->engineer)->post("/documents/{$doc->document_id}/accept")->assertSessionHasErrors('paper');
        // Nothing can be done before the paper is scanned in
        $this->actingAs($this->engineer)->post("/documents/{$doc->document_id}/approve-next")->assertSessionHasErrors('paper');

        $outsider = $this->lookup($this->mayor, $doc);
        $this->assertFalse($outsider['can_receive']);
        $this->assertStringContainsString('addressed to Ricardo Tester', $outsider['message']);
        $this->receive($this->mayor, $doc)->assertStatus(422);

        $mine = $this->lookup($this->engineer, $doc);
        $this->assertTrue($mine['can_receive']);
        $this->assertTrue($mine['is_physical']);

        $this->receive($this->engineer, $doc)->assertOk();
        $doc->refresh();
        $this->assertNotNull($doc->paper_received_at);
        $this->assertSame([$this->engineer->id, $this->engineer->id, 'Received'], [$doc->paper_received_by, $doc->current_holder_id, $doc->status]);
        $slip = RoutingSlip::where('document_id', $doc->document_id)->orderByDesc('slip_id')->first();
        $this->assertSame($this->engineer->id, $slip->received_by);
        $this->assertNotNull($slip->received_at);
        $this->assertTrue(AuditTrail::where('document_id', $doc->document_id)->where('action', 'Received')->exists());

        // A second scan is refused
        $this->receive($this->engineer, $doc)->assertStatus(422);
    }

    public function test_an_office_mate_receives_for_the_holder(): void
    {
        $this->createInternalPaper($this->healthHead, [$this->stop($this->engineer), $this->stop($this->budget)]);
        $doc = $this->latest();

        $lookup = $this->lookup($this->engineerStaff, $doc);
        $this->assertTrue($lookup['can_receive']);
        $this->assertSame('You receive it for Ricardo Tester.', $lookup['receive_note']);

        $this->receive($this->engineerStaff, $doc)->assertOk();
        $doc->refresh();
        // The person on the route still holds it; the office-mate is recorded as the receiver
        $this->assertSame([$this->engineer->id, $this->engineerStaff->id], [$doc->current_holder_id, $doc->paper_received_by]);
        $this->assertContains('Review:Ricardo Tester:current:Paper received by Lito Tester', $this->labels($doc));
    }

    public function test_forward_with_remarks_then_complete_at_the_last_stop(): void
    {
        $this->createInternalPaper($this->healthHead, [$this->stop($this->engineer), $this->stop($this->budget)]);
        $doc = $this->latest();

        $this->receive($this->engineer, $doc)->assertOk();
        $this->actingAs($this->engineer)->post("/documents/{$doc->document_id}/approve-next", ['remarks' => 'Checked page count, all 250 pages present'])
            ->assertSessionHasNoErrors();
        $doc->refresh();
        $this->assertSame([$this->budget->id, 'Sent'], [$doc->current_holder_id, $doc->status]);
        $this->assertNull($doc->paper_received_at); // on its way: the Budget Office scans it in
        $slip = RoutingSlip::where('document_id', $doc->document_id)->orderByDesc('slip_id')->first();
        $this->assertStringContainsString('Checked page count, all 250 pages present', $slip->instruction);
        $this->assertTrue(AuditTrail::where('document_id', $doc->document_id)->where('action', 'Forward')
            ->where('description', 'like', '%Checked page count%')->exists());

        // Incoming for the Budget Office before they scan it
        $this->actingAs($this->budget)->get('/department-head/routing-slips')
            ->assertInertia(fn (Assert $page) => $page
                ->component('routing-slips/Index')
                ->has('incomingPaper', 1)
                ->where('incomingPaper.0.document_id', $doc->document_id)
                ->where('incomingPaper.0.from_name', 'Ricardo Tester'));

        $this->receive($this->budget, $doc)->assertOk();
        $this->actingAs($this->budget)->get('/department-head/routing-slips')
            ->assertInertia(fn (Assert $page) => $page->has('incomingPaper', 0));

        $this->actingAs($this->budget)->post("/documents/{$doc->document_id}/approve-next", ['remarks' => 'Done'])->assertSessionHasNoErrors();
        $doc->refresh();
        $this->assertSame('completed', $doc->status);
        $this->assertSame([
            'Submitted:Elena Tester:done',
            'Forwarded:Ricardo Tester:done',
            'Forwarded:Bea Tester:done',
            'Completed:Elena Tester:done',
        ], $this->labels($doc));
    }

    public function test_the_next_person_may_scan_it_in_when_the_holder_forgot_to_forward(): void
    {
        $this->createInternalPaper($this->healthHead, [$this->stop($this->engineer), $this->stop($this->budget), $this->stop($this->mayor)]);
        $doc = $this->latest();
        $this->receive($this->engineer, $doc)->assertOk();

        // Handed to the Budget Office without tapping Forward
        $lookup = $this->lookup($this->budget, $doc);
        $this->assertTrue($lookup['can_receive']);
        $this->assertStringContainsString('has not tapped Forward', $lookup['receive_note']);
        // Two stops ahead is still refused
        $this->assertFalse($this->lookup($this->mayor, $doc)['can_receive']);

        $this->receive($this->budget, $doc)->assertOk();
        $doc->refresh();
        $this->assertSame([$this->budget->id, $this->budget->id, 'Received'], [$doc->current_holder_id, $doc->paper_received_by, $doc->status]);
        $this->assertTrue($doc->routeStops()->where('user_id', $this->engineer->id)->value('unconfirmed'));
        $this->assertContains('Forwarded:Ricardo Tester:done:Not confirmed · closed by the next scan', $this->labels($doc));
    }

    public function test_return_goes_back_to_the_creator_who_scans_it_and_resends_it_along_the_route(): void
    {
        $this->createInternalPaper($this->healthHead, [$this->stop($this->engineer), $this->stop($this->budget)]);
        $doc = $this->latest();
        $this->receive($this->engineer, $doc)->assertOk();
        $this->actingAs($this->engineer)->post("/documents/{$doc->document_id}/approve-next")->assertSessionHasNoErrors();
        $this->receive($this->budget, $doc)->assertOk();

        $this->actingAs($this->budget)->post("/documents/{$doc->document_id}/return", ['reason' => 'Page 14 is unsigned', 'return_type' => 'content'])->assertSessionHasNoErrors();
        $doc->refresh();
        $this->assertSame(['Returned', $this->healthHead->id], [$doc->status, $doc->current_holder_id]);
        $this->assertNull($doc->paper_received_at);
        $this->assertSame('Correction:Elena Tester:current:Returned by Bea Tester · paper on the way back', $this->labels($doc)[0]);

        // Not resent before the paper is back with the creator
        $this->actingAs($this->healthHead)->post("/documents/{$doc->document_id}/resubmit", ['mode' => 'paper'])->assertSessionHasErrors('paper');
        // Nobody else on the route may take it in while it is returned
        $this->assertFalse($this->lookup($this->engineer, $doc)['can_receive']);

        $this->receive($this->healthHead, $doc)->assertOk();
        $this->assertSame('Returned', $doc->refresh()->status);
        $this->actingAs($this->healthHead)->post("/documents/{$doc->document_id}/resubmit", ['mode' => 'paper', 'note' => 'Signed page 14'])
            ->assertSessionHasNoErrors();
        $doc->refresh();
        // Back along the route from the first person, who checks it again
        $this->assertSame([$this->engineer->id, 'Sent'], [$doc->current_holder_id, $doc->status]);
        $this->assertNull($doc->paper_received_at);
        $this->assertSame('v1.0', $doc->version ?: 'v1.0');
        $this->assertContains('Re-check:Ricardo Tester:current:Corrected paper on the way · awaiting scan', $this->labels($doc));
    }

    public function test_external_paper_ends_with_receiving_who_scans_it_and_releases_it(): void
    {
        $this->actingAs($this->clerk)->post('/documents', [
            'is_physical'    => true,
            'paper_contents' => '1 box of building plans',
            'title'          => 'Building Permit Plans',
            'type_id'        => $this->type->type_id,
            'department_id'  => $this->clerk->department_id,
            'classification' => 'normal',
            'route'          => [$this->stop($this->engineer)],
            'client'         => [
                'client_type' => 'Citizen', 'first_name' => 'Ana', 'last_name' => 'Reyes',
                'barangay' => $this->barangay, 'city_municipality' => 'City of Mati', 'province' => 'Davao Oriental',
                'contact_number' => '09175550123', 'email' => 'ana.reyes@example.test', 'receipt_mode' => 'Walk-in', 'purpose' => 'Building permit',
            ],
        ])->assertSessionHasNoErrors();
        $doc = $this->latest();
        $this->assertFalse($doc->is_internal);
        $this->assertTrue($doc->is_physical);

        $this->receive($this->engineer, $doc)->assertOk();
        $this->actingAs($this->engineer)->post("/documents/{$doc->document_id}/approve-next", ['remarks' => 'Plans approved'])->assertSessionHasNoErrors();
        $doc->refresh();
        $this->assertSame(['approved', $this->clerk->id], [$doc->status, $doc->current_holder_id]);
        $this->assertNull($doc->paper_received_at);

        // Release only once the paper is back at Receiving
        $this->actingAs($this->clerk)->post("/documents/{$doc->document_id}/release")->assertSessionHasErrors('paper');
        $this->receive($this->clerk, $doc)->assertOk();
        $this->actingAs($this->clerk)->post("/documents/{$doc->document_id}/release", ['remarks' => 'Released to Ana Reyes'])->assertSessionHasNoErrors();
        $this->assertSame('completed', $doc->refresh()->status);
    }

    public function test_the_printable_slip_is_only_for_the_people_handling_it(): void
    {
        $this->createInternalPaper($this->healthHead, [$this->stop($this->engineer)], ['classification' => 'Confidential']);
        $doc = $this->latest();

        $this->actingAs($this->healthHead)->get("/documents/{$doc->document_id}/routing-slip/print")
            ->assertOk()
            ->assertInertia(fn (Assert $page) => $page
                ->component('routing-slips/Print')
                ->where('slip.paper_contents', '2 folders, about 250 pages')
                ->has('slip.route', 1));
        $this->actingAs($this->budget)->get("/documents/{$doc->document_id}/routing-slip/print")->assertForbidden();
    }

    public function test_a_scanned_upload_or_unknown_code_is_reported_plainly(): void
    {
        $this->actingAs($this->engineer)->getJson('/api/paper/lookup?code=' . urlencode('https://example.com/not-ours'))->assertNotFound();
        $this->actingAs($this->engineer)->getJson('/api/paper/lookup?code=RS-1999-9999')->assertNotFound();
    }
}
