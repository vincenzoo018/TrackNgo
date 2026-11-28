<?php

namespace Tests\Feature\Auth;

use App\Mail\VerificationCodeMail;
use App\Models\AuditTrail;
use App\Models\PasswordResetCode;
use App\Models\Role;
use App\Models\SmsNotification;
use App\Models\SystemSetting;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Http\Client\Request;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Mail;
use Inertia\Testing\AssertableInertia as Assert;
use Tests\TestCase;

/**
 * Forgot password: email address or mobile number → 6-digit code (email / SMS) → new password, on one page.
 */
class PasswordResetTest extends TestCase
{
    use RefreshDatabase;

    private const OTP_URL = 'https://api.semaphore.co/api/v4/otp';

    private User $user;

    protected function setUp(): void
    {
        parent::setUp();
        $this->withoutVite();
        Http::preventStrayRequests();
        config([
            'services.turnstile.enabled' => false,
            'services.email.enabled'     => true,
            'mail.default'               => 'array',
            'services.semaphore.api_key' => 'fake-semaphore-key-0123456789abcdef',
            'services.sms.enabled'       => true,
            'services.sms.dry_run'       => false,
        ]);

        $role = Role::firstOrCreate(['role_name' => 'Receiving Clerk'], ['position' => 'Receiving Clerk']);
        $this->user = User::factory()->create([
            'role_id' => $role->role_id, 'email' => 'juan@example.test', 'mobile_number' => '09184729361',
            'password' => 'old-password', 'is_active' => true,
        ]);
    }

    /** The code emailed in the last VerificationCodeMail */
    private function emailedCode(): string
    {
        $code = null;
        Mail::assertSent(VerificationCodeMail::class, function (VerificationCodeMail $mail) use (&$code) {
            $code = $mail->code;

            return true;
        });

        return (string) $code;
    }

    private function step(): string
    {
        $step = null;
        $this->get('/forgot-password')->assertOk()->assertInertia(function (Assert $page) use (&$step) {
            $page->component('auth/forgot-password');
            $step = $page->toArray()['props']['step'];
        });

        return $step;
    }

    public function test_the_page_opens_on_the_first_step(): void
    {
        $this->get('/forgot-password')->assertOk()->assertInertia(fn (Assert $page) => $page
            ->component('auth/forgot-password')
            ->where('step', 'identify'));
        // The emailed reset link is gone
        $this->get('/reset-password/some-token')->assertNotFound();
    }

    public function test_a_password_is_reset_with_a_code_sent_by_email(): void
    {
        Mail::fake();

        $this->post('/forgot-password', ['identifier' => ' Juan@Example.TEST '])->assertRedirect('/forgot-password');
        $this->assertSame('code', $this->step());
        Mail::assertSent(VerificationCodeMail::class, fn (VerificationCodeMail $mail) => $mail->hasTo('juan@example.test')
            && $mail->purpose === VerificationCodeMail::PURPOSE_PASSWORD_RESET);

        $this->post('/forgot-password/verify', ['code' => $this->emailedCode()])->assertSessionHasNoErrors();
        $this->assertSame('password', $this->step());

        $this->post('/forgot-password/reset', ['password' => 'brand-new-pass', 'password_confirmation' => 'different'])
            ->assertSessionHasErrors('password');
        $this->post('/forgot-password/reset', ['password' => 'brand-new-pass', 'password_confirmation' => 'brand-new-pass'])
            ->assertRedirect(route('login'))
            ->assertSessionHas('status', 'Your password has been changed. Log in with your new password.');

        $this->assertTrue(Hash::check('brand-new-pass', $this->user->refresh()->password));
        $this->assertNotNull(PasswordResetCode::sole()->used_at);
        $this->assertTrue(AuditTrail::where('action', 'Password Reset')->where('user_id', $this->user->id)->exists());
        $this->assertSame('identify', $this->step());

        // A code works once
        $this->post('/forgot-password/reset', ['password' => 'another-pass1', 'password_confirmation' => 'another-pass1'])
            ->assertSessionHasErrors('password');
        $this->assertTrue(Hash::check('brand-new-pass', $this->user->refresh()->password));
    }

    public function test_a_password_is_reset_with_a_code_sent_by_sms_even_when_the_sms_switch_is_off(): void
    {
        SystemSetting::put(SystemSetting::SMS_NOTIFICATIONS, '0');
        Http::fake([self::OTP_URL => fn (Request $request) => Http::response([[
            'message_id' => 777, 'code' => (int) $request['code'], 'status' => 'Pending', 'recipient' => '639184729361',
        ]], 200)]);

        $this->post('/forgot-password', ['identifier' => '0918 472 9361'])->assertRedirect('/forgot-password');
        Http::assertSent(fn (Request $request) => $request->url() === self::OTP_URL && $request['number'] === '639184729361'
            && str_contains($request['message'], 'password reset code is {otp}'));
        $code = (string) Http::recorded()->last()[0]['code'];
        $log = SmsNotification::where('notification_type', 'password_reset_code')->sole();
        $this->assertStringNotContainsString($code, $log->message);

        $this->post('/forgot-password/verify', ['code' => str_pad($code, 6, '0', STR_PAD_LEFT)])->assertSessionHasNoErrors();
        $this->post('/forgot-password/reset', ['password' => 'sms-new-pass1', 'password_confirmation' => 'sms-new-pass1'])->assertRedirect(route('login'));
        $this->assertTrue(Hash::check('sms-new-pass1', $this->user->refresh()->password));
    }

    public function test_the_page_never_tells_whether_an_account_exists(): void
    {
        Mail::fake();

        $this->post('/forgot-password', ['identifier' => 'nobody@example.test'])->assertRedirect('/forgot-password')->assertSessionHasNoErrors();
        $this->assertSame('code', $this->step());
        Mail::assertNothingSent();
        $this->post('/forgot-password/verify', ['code' => '123456'])->assertSessionHasErrors(['code' => 'The code is not correct. 4 tries left.']);

        // A deactivated account is treated the same way
        $this->user->forceFill(['is_active' => false])->save();
        $this->post('/forgot-password/restart');
        $this->post('/forgot-password', ['identifier' => 'juan@example.test'])->assertSessionHasNoErrors();
        Mail::assertNothingSent();
        $this->assertSame(0, PasswordResetCode::count());

        // Only the format of the email / number is checked
        $this->post('/forgot-password/restart');
        $this->post('/forgot-password', ['identifier' => '0917'])->assertSessionHasErrors('identifier');
        $this->post('/forgot-password', ['identifier' => 'juan@'])->assertSessionHasErrors('identifier');
    }

    public function test_wrong_codes_lock_and_codes_expire(): void
    {
        Mail::fake();
        $this->post('/forgot-password', ['identifier' => 'juan@example.test']);
        $code = $this->emailedCode();
        $wrong = $code === '111111' ? '222222' : '111111';

        foreach (range(1, 4) as $try) {
            $this->post('/forgot-password/verify', ['code' => $wrong])->assertSessionHasErrors('code');
        }
        $this->post('/forgot-password/verify', ['code' => $wrong])->assertSessionHasErrors(['code' => 'Too many wrong codes. Request a new code.']);
        // Even the right code, once locked
        $this->post('/forgot-password/verify', ['code' => $code])->assertSessionHasErrors(['code' => 'Too many wrong codes. Request a new code.']);

        // A new code (after the resend wait) unlocks it; it expires after 10 minutes
        $this->post('/forgot-password/resend')->assertSessionHasErrors('code');
        $this->travel(61)->seconds();
        Mail::fake();
        $this->post('/forgot-password/resend')->assertSessionHasNoErrors()->assertSessionHas('status', 'A new code was sent.');
        $fresh = $this->emailedCode();
        $this->travel(11)->minutes();
        $this->post('/forgot-password/verify', ['code' => $fresh])->assertSessionHasErrors(['code' => 'This code has expired. Request a new code.']);
        $this->assertTrue(Hash::check('old-password', $this->user->refresh()->password));
    }

    public function test_the_new_password_step_needs_a_confirmed_code(): void
    {
        $this->post('/forgot-password/reset', ['password' => 'sneaky-pass1', 'password_confirmation' => 'sneaky-pass1'])
            ->assertSessionHasErrors('password');

        Mail::fake();
        $this->post('/forgot-password', ['identifier' => 'juan@example.test']);
        $this->post('/forgot-password/reset', ['password' => 'sneaky-pass1', 'password_confirmation' => 'sneaky-pass1'])
            ->assertSessionHasErrors('password');
        $this->assertTrue(Hash::check('old-password', $this->user->refresh()->password));
    }

    public function test_signed_in_users_do_not_see_the_page(): void
    {
        $this->actingAs($this->user)->get('/forgot-password')->assertRedirect();
    }
}
