<?php

namespace Tests\Feature;

use App\Models\AuditTrail;
use App\Models\Department;
use App\Models\DigitalSignature;
use App\Models\Document;
use App\Models\DocumentType;
use App\Models\Role;
use App\Models\SystemNotification;
use App\Models\User;
use App\Services\Document\DocumentRoute;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Http\UploadedFile;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Facades\Storage;
use Tests\TestCase;

/**
 * Admin → Roles (custom roles on top of the built-in ones, limited to ticked modules), the Mayor's desk (an Executive
 * Assistant signs at the Mayor's step "By authority of the City Mayor") and Reroute at the Mayor's step.
 */
class CustomRolesAndMayorDeskTest extends TestCase
{
    use RefreshDatabase;

    private const SIGNATURE_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

    private User $admin;
    private User $hr;
    private User $mayor;
    private User $assistant;
    private User $engineer;
    private User $health;
    private User $budget;
    private Role $assistantRole;
    private Role $headRole;
    private Department $mayorOffice;
    private Department $engineering;
    private DocumentType $permit;

    protected function setUp(): void
    {
        parent::setUp();
        Storage::fake('local');
        $this->withoutVite();
        $this->withoutDefer();

        $records = Department::create(['department_name' => 'Records Office', 'code' => 'REC', 'is_active' => true]);
        $this->mayorOffice = Department::create(['department_name' => 'Office of the City Mayor', 'code' => 'OCM', 'is_active' => true]);
        $this->engineering = Department::create(['department_name' => "City Engineer's Office", 'code' => 'CEO', 'is_active' => true]);
        $healthOffice = Department::create(['department_name' => 'City Health Office', 'code' => 'CHO', 'is_active' => true]);
        $budgetOffice = Department::create(['department_name' => 'City Budget Office', 'code' => 'CBO', 'is_active' => true]);
        $hrOffice = Department::create(['department_name' => 'Human Resource Office', 'code' => 'CHRMO', 'is_active' => true]);

        $this->admin = $this->makeUser('Ada', 'Admin', $records);
        $this->hr = $this->makeUser('Hana', 'HR', $hrOffice);
        $this->mayor = $this->makeUser('Joel', 'Mayor', $this->mayorOffice);
        $this->engineer = $this->makeUser('Ricardo', 'Department Head', $this->engineering);
        $this->health = $this->makeUser('Elena', 'Department Head', $healthOffice);
        $this->budget = $this->makeUser('Bea', 'Department Head', $budgetOffice);
        $this->headRole = Role::where('role_name', 'Department Head')->firstOrFail();

        $mayorRole = Role::where('role_name', 'Mayor')->firstOrFail();
        $this->assistantRole = Role::create([
            'role_name' => 'Executive Assistant', 'position' => 'Executive Assistant', 'base_role_id' => $mayorRole->role_id,
            'modules'   => ['documents', 'routing-slips', 'qr', 'audit-trail', 'reports', 'archived'],
        ]);
        $this->assistant = $this->makeUser('Jim', 'Mayor', $this->mayorOffice, ['custom_role_id' => $this->assistantRole->role_id]);

        $this->permit = DocumentType::create(['type_name' => 'Permit', 'arta_processing_days' => 5, 'service_category' => 'simple', 'is_active' => true]);
    }

    private function makeUser(string $firstName, string $roleName, Department $department, array $extra = []): User
    {
        $role = Role::firstOrCreate(['role_name' => $roleName], ['position' => $roleName]);

        return User::forceCreate($extra + [
            'first_name'    => $firstName,
            'last_name'     => 'Tester',
            'email'         => strtolower($firstName) . '@example.test',
            'password'      => Hash::make('password'),
            'role_id'       => $role->role_id,
            'department_id' => $department->department_id,
            'is_active'     => true,
            'signature'     => self::SIGNATURE_PNG,
        ]);
    }

    /** $sender files an internal document routed through $route (user => signs) */
    private function file(User $sender, array $route, ?DocumentType $type = null): Document
    {
        $this->actingAs($sender)->post('/documents', [
            'title'          => 'Budget Realignment Memo',
            'type_id'        => ($type ?? $this->permit)->type_id,
            'department_id'  => $sender->department_id,
            'file'           => UploadedFile::fake()->create('memo.pdf', 20, 'application/pdf'),
            'classification' => 'normal',
            'route'          => array_map(fn (array $stop) => ['user_id' => $stop[0]->id, 'signs' => $stop[1]], $route),
        ])->assertSessionHasNoErrors();

        return Document::latest('document_id')->firstOrFail();
    }

    private function approve(User $user, Document $doc): void
    {
        $this->actingAs($user)->post("/documents/{$doc->document_id}/accept")->assertSessionHasNoErrors();
        $this->post("/documents/{$doc->document_id}/approve-next")->assertSessionHasNoErrors();
    }

    private function labels(Document $doc): array
    {
        return collect(app(DocumentRoute::class)->steps($doc->refresh()))->map(fn ($s) => "{$s['label']}:{$s['actor']}:{$s['status']}")->all();
    }

    // ── Admin → Roles ────────────────────────────────────────────────────────────────────────────────

    public function test_only_the_admin_manages_roles_and_a_custom_role_takes_the_modules_of_its_type(): void
    {
        // Anyone else is sent back to their own dashboard
        $this->actingAs($this->hr)->get('/admin/roles')->assertRedirect('/hr');
        $this->actingAs($this->hr)->post('/admin/roles', ['name' => 'Secretary', 'base_role' => 'Department Head', 'modules' => ['documents']]);
        $this->assertFalse(Role::where('role_name', 'Secretary')->exists());

        $rows = collect($this->actingAs($this->admin)->get('/admin/roles')->assertOk()->viewData('page')['props']['roles']);
        $this->assertSame(['Executive Assistant', 1], [$rows->first()['name'], $rows->first()['accounts']]); // custom roles first
        $this->assertSame(1, $rows->firstWhere('name', 'Mayor')['accounts']); // the assistant is not counted as a Mayor

        // Modules belong to the chosen type; names are unique whatever the case
        $this->post('/admin/roles', ['name' => 'Secretary', 'base_role' => 'Department Head', 'modules' => ['employees']])->assertSessionHasErrors('modules');
        $this->post('/admin/roles', ['name' => 'executive assistant', 'base_role' => 'Mayor', 'modules' => ['documents']])->assertSessionHasErrors('name');
        $this->post('/admin/roles', ['name' => 'Secretary', 'base_role' => 'Admin', 'modules' => ['documents']])->assertSessionHasErrors('base_role');

        $this->post('/admin/roles', ['name' => '  Secretary ', 'base_role' => 'Department Head', 'modules' => ['reports', 'documents']])->assertSessionHasNoErrors();
        $secretary = Role::where('role_name', 'Secretary')->sole();
        $this->assertSame([$this->headRole->role_id, ['documents', 'reports']], [$secretary->base_role_id, $secretary->modules]); // menu order
        $this->assertTrue(AuditTrail::where('action', 'Create Role')->exists());

        // Built-in roles stay as they are
        $this->put("/admin/roles/{$this->headRole->role_id}", ['name' => 'Head', 'base_role' => 'Department Head', 'modules' => ['documents']])->assertForbidden();
        $this->delete("/admin/roles/{$this->headRole->role_id}")->assertForbidden();

        // A role in use keeps its type and is not deleted
        $this->put("/admin/roles/{$this->assistantRole->role_id}", ['name' => 'Executive Assistant', 'base_role' => 'Department Head', 'modules' => ['documents']])
            ->assertSessionHasErrors('base_role');
        $this->delete("/admin/roles/{$this->assistantRole->role_id}")->assertSessionHas('error');
        $this->assertNotNull($this->assistantRole->fresh());

        $this->put("/admin/roles/{$secretary->role_id}", ['name' => 'Office Secretary', 'base_role' => 'Department Head', 'modules' => ['documents', 'routing-slips']])
            ->assertSessionHasNoErrors();
        $this->assertSame(['Office Secretary', ['documents', 'routing-slips']], [$secretary->fresh()->role_name, $secretary->fresh()->modules]);
        $this->delete("/admin/roles/{$secretary->role_id}")->assertSessionHas('success');
        $this->assertNull($secretary->fresh());
    }

    public function test_hr_gives_custom_employee_roles_but_never_hr_type_ones(): void
    {
        $secretary = Role::create(['role_name' => 'Secretary', 'position' => 'Secretary', 'base_role_id' => $this->headRole->role_id, 'modules' => ['documents']]);
        $hrRole = Role::where('role_name', 'HR')->firstOrFail();
        $hrClerk = Role::create(['role_name' => 'HR Assistant', 'position' => 'HR Assistant', 'base_role_id' => $hrRole->role_id, 'modules' => ['employees']]);

        $offered = array_column($this->actingAs($this->hr)->get('/hr/employees/create')->viewData('page')['props']['dbRoles'], 'role_name');
        $this->assertContains('Secretary', $offered);
        $this->assertNotContains('HR Assistant', $offered);

        $payload = fn (array $overrides) => $this->withVerifiedContacts($this->hr, $overrides + [
            'first_name' => 'Nina', 'last_name' => 'Cruz', 'email' => 'nina@example.test', 'password' => 'password123',
            'department_id' => $this->engineering->department_id, 'mobile_number' => '09171112222', 'signature' => self::SIGNATURE_PNG,
            'document_pin' => '246810', 'document_pin_confirmation' => '246810',
        ]);
        $this->post('/hr/employees', $payload(['role_id' => $hrClerk->role_id]))->assertSessionHasErrors('role_id');
        $this->post('/hr/employees', $payload(['role_id' => $secretary->role_id]))->assertSessionHasNoErrors();

        // The account works as a Department Head, under the name Secretary
        $nina = User::where('email', 'nina@example.test')->sole();
        $this->assertSame([$this->headRole->role_id, $secretary->role_id], [$nina->role_id, $nina->custom_role_id]);
        $this->assertSame(['Secretary', $secretary->role_id], [$nina->role_label, $nina->role_choice]);
        $this->assertFalse($nina->isOfficial('Department Head'));
    }

    public function test_a_custom_role_opens_only_its_ticked_modules(): void
    {
        $secretary = Role::create(['role_name' => 'Secretary', 'position' => 'Secretary', 'base_role_id' => $this->headRole->role_id, 'modules' => ['documents', 'reports']]);
        $nina = $this->makeUser('Nina', 'Department Head', $this->engineering, ['custom_role_id' => $secretary->role_id]);

        $this->actingAs($nina)->get('/department-head')->assertOk(); // the Dashboard is always there
        $this->actingAs($nina)->get('/department-head/documents')->assertOk();
        $this->actingAs($nina)->get('/department-head/reports')->assertOk();
        $this->actingAs($nina)->get('/department-head/routing-slips')->assertRedirect('/department-head')->assertSessionHas('error');
        $this->actingAs($nina)->get('/department-head/audit-trail')->assertRedirect('/department-head');

        $shared = $this->actingAs($nina)->get('/department-head')->viewData('page')['props']['auth']['user'];
        $this->assertSame(['Secretary', ['documents', 'reports']], [$shared['role_label'], $shared['modules']]);

        // The built-in role is not limited
        $this->actingAs($this->engineer)->get('/department-head/routing-slips')->assertOk();
    }

    // ── The Mayor's desk ─────────────────────────────────────────────────────────────────────────────

    public function test_the_executive_assistant_signs_at_the_mayors_step_by_authority_of_the_city_mayor(): void
    {
        $doc = $this->file($this->health, [[$this->engineer, true], [$this->mayor, true]]);
        $this->approve($this->engineer, $doc);
        $doc->refresh();
        $this->assertSame($this->mayor->id, $doc->current_holder_id);

        // Both see it at the Mayor's step and are told so; a Mayor's-office document they take no part in is not listed
        $other = $this->file($this->health, [[$this->budget, false]]);
        $listed = collect($this->actingAs($this->assistant)->get('/mayor/documents')->viewData('page')['props']['dbDocuments'])->pluck('document_id');
        $this->assertContains($doc->document_id, $listed);
        $this->assertNotContains($other->document_id, $listed);
        $this->assertTrue(SystemNotification::where('document_id', $doc->document_id)->where('user_id', $this->assistant->id)->exists());
        $desk = $this->actingAs($this->assistant)->get("/mayor/documents/{$doc->document_id}")->assertOk()->viewData('page')['props']['dbDocument']['route_info']['desk'];
        $this->assertSame(['Joel Tester', true, false], [$desk['official'], $desk['you_assist'], $desk['mayor_only']]);
        // Nobody else on the desk's office acts on it
        $this->actingAs($this->engineer)->post("/documents/{$doc->document_id}/approve-next")->assertForbidden();

        $this->approve($this->assistant, $doc);
        $doc->refresh();
        $this->assertSame('completed', $doc->status);
        $signature = DigitalSignature::where('document_id', $doc->document_id)->where('signed_by_user_id', $this->assistant->id)->sole();
        $this->assertSame('By authority of the City Mayor', $signature->capacity);
        $this->assertFalse(DigitalSignature::where('document_id', $doc->document_id)->where('signed_by_user_id', $this->mayor->id)->exists());
        // The step stays the Mayor's; it says who signed it for the Mayor
        $this->assertSame('Signed:Joel Tester:done', $this->labels($doc)[2]);
        $this->assertSame('Signed by Jim Tester (Executive Assistant, by authority of the City Mayor)', app(DocumentRoute::class)->steps($doc)[2]['acting']);
        $this->assertTrue(AuditTrail::where('document_id', $doc->document_id)->where('user_id', $this->assistant->id)->where('user_role', 'Executive Assistant')->exists());
    }

    public function test_an_ordinance_and_a_veto_stay_with_the_mayor(): void
    {
        $ordinance = DocumentType::create(['type_name' => 'Ordinance', 'arta_processing_days' => 10, 'service_category' => 'legislative', 'is_active' => true]);
        $doc = $this->file($this->health, [[$this->mayor, true]], $ordinance);

        $this->actingAs($this->assistant)->post("/documents/{$doc->document_id}/approve-next")->assertSessionHasErrors('route');
        $this->actingAs($this->assistant)->post("/documents/{$doc->document_id}/veto", ['reasons' => 'Conflicts with the Charter'])->assertSessionHasErrors();
        $this->assertSame([$this->mayor->id, null], [$doc->refresh()->current_holder_id, $doc->held_for_user_id]);
        $this->assertFalse(DigitalSignature::where('document_id', $doc->document_id)->exists());

        // The assistant may only pass it, here back to the Mayor's own hands
        $this->actingAs($this->assistant)->post("/documents/{$doc->document_id}/reroute", ['mode' => 'add', 'user_id' => $this->budget->id, 'signs' => true])
            ->assertSessionHasErrors('route');
        $this->approve($this->mayor, $doc);
        $this->assertTrue(DigitalSignature::where('document_id', $doc->document_id)->where('signed_by_user_id', $this->mayor->id)->exists());
    }

    // ── Reroute ──────────────────────────────────────────────────────────────────────────────────────

    public function test_the_mayor_signs_and_adds_the_executive_assistant_as_another_signer(): void
    {
        $doc = $this->file($this->health, [[$this->mayor, true], [$this->engineer, false]]);

        $this->actingAs($this->mayor)->post("/documents/{$doc->document_id}/reroute", [
            'mode' => 'add', 'user_id' => $this->assistant->id, 'signs' => true, 'remarks' => 'Please countersign',
        ])->assertSessionHasNoErrors()->assertSessionHas('success', 'Rerouted. It is now with Jim Tester.');

        $doc->refresh();
        $this->assertSame([$this->assistant->id, null], [$doc->current_holder_id, $doc->held_for_user_id]);
        $this->assertSame([
            'Submitted:Elena Tester:done',
            'Signed:Joel Tester:done',
            'Signature:Jim Tester:current',
            'Approval:Ricardo Tester:pending',
            'Completion:Elena Tester:pending',
        ], $this->labels($doc));
        $this->assertTrue(AuditTrail::where('document_id', $doc->document_id)->where('action', 'Route Changed')->exists());

        // The assistant signs on their own stop, then the route goes on as filed
        $this->approve($this->assistant, $doc);
        $this->assertNull(DigitalSignature::where('document_id', $doc->document_id)->where('signed_by_user_id', $this->assistant->id)->value('capacity'));
        $this->assertSame($this->engineer->id, $doc->refresh()->current_holder_id);
        $this->approve($this->engineer, $doc);
        $this->assertSame('completed', $doc->refresh()->status);
    }

    public function test_the_mayor_passes_the_step_to_the_assistant_or_to_another_official(): void
    {
        $doc = $this->file($this->health, [[$this->mayor, true]]);

        // To the assistant: still the Mayor's step, signed by authority of the City Mayor
        $this->actingAs($this->mayor)->post("/documents/{$doc->document_id}/reroute", ['mode' => 'pass', 'user_id' => $this->assistant->id, 'signs' => true])
            ->assertSessionHasNoErrors();
        $doc->refresh();
        $this->assertSame([$this->assistant->id, $this->mayor->id], [$doc->current_holder_id, $doc->held_for_user_id]);

        // The assistant passes it on to the Budget Officer, who takes the Mayor's place on the route
        $this->actingAs($this->assistant)->post("/documents/{$doc->document_id}/reroute", ['mode' => 'pass', 'user_id' => $this->mayor->id, 'signs' => true])
            ->assertSessionHasNoErrors();
        $this->assertSame([$this->mayor->id, null], [$doc->refresh()->current_holder_id, $doc->held_for_user_id]);
        $this->actingAs($this->mayor)->post("/documents/{$doc->document_id}/reroute", ['mode' => 'pass', 'user_id' => $this->budget->id, 'signs' => true])
            ->assertSessionHasNoErrors();
        $doc->refresh();
        $this->assertSame($this->budget->id, $doc->current_holder_id);
        $this->assertSame([$this->budget->id], $doc->signatories()->pluck('user_id')->map(fn ($id) => (int) $id)->all());
        $this->assertSame('Signature:Bea Tester:current', $this->labels($doc)[1]);
        // No longer on the desk: neither the Mayor nor the assistant acts on it now
        $this->actingAs($this->assistant)->post("/documents/{$doc->document_id}/reroute", ['mode' => 'pass', 'user_id' => $this->mayor->id, 'signs' => true])->assertForbidden();

        $this->approve($this->budget, $doc);
        $this->assertSame('completed', $doc->refresh()->status);
    }

    public function test_reroute_refuses_what_would_break_the_route(): void
    {
        $doc = $this->file($this->health, [[$this->mayor, true], [$this->engineer, true]]);
        $reroute = fn (User $actor, array $data) => $this->actingAs($actor)->post("/documents/{$doc->document_id}/reroute", $data + ['signs' => true]);

        // Not on the desk: someone else's document
        $reroute($this->engineer, ['mode' => 'add', 'user_id' => $this->budget->id])->assertForbidden();
        // Already further on the route, or already a signatory
        $reroute($this->mayor, ['mode' => 'add', 'user_id' => $this->engineer->id])->assertSessionHasErrors('user_id');
        $reroute($this->mayor, ['mode' => 'pass', 'user_id' => $this->engineer->id])->assertSessionHasErrors('user_id');
        // Nobody signs without a registered signature
        $this->budget->forceFill(['signature' => null])->save();
        $reroute($this->mayor, ['mode' => 'add', 'user_id' => $this->budget->id])->assertSessionHasErrors('user_id');
        // The Receiving Clerk, the Admin and CART are never on a route
        $reroute($this->mayor, ['mode' => 'add', 'user_id' => $this->admin->id, 'signs' => false])->assertSessionHasErrors('user_id');

        // The assistant does not add the Mayor after signing for the Mayor, nor pass it to whoever already has it
        $reroute($this->assistant, ['mode' => 'add', 'user_id' => $this->mayor->id, 'signs' => false])->assertSessionHasErrors('user_id');
        $reroute($this->assistant, ['mode' => 'pass', 'user_id' => $this->mayor->id])->assertSessionHasErrors('user_id');

        $this->assertSame($this->mayor->id, $doc->refresh()->current_holder_id);
        $this->assertSame(2, $doc->routeStops()->count());
    }

    public function test_the_assistant_opens_a_confidential_document_only_while_it_waits_at_the_mayors_step(): void
    {
        $this->actingAs($this->health)->post('/documents', [
            'title' => 'Personnel Case', 'type_id' => $this->permit->type_id, 'department_id' => $this->health->department_id,
            'file' => UploadedFile::fake()->create('case.pdf', 20, 'application/pdf'), 'classification' => 'confidential',
            'route' => [['user_id' => $this->engineer->id, 'signs' => false], ['user_id' => $this->mayor->id, 'signs' => true]],
        ])->assertSessionHasNoErrors();
        $doc = Document::latest('document_id')->firstOrFail();
        $confidentiality = fn () => app(\App\Services\Document\DocumentConfidentiality::class);

        // Still with the first reviewer: not the assistant's to open
        $this->assertFalse($confidentiality()->canViewContents($doc, $this->assistant));
        $this->approve($this->engineer, $doc);
        $this->app->forgetScopedInstances();
        $this->assertTrue($confidentiality()->canViewContents($doc->refresh(), $this->assistant));
        $this->assertSame('Personnel Case', $this->actingAs($this->assistant)->get("/mayor/documents/{$doc->document_id}")->viewData('page')['props']['dbDocument']['title']);
    }

    // ── Fixes from the review ────────────────────────────────────────────────────────────────────────

    public function test_an_ordinance_is_passed_only_within_the_mayors_desk(): void
    {
        $ordinance = DocumentType::create(['type_name' => 'Ordinance', 'arta_processing_days' => 10, 'service_category' => 'legislative', 'is_active' => true]);
        $doc = $this->file($this->health, [[$this->mayor, true]], $ordinance);

        // Nobody but the Mayor takes over the Mayor's step on an ordinance
        $this->actingAs($this->mayor)->post("/documents/{$doc->document_id}/reroute", ['mode' => 'pass', 'user_id' => $this->budget->id, 'signs' => true])
            ->assertSessionHasErrors('user_id');
        $this->assertSame([$this->mayor->id], $doc->routeStops()->pluck('user_id')->map(fn ($id) => (int) $id)->all());
        // Within the desk it may be passed
        $this->actingAs($this->mayor)->post("/documents/{$doc->document_id}/reroute", ['mode' => 'pass', 'user_id' => $this->assistant->id, 'signs' => true])
            ->assertSessionHasNoErrors();
        $this->actingAs($this->assistant)->post("/documents/{$doc->document_id}/reroute", ['mode' => 'pass', 'user_id' => $this->budget->id, 'signs' => false])
            ->assertSessionHasErrors('user_id');
        $this->assertSame([$this->assistant->id, $this->mayor->id], [$doc->refresh()->current_holder_id, $doc->held_for_user_id]);
    }

    public function test_a_failed_action_leaves_the_document_with_whoever_had_it(): void
    {
        $this->assistant->forceFill(['signature' => null])->save();
        $doc = $this->file($this->health, [[$this->mayor, true]]);

        // The assistant cannot sign without a registered signature: the document stays in the Mayor's hands
        $this->actingAs($this->assistant)->post("/documents/{$doc->document_id}/approve-next")->assertSessionHasErrors();
        $this->assertSame([$this->mayor->id, null], [$doc->refresh()->current_holder_id, $doc->held_for_user_id]);
        $this->assertFalse(DigitalSignature::where('document_id', $doc->document_id)->exists());
    }

    public function test_an_assistant_designated_acting_mayor_signs_ordinances_with_the_designation(): void
    {
        $ordinance = DocumentType::create(['type_name' => 'Ordinance', 'arta_processing_days' => 10, 'service_category' => 'legislative', 'is_active' => true]);
        $this->actingAs($this->admin)->post('/admin/oic', [
            'designating_user_id' => $this->mayor->id, 'designated_user_id' => $this->assistant->id, 'start_date' => now()->toDateString(),
            'end_date' => now()->addDays(5)->toDateString(), 'designation_order_number' => '21, s. 2026',
        ])->assertSessionHasNoErrors();
        $doc = $this->file($this->health, [[$this->mayor, true]], $ordinance);
        $this->assertSame([$this->assistant->id, $this->mayor->id], [$doc->refresh()->current_holder_id, $doc->held_for_user_id]);

        $this->approve($this->assistant, $doc);
        $this->assertSame('Acting Mayor per Designation Order No. 21, s. 2026',
            DigitalSignature::where('document_id', $doc->document_id)->where('signed_by_user_id', $this->assistant->id)->value('capacity'));
    }

    public function test_an_officer_in_charge_covers_the_officials_not_their_assistants(): void
    {
        $this->actingAs($this->admin)->post('/admin/oic', [
            'designating_user_id' => $this->assistant->id, 'designated_user_id' => $this->budget->id, 'start_date' => now()->toDateString(),
            'end_date' => now()->addDays(5)->toDateString(), 'designation_order_number' => '22, s. 2026',
        ])->assertSessionHasErrors('designating_user_id');
        $officials = collect($this->actingAs($this->admin)->get('/admin/oic')->viewData('page')['props']['officials'])->pluck('id');
        $this->assertContains($this->mayor->id, $officials);
        $this->assertNotContains($this->assistant->id, $officials);
    }

    public function test_restricted_custom_roles_cannot_use_unticked_modules_through_their_actions(): void
    {
        $hrRole = Role::where('role_name', 'HR')->firstOrFail();
        $leaveOnly = Role::create(['role_name' => 'Leave Clerk', 'position' => 'Leave Clerk', 'base_role_id' => $hrRole->role_id, 'modules' => ['leave']]);
        $clerk = $this->makeUser('Lina', 'HR', $this->engineering, ['custom_role_id' => $leaveOnly->role_id]);
        $this->actingAs($clerk)->put("/hr/users/{$this->engineer->id}", ['first_name' => 'Changed'])->assertForbidden();
        $this->actingAs($clerk)->post("/hr/users/{$this->engineer->id}/override-role", ['department_id' => $this->engineering->department_id])->assertForbidden();
        $this->actingAs($clerk)->get('/hr/employees')->assertRedirect('/hr');
        $this->assertSame('Ricardo', $this->engineer->refresh()->first_name);

        $cartRole = Role::firstOrCreate(['role_name' => 'CART'], ['position' => 'CART']);
        $reportsOnly = Role::create(['role_name' => 'Report Viewer', 'position' => 'Report Viewer', 'base_role_id' => $cartRole->role_id, 'modules' => ['reports']]);
        $viewer = $this->makeUser('Vic', 'CART', $this->engineering, ['custom_role_id' => $reportsOnly->role_id]);
        $doc = $this->file($this->health, [[$this->budget, false]]);
        $this->actingAs($viewer)->post("/cart/documents/{$doc->document_id}/follow-up", ['message' => 'Please act'])->assertForbidden();
        $this->actingAs($viewer)->post('/cart/escalations/1/resolve')->assertForbidden();
        $this->actingAs($viewer)->get('/cart/reports')->assertOk();
    }

    public function test_only_the_mayor_gets_the_ordinance_panel_and_assistants_comments_carry_their_role(): void
    {
        $this->assertArrayHasKey('pendingOrdinances', $this->actingAs($this->mayor)->get('/mayor')->viewData('page')['props']);
        $this->assertArrayNotHasKey('pendingOrdinances', $this->actingAs($this->assistant)->get('/mayor')->viewData('page')['props']);

        $doc = $this->file($this->health, [[$this->mayor, true]]);
        $this->actingAs($this->assistant)->post("/mayor/documents/{$doc->document_id}/comments", ['comment' => 'Checked the annex.'])->assertSessionHasNoErrors();
        $comment = collect($this->actingAs($this->assistant)->getJson("/mayor/documents/{$doc->document_id}/comments")->json())->firstWhere('comment', 'Checked the annex.');
        $this->assertSame('Executive Assistant', $comment['user_role']);
    }

    public function test_the_admin_bell_lists_only_notices_addressed_to_the_admin(): void
    {
        $doc = $this->file($this->health, [[$this->budget, false]]);
        $this->assertTrue(SystemNotification::where('document_id', $doc->document_id)->where('user_id', $this->budget->id)->exists());
        $receipts = collect($this->actingAs($this->admin)->getJson('/api/notifications')->json('items'))->where('type', 'receipt');
        $this->assertNotContains($doc->document_id, $receipts->pluck('document_id'));
    }

    public function test_the_mayors_account_is_renamed_to_the_new_city_mayor(): void
    {
        $this->mayor->forceFill(['first_name' => 'Hon.', 'middle_name' => 'Michelle N.', 'last_name' => 'Rabat'])->save();
        $migration = require database_path('migrations/2026_12_18_000100_rename_city_mayor_account.php');

        $migration->up();
        $this->assertSame('Hon. Joel Mayo Z. Almario', $this->mayor->fresh()->name);

        $migration->down();
        $this->assertSame('Rabat', $this->mayor->fresh()->last_name);
    }
}
