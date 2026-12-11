<?php

namespace Tests\Feature;

use App\Mail\VerificationCodeMail;
use App\Models\AuditTrail;
use App\Models\ContactVerification;
use App\Models\Department;
use App\Models\Document;
use App\Models\DocumentClient;
use App\Models\DocumentType;
use App\Models\EmailNotification;
use App\Models\Role;
use App\Models\SmsNotification;
use App\Models\SystemSetting;
use App\Models\User;
use App\Services\Document\AutoReleaseService;
use Carbon\Carbon;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Http\Client\Request;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Mail;
use Tests\TestCase;

/**
 * Automatic release of approved documents nobody released at Receiving, and the codes that prove an account's
 * mobile number and email are real before the account is saved.
 */
class AutoReleaseAndVerificationTest extends TestCase
{
    use RefreshDatabase;

    private const OTP_URL = 'https://api.semaphore.co/api/v4/otp';

    private User $admin;
    private User $hr;
    private User $clerk;
    private User $head;
    private Department $office;
    private DocumentType $type;

    protected function setUp(): void
    {
        parent::setUp();
        $this->withoutVite();
        $this->withoutDefer();
        Http::preventStrayRequests();

        config([
            'services.semaphore.api_key' => 'fake-semaphore-key-0123456789abcdef',
            'services.sms.enabled'       => false,
            'services.sms.dry_run'       => true,
            'services.email.enabled'     => true,
            'mail.default'               => 'array',
        ]);

        $this->office = Department::create(['department_name' => "City Engineer's Office", 'code' => 'CEO', 'is_active' => true]);
        $records = Department::create(['department_name' => 'Records Office', 'code' => 'REC', 'is_active' => true]);
        $this->type = DocumentType::create(['type_name' => 'Permit', 'arta_processing_days' => 3, 'service_category' => 'simple', 'is_active' => true]);

        $this->admin = $this->makeUser('Ada', 'Admin', $records, '09170000001');
        $this->hr = $this->makeUser('Hana', 'HR', $records, '09170000002');
        $this->clerk = $this->makeUser('Juan', 'Receiving Clerk', $records, '09170000003');
        $this->head = $this->makeUser('Ricardo', 'Department Head', $this->office, '09170000004');
    }

    protected function tearDown(): void
    {
        Carbon::setTestNow();
        parent::tearDown();
    }

    private function makeUser(string $firstName, string $roleName, Department $department, string $mobile): User
    {
        $role = Role::firstOrCreate(['role_name' => $roleName], ['position' => $roleName]);

        return User::forceCreate([
            'first_name' => $firstName, 'last_name' => 'Tester', 'email' => strtolower($firstName) . '@example.test',
            'password' => Hash::make('password'), 'role_id' => $role->role_id, 'department_id' => $department->department_id,
            'mobile_number' => $mobile, 'is_active' => true,
        ]);
    }

    /** An external document approved by the Mayor and waiting at Receiving for release */
    private function approvedDocument(array $overrides = []): Document
    {
        static $n = 0;
        $n++;
        $doc = Document::forceCreate($overrides + [
            'reference_number' => sprintf('CEO-2026-%04d', $n), 'tracking_number' => sprintf('RS-2026-%04d', $n),
            'title' => 'Building permit', 'type_id' => $this->type->type_id, 'department_id' => $this->office->department_id,
            'submitted_by' => $this->clerk->id, 'classification' => 'normal', 'status' => 'approved',
            'current_step_index' => 7, 'total_steps' => 7, 'is_internal' => false,
            'current_holder_id' => $this->clerk->id, 'current_holder_department_id' => $this->clerk->department_id,
            'contact_number' => '09175550123', 'date_filed' => now(),
        ]);
        DocumentClient::forceCreate([
            'document_id' => $doc->document_id, 'client_type' => 'Citizen', 'first_name' => 'Ana', 'last_name' => 'Reyes',
            'barangay' => 'Central', 'city_municipality' => 'City of Mati', 'province' => 'Davao Oriental',
            'contact_number' => '09175550123', 'email' => 'ana.reyes@example.test', 'receipt_mode' => 'Walk-in', 'purpose' => 'Building permit',
        ]);

        return $doc;
    }

    private function at(string $manilaTime): void
    {
        Carbon::setTestNow(Carbon::parse($manilaTime, 'Asia/Manila')->utc());
    }

    // ── automatic release ───────────────────────────────────────────────────────────────────────────

    public function test_an_unreleased_document_is_released_after_the_set_working_days_and_the_applicant_is_told(): void
    {
        $this->at('2026-06-04 10:00'); // Thursday
        $doc = $this->approvedDocument();
        $this->assertNotNull($doc->release_ready_at);
        $release = app(AutoReleaseService::class);

        // 3 working days (the default): Friday, Monday, Tuesday; the weekend does not count
        $this->assertSame('2026-06-09 10:00', $release->dueAt($doc)->format('Y-m-d H:i'));
        $this->at('2026-06-09 09:59');
        $this->assertSame(0, $release->run());
        $this->assertSame('approved', $doc->refresh()->status);

        $this->at('2026-06-09 10:00');
        $this->artisan('documents:auto-release')->assertSuccessful();

        $doc->refresh();
        $this->assertSame('completed', $doc->status);
        $this->assertNull($doc->current_holder_id);
        $this->assertNotNull($doc->completed_at);
        $log = AuditTrail::where('document_id', $doc->document_id)->where('action', 'Release')->sole();
        $this->assertSame('System / Auto-Release', $log->user_role);
        $this->assertStringContainsString('not released within 3 working days', $log->description);

        // The applicant is told once, by SMS and email, where to claim it
        $sms = SmsNotification::where('document_id', $doc->document_id)->sole();
        $this->assertStringContainsString('marked released', $sms->message);
        $this->assertLessThanOrEqual(160, strlen($sms->message));
        $email = EmailNotification::where('document_id', $doc->document_id)->sole();
        $this->assertSame(EmailNotification::SENT, $email->status);
        $this->assertStringContainsString('If you have not claimed it yet', implode(' ', $email->content['lines']));

        // Nothing more happens on later runs, and the clerk's late click finds nothing to release
        $this->assertSame(0, $release->run());
        $this->actingAs($this->clerk)->post("/documents/{$doc->document_id}/release");
        $this->assertSame(1, AuditTrail::where('document_id', $doc->document_id)->where('action', 'Release')->count());
        $this->assertSame(1, SmsNotification::where('document_id', $doc->document_id)->count());
    }

    public function test_the_admin_sets_the_working_days_or_turns_it_off(): void
    {
        $this->at('2026-06-04 10:00');
        $doc = $this->approvedDocument();

        $this->actingAs($this->admin)->put('/admin/system/auto-release', ['auto_release_days' => 31])->assertSessionHasErrors('auto_release_days');
        $this->actingAs($this->admin)->put('/admin/system/auto-release', ['auto_release_days' => 1])->assertSessionHas('success');
        $this->assertSame(1, SystemSetting::autoReleaseDays());
        $this->assertTrue(AuditTrail::where('action', 'Auto-Release Changed')->exists());
        $this->assertSame('2026-06-05 10:00', app(AutoReleaseService::class)->dueAt($doc)->format('Y-m-d H:i'));

        $this->actingAs($this->admin)->put('/admin/system/auto-release', ['auto_release_days' => 0])->assertSessionHas('success');
        $this->at('2026-07-30 10:00');
        $this->assertSame(0, app(AutoReleaseService::class)->run());
        $this->assertSame('approved', $doc->refresh()->status);

        // Only the Administrator changes it
        $this->actingAs($this->clerk)->put('/admin/system/auto-release', ['auto_release_days' => 5])->assertRedirect();
        $this->assertSame(0, SystemSetting::autoReleaseDays());
    }

    public function test_a_paper_document_waits_for_its_paper_to_be_scanned_in_at_receiving(): void
    {
        $this->at('2026-06-04 10:00');
        $doc = $this->approvedDocument(['is_physical' => true, 'paper_contents' => '1 folder']);

        $this->at('2026-06-30 10:00');
        $this->assertSame(0, app(AutoReleaseService::class)->run(), 'the paper is still on its way');

        $doc->forceFill(['paper_received_at' => now(), 'paper_received_by' => $this->clerk->id])->save();
        $this->at('2026-07-03 10:00'); // Friday: 3 working days after the scan
        $this->assertSame(1, app(AutoReleaseService::class)->run());
        $this->assertSame('completed', $doc->refresh()->status);
    }

    public function test_a_signed_document_without_its_final_signed_copy_waits_for_the_clerk(): void
    {
        $this->at('2026-06-04 10:00');
        $doc = $this->approvedDocument(['requires_signature' => true]);
        $doc->signatories()->create(['user_id' => $this->head->id, 'signed_at' => now(), 'sign_order' => 1]);

        $this->at('2026-06-30 10:00');
        $this->assertSame(0, app(AutoReleaseService::class)->run());
        $this->assertSame('approved', $doc->refresh()->status);
    }

    public function test_a_returned_document_stops_the_clock_and_a_new_approval_restarts_it(): void
    {
        $this->at('2026-06-04 10:00');
        $doc = $this->approvedDocument();

        $this->at('2026-06-05 10:00');
        $doc->update(['status' => 'returned']);
        $this->assertNull($doc->refresh()->release_ready_at);

        $this->at('2026-06-08 09:00');
        $doc->update(['status' => 'approved']);
        $this->assertSame('2026-06-11 09:00', app(AutoReleaseService::class)->dueAt($doc->refresh())->format('Y-m-d H:i'));
    }

    // ── verification codes ──────────────────────────────────────────────────────────────────────────

    private function employee(array $overrides = []): array
    {
        return $overrides + [
            'first_name' => 'Pedro', 'last_name' => 'Cruz', 'email' => 'pedro.cruz@example.test', 'password' => 'password123',
            'department_id' => $this->office->department_id, 'role_id' => $this->head->role_id, 'mobile_number' => '09184729361',
            'signature' => 'data:image/png;base64,AAAA', 'document_pin' => '480516', 'document_pin_confirmation' => '480516',
        ];
    }

    /** Semaphore's OTP route, echoing the code it was given; returns the codes sent so far */
    private function fakeOtpRoute(): void
    {
        Http::fake([self::OTP_URL => fn (Request $request) => Http::response([[
            'message_id' => 555, 'recipient' => '63' . substr((string) $request['number'], 2), 'message' => 'x', 'code' => (int) $request['code'],
            'status' => 'Pending', 'type' => 'Single', 'source' => 'Api',
        ]], 200)]);
    }

    private function lastSmsCode(): string
    {
        $requests = Http::recorded(fn (Request $request) => $request->url() === self::OTP_URL);

        return (string) $requests->last()[0]['code'];
    }

    public function test_hr_creates_an_account_only_after_both_codes_are_confirmed(): void
    {
        // The SMS code for new accounts is on (the Administrator's switch, off until the sender name is approved)
        SystemSetting::put(SystemSetting::NEW_ACCOUNT_SMS_CODE, '1');
        config(['services.sms.enabled' => true, 'services.sms.dry_run' => false]);
        $this->fakeOtpRoute();
        Mail::fake();
        $this->actingAs($this->hr);

        $this->post('/hr/employees', $this->employee())->assertSessionHasErrors([
            'email' => 'Verify this email address with the code sent to it before saving.',
            'mobile_number' => 'Verify this mobile number with the code sent to it before saving.',
        ]);

        // Mobile: Semaphore's OTP route, never the code in the log row
        $this->postJson('/contact-verification/send', ['channel' => 'mobile', 'value' => '09184729361'])->assertOk()->assertJson(['simulated' => false]);
        Http::assertSent(fn (Request $request) => $request->url() === self::OTP_URL && $request['number'] === '639184729361' && str_contains($request['message'], '{otp}'));
        $code = $this->lastSmsCode();
        $this->assertMatchesRegularExpression('/^\d{6}$/', $code);
        $log = SmsNotification::where('notification_type', 'verification_code')->sole();
        $this->assertStringNotContainsString($code, $log->message);
        $this->assertNotSame($code, ContactVerification::where('channel', 'mobile')->sole()->code_hash);

        $wrong = $code === '111111' ? '222222' : '111111';
        $this->postJson('/contact-verification/check', ['channel' => 'mobile', 'value' => '09184729361', 'code' => $wrong])
            ->assertStatus(422)->assertJsonPath('errors.mobile_number.0', 'The code is not correct. 4 tries left.');
        $this->postJson('/contact-verification/check', ['channel' => 'mobile', 'value' => '09184729361', 'code' => $code])->assertOk();

        // Email: a code by email
        $this->postJson('/contact-verification/send', ['channel' => 'email', 'value' => 'Pedro.Cruz@Example.test'])->assertOk();
        $emailCode = null;
        Mail::assertSent(VerificationCodeMail::class, function (VerificationCodeMail $mail) use (&$emailCode) {
            $emailCode = $mail->code;

            return $mail->hasTo('pedro.cruz@example.test');
        });
        $this->postJson('/contact-verification/check', ['channel' => 'email', 'value' => 'pedro.cruz@example.test', 'code' => $emailCode])->assertOk();

        // A number other than the verified one is refused; the verified ones are accepted
        $this->post('/hr/employees', $this->employee(['mobile_number' => '09184729362']))->assertSessionHasErrors('mobile_number');
        $this->post('/hr/employees', $this->employee())->assertSessionHasNoErrors();
        $this->assertTrue(User::where('email', 'pedro.cruz@example.test')->exists());

        // A verification is used up by the save it allowed
        $this->assertSame(2, ContactVerification::whereNotNull('consumed_at')->count());
    }

    public function test_new_accounts_need_only_the_email_code_while_the_admin_switch_is_off(): void
    {
        // Off by default: Semaphore sends nothing until the sender name is approved
        $this->assertFalse(SystemSetting::newAccountSmsCodeOn());
        $this->actingAs($this->hr)->get('/hr/employees')->assertInertia(fn ($page) => $page->where('newAccountSmsCode', false));

        // The email code is still asked; the mobile number's is not
        $this->post('/hr/employees', $this->employee())
            ->assertSessionHasErrors(['email' => 'Verify this email address with the code sent to it before saving.'])
            ->assertSessionDoesntHaveErrors('mobile_number');
        // The number must still be a real one
        $this->withVerifiedContacts($this->hr, ['email' => 'pedro.cruz@example.test']);
        $this->post('/hr/employees', $this->employee(['mobile_number' => '09171234567']))->assertSessionHasErrors('mobile_number');
        $this->post('/hr/employees', $this->employee())->assertSessionHasNoErrors();
        $this->assertDatabaseHas('users', ['email' => 'pedro.cruz@example.test', 'mobile_number' => '09184729361']);

        // The Administrator's Add User too
        $this->actingAs($this->admin)->get('/admin/users')->assertInertia(fn ($page) => $page->where('newAccountSmsCode', false));
        $this->post('/admin/users', $this->withVerifiedContacts($this->admin, ['email' => 'lito.ramos@example.test']) + [
            'first_name' => 'Lito', 'last_name' => 'Ramos', 'password' => 'password123', 'department_id' => $this->office->department_id,
            'role_id' => $this->head->role_id, 'mobile_number' => '09185550111', 'is_active' => 1,
            'document_pin' => '480516', 'document_pin_confirmation' => '480516',
        ])->assertSessionHasNoErrors();
        $this->assertDatabaseHas('users', ['email' => 'lito.ramos@example.test', 'mobile_number' => '09185550111']);
        $this->assertSame(0, SmsNotification::where('notification_type', 'verification_code')->count());

        // Only the Administrator turns it back on; then new accounts need the mobile code again
        $this->actingAs($this->hr)->post('/admin/system/notifications', ['channel' => 'new_account_sms_code', 'on' => true])->assertRedirect('/hr');
        $this->assertFalse(SystemSetting::newAccountSmsCodeOn());
        $this->actingAs($this->admin)->post('/admin/system/notifications', ['channel' => 'new_account_sms_code', 'on' => true])->assertSessionHasNoErrors();
        $this->assertTrue(SystemSetting::newAccountSmsCodeOn());
        $this->assertTrue(AuditTrail::where('action', 'Mobile Number SMS Code On')->exists());

        $this->actingAs($this->hr)->post('/hr/employees', $this->withVerifiedContacts($this->hr, ['email' => 'rosa.lim@example.test']) + $this->employee([
            'email' => 'rosa.lim@example.test', 'mobile_number' => '09185550222',
        ]))->assertSessionHasErrors(['mobile_number' => 'Verify this mobile number with the code sent to it before saving.']);
    }

    public function test_account_names_are_saved_in_proper_case(): void
    {
        // HR's Add Employee
        $this->actingAs($this->hr)->post('/hr/employees', $this->withVerifiedContacts($this->hr, $this->employee([
            'first_name' => '  jUAN   carlos ', 'middle_name' => 'DE LOS santos', 'last_name' => 'dela cruz iii',
        ])))->assertSessionHasNoErrors();
        $this->assertDatabaseHas('users', ['email' => 'pedro.cruz@example.test', 'first_name' => 'Juan Carlos', 'middle_name' => 'De Los Santos', 'last_name' => 'Dela Cruz III']);

        // The Administrator's Add User: hyphens, apostrophes and ñ
        $this->actingAs($this->admin)->post('/admin/users', $this->withVerifiedContacts($this->admin, [
            'first_name' => 'MARIA-CLARA', 'last_name' => "o'brien-peña", 'email' => 'Maria.OBrien@Example.test', 'password' => 'password123',
            'department_id' => $this->office->department_id, 'role_id' => $this->head->role_id, 'mobile_number' => '09185550333',
            'is_active' => 1, 'document_pin' => '480516', 'document_pin_confirmation' => '480516',
        ]))->assertSessionHasNoErrors();
        $this->assertDatabaseHas('users', ['email' => 'maria.obrien@example.test', 'first_name' => 'Maria-Clara', 'last_name' => "O'Brien-Peña"]);

        // Edits (HR and Administrator) and My Profile; deliberate inner capitals are kept
        $edit = fn (User $user, array $changes) => $changes + [
            'first_name' => $user->first_name, 'last_name' => $user->last_name, 'email' => $user->email, 'department_id' => $user->department_id,
            'role_id' => $user->role_id, 'mobile_number' => $user->mobile_number, 'is_active' => 1,
        ];
        $this->actingAs($this->hr)->put("/hr/employees/{$this->head->id}", $edit($this->head, ['first_name' => 'RICARDO', 'last_name' => 'McDonald']))->assertSessionHasNoErrors();
        $this->assertSame(['Ricardo', 'McDonald'], [$this->head->refresh()->first_name, $this->head->last_name]);
        $this->actingAs($this->admin)->put("/admin/users/{$this->clerk->id}", $edit($this->clerk, ['middle_name' => 'ma. theresa']))->assertSessionHasNoErrors();
        $this->assertSame('Ma. Theresa', $this->clerk->refresh()->middle_name);
        $this->actingAs($this->clerk)->put('/profile', ['first_name' => 'jose', 'last_name' => 'rizal jr.', 'email' => 'juan@example.test', 'mobile_number' => '09170000003'])
            ->assertSessionHasNoErrors();
        $this->assertSame(['Jose', 'Rizal Jr.'], [$this->clerk->refresh()->first_name, $this->clerk->last_name]);
    }

    public function test_codes_are_rate_limited_expire_and_lock_after_wrong_tries(): void
    {
        $this->actingAs($this->hr);

        $this->postJson('/contact-verification/send', ['channel' => 'mobile', 'value' => '09184729361'])->assertOk()->assertJson(['simulated' => true]);
        $this->postJson('/contact-verification/send', ['channel' => 'mobile', 'value' => '09184729361'])
            ->assertStatus(422)->assertJsonPath('errors.mobile_number.0', fn ($message) => str_contains($message, 'You can send another in'));

        foreach (range(1, 5) as $try) {
            $this->postJson('/contact-verification/check', ['channel' => 'mobile', 'value' => '09184729361', 'code' => '000000'])->assertStatus(422);
        }
        $this->postJson('/contact-verification/check', ['channel' => 'mobile', 'value' => '09184729361', 'code' => '000000'])
            ->assertStatus(422)->assertJsonPath('errors.mobile_number.0', 'Too many wrong codes. Send a new one.');

        $this->travel(61)->seconds();
        $this->postJson('/contact-verification/send', ['channel' => 'mobile', 'value' => '09184729361'])->assertOk();
        $this->travel(11)->minutes();
        $this->postJson('/contact-verification/check', ['channel' => 'mobile', 'value' => '09184729361', 'code' => '000000'])
            ->assertStatus(422)->assertJsonPath('errors.mobile_number.0', 'This code has expired. Send a new one.');
    }

    public function test_numbers_and_addresses_that_cannot_be_used_get_no_code(): void
    {
        config(['services.email.blocked_domains' => ['mati.com']]);
        Mail::fake();
        $this->actingAs($this->hr);

        $this->postJson('/contact-verification/send', ['channel' => 'mobile', 'value' => '09005550123'])->assertStatus(422);
        $this->postJson('/contact-verification/send', ['channel' => 'mobile', 'value' => $this->head->mobile_number])
            ->assertStatus(422)->assertJsonPath('errors.mobile_number.0', 'This mobile number is already used by another account.');
        $this->postJson('/contact-verification/send', ['channel' => 'email', 'value' => 'someone@mati.com'])->assertStatus(422);
        $this->postJson('/contact-verification/send', ['channel' => 'email', 'value' => $this->head->email])
            ->assertStatus(422)->assertJsonPath('errors.email.0', 'This email address is already registered to another account.');
        Mail::assertNothingSent();
        $this->assertSame(0, ContactVerification::count());

        // The account being edited keeps its own address
        $this->postJson('/contact-verification/send', ['channel' => 'email', 'value' => $this->head->email, 'user_id' => $this->head->id])->assertOk();
    }

    public function test_the_power_switch_never_blocks_codes(): void
    {
        SystemSetting::put(SystemSetting::SMS_NOTIFICATIONS, '0');
        SystemSetting::put(SystemSetting::EMAIL_NOTIFICATIONS, '0');
        config(['services.sms.enabled' => true, 'services.sms.dry_run' => false]);
        $this->fakeOtpRoute();
        Mail::fake();

        $this->actingAs($this->hr)->postJson('/contact-verification/send', ['channel' => 'mobile', 'value' => '09184729361'])->assertOk();
        $this->postJson('/contact-verification/send', ['channel' => 'email', 'value' => 'pedro@example.test'])->assertOk();
        Http::assertSentCount(1);
        Mail::assertSent(VerificationCodeMail::class, 1);
    }

    public function test_hr_is_told_when_the_semaphore_account_cannot_send_yet(): void
    {
        config(['services.sms.enabled' => true, 'services.sms.dry_run' => false]);
        // Semaphore's real reply while the account's sender name is still waiting for approval
        Http::fake([self::OTP_URL => Http::response([['senderName' => 'No active sender name found. Please apply for a sender name before sending messages.']], 500)]);

        $this->actingAs($this->hr)->postJson('/contact-verification/send', ['channel' => 'mobile', 'value' => '09184729361'])
            ->assertStatus(422)
            ->assertJsonPath('errors.mobile_number.0', 'SMS cannot be sent yet: the Semaphore sender name is not approved.');
        $log = SmsNotification::where('notification_type', 'verification_code')->sole();
        $this->assertSame('failed', $log->status);
        $this->assertStringContainsString('No active sender name', $log->error_message);
    }

    public function test_a_changed_contact_is_verified_on_edits_and_in_the_profile(): void
    {
        // With the Administrator's SMS code switch on (off: see the next test)
        SystemSetting::put(SystemSetting::NEW_ACCOUNT_SMS_CODE, '1');
        $edit = fn (User $user, array $changes) => $changes + [
            'first_name' => $user->first_name, 'last_name' => $user->last_name, 'email' => $user->email, 'department_id' => $user->department_id,
            'role_id' => $user->role_id, 'mobile_number' => $user->mobile_number, 'is_active' => 1,
        ];

        // Unchanged contacts need no code
        $this->actingAs($this->hr)->put("/hr/employees/{$this->head->id}", $edit($this->head, ['first_name' => 'Ricky']))->assertSessionHasNoErrors();

        $this->put("/hr/employees/{$this->head->id}", $edit($this->head, ['mobile_number' => '09181112222']))->assertSessionHasErrors('mobile_number');
        $this->put("/hr/employees/{$this->head->id}", $this->withVerifiedContacts($this->hr, $edit($this->head, ['mobile_number' => '09181112222'])))->assertSessionHasNoErrors();
        $this->assertSame('09181112222', $this->head->refresh()->mobile_number);

        $this->actingAs($this->admin)->put("/admin/users/{$this->clerk->id}", $edit($this->clerk, ['email' => 'juan.new@example.test']))->assertSessionHasErrors('email');
        $this->assertSame('juan@example.test', $this->clerk->refresh()->email);

        $profile = ['first_name' => 'Juan', 'last_name' => 'Tester', 'email' => 'juan@example.test', 'mobile_number' => '09183334444'];
        $this->actingAs($this->clerk)->put('/profile', $profile)->assertSessionHasErrors('mobile_number');
        $this->actingAs($this->clerk)->put('/profile', $this->withVerifiedContacts($this->clerk, $profile))->assertSessionHasNoErrors();
        $this->assertSame('09183334444', $this->clerk->refresh()->mobile_number);

        // Another person's verification does not count
        $this->withVerifiedContacts($this->hr, ['mobile_number' => '09185556666']);
        $this->actingAs($this->clerk)->put('/profile', ['mobile_number' => '09185556666'] + $profile)->assertSessionHasErrors('mobile_number');
    }

    public function test_a_changed_mobile_number_needs_no_sms_code_while_the_admin_switch_is_off(): void
    {
        $this->assertFalse(SystemSetting::newAccountSmsCodeOn());
        $edit = fn (User $user, array $changes) => $changes + [
            'first_name' => $user->first_name, 'last_name' => $user->last_name, 'email' => $user->email, 'department_id' => $user->department_id,
            'role_id' => $user->role_id, 'mobile_number' => $user->mobile_number, 'is_active' => 1,
        ];

        // HR's Edit Employee and the Administrator's Edit User save a new number without its code
        $this->actingAs($this->hr)->put("/hr/employees/{$this->head->id}", $edit($this->head, ['mobile_number' => '09181112222']))->assertSessionHasNoErrors();
        $this->assertSame('09181112222', $this->head->refresh()->mobile_number);
        $this->actingAs($this->admin)->put("/admin/users/{$this->clerk->id}", $edit($this->clerk, ['mobile_number' => '09181113333']))->assertSessionHasNoErrors();
        $this->assertSame('09181113333', $this->clerk->refresh()->mobile_number);

        // My Profile too
        $profile = ['first_name' => 'Juan', 'last_name' => 'Tester', 'email' => 'juan@example.test', 'mobile_number' => '09183334444'];
        $this->actingAs($this->clerk)->put('/profile', $profile)->assertSessionHasNoErrors();
        $this->assertSame('09183334444', $this->clerk->refresh()->mobile_number);

        // The number must still be a real one, not another account's; a changed email still needs its code
        $this->actingAs($this->hr)->put("/hr/employees/{$this->head->id}", $edit($this->head, ['mobile_number' => '09001112222']))->assertSessionHasErrors('mobile_number');
        $this->put("/hr/employees/{$this->head->id}", $edit($this->head, ['mobile_number' => '09183334444']))
            ->assertSessionHasErrors(['mobile_number' => 'This mobile number is already used by another account.']);
        $this->put("/hr/employees/{$this->head->id}", $edit($this->head, ['email' => 'ricky.new@example.test']))
            ->assertSessionHasErrors(['email' => 'Verify this email address with the code sent to it before saving.']);
        $this->assertSame(0, SmsNotification::where('notification_type', 'verification_code')->count());

        // The pages are told, so they hide the mobile number's "Send code"
        $this->actingAs($this->hr)->get("/hr/employees/{$this->head->id}/edit")->assertInertia(fn ($page) => $page->where('newAccountSmsCode', false));
        $this->actingAs($this->clerk)->get('/profile')->assertInertia(fn ($page) => $page->where('newAccountSmsCode', false));
    }
}
