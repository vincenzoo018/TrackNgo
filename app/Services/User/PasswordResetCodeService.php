<?php

namespace App\Services\User;

use App\Actions\Fortify\ResetUserPassword;
use App\Contracts\AuditTrailServiceInterface;
use App\Mail\VerificationCodeMail;
use App\Models\PasswordResetCode;
use App\Models\User;
use App\Services\Security\CodeMailer;
use App\Services\SmsService;
use App\Support\EmailAddress;
use App\Support\PhilippineMobile;
use Illuminate\Auth\Events\PasswordReset;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\RateLimiter;
use Illuminate\Support\Str;
use Illuminate\Validation\ValidationException;

/**
 * Forgot password, in three steps on one page: (1) the account's email address or mobile number, (2) the 6-digit code
 * sent there (email, or SMS through Semaphore's OTP route), (3) the new password. The reset belongs to the browser
 * session that started it.
 *
 * Nothing on the page tells whether an account uses the email / number: when none does, the flow looks the same and
 * every code is simply "not correct", so the form cannot be used to find out who has an account. Codes are stored
 * hashed, expire after CODE_MINUTES, allow MAX_WRONG_CODES tries, can be resent after RESEND_SECONDS, and at most
 * MAX_CODES_PER_ACCOUNT_PER_HOUR are sent to one account. After the reset, the account is signed out everywhere.
 * The Administrator's notification power switches do not apply to these codes.
 */
class PasswordResetCodeService
{
    public const CODE_MINUTES = 10;

    public const RESEND_SECONDS = 60;

    private const MAX_WRONG_CODES = 5;

    private const MAX_CODES_PER_ACCOUNT_PER_HOUR = 5;

    /** Once the code is confirmed, the new password must be set within this many minutes */
    private const SET_PASSWORD_MINUTES = 15;

    /** A reset that was started is forgotten after this many minutes */
    private const FLOW_MINUTES = 30;

    private const SESSION_KEY = 'password_reset';

    public const STEP_IDENTIFY = 'identify';
    public const STEP_CODE = 'code';
    public const STEP_PASSWORD = 'password';

    public function __construct(
        protected SmsService $sms,
        protected CodeMailer $mailer,
        protected AuditTrailServiceInterface $audit
    ) {}

    /** Step 1: who is resetting (an email address or a mobile number); a code is sent if an account matches */
    public function start(Request $request, mixed $identifier): void
    {
        $target = $this->identify($identifier);
        $user = $this->accountFor($target['channel'], $target['destination']);

        $request->session()->put(self::SESSION_KEY, $target + [
            'user_id'     => $user?->id,
            'code_id'     => null,
            'started_at'  => now()->getTimestamp(),
            'sent_at'     => null,
            'verified_at' => null,
            'wrong'       => 0,
        ]);
        $this->sendCode($request);
    }

    /** A new code to the same email / number */
    public function resend(Request $request): void
    {
        $state = $this->state($request);
        if (!$state) {
            throw ValidationException::withMessages(['code' => 'Your reset expired. Enter your email or mobile number again.']);
        }
        $wait = (int) $state['sent_at'] + self::RESEND_SECONDS - now()->getTimestamp();
        if ($wait > 0) {
            throw ValidationException::withMessages(['code' => "You can request a new code in {$wait} seconds."]);
        }

        $this->sendCode($request);
    }

    /** Step 2: the code that was sent */
    public function verify(Request $request, mixed $code): void
    {
        $state = $this->state($request);
        if (!$state) {
            throw ValidationException::withMessages(['code' => 'Your reset expired. Enter your email or mobile number again.']);
        }
        if ($state['wrong'] >= self::MAX_WRONG_CODES) {
            throw ValidationException::withMessages(['code' => 'Too many wrong codes. Request a new code.']);
        }
        if (now()->getTimestamp() > (int) $state['sent_at'] + self::CODE_MINUTES * 60) {
            throw ValidationException::withMessages(['code' => 'This code has expired. Request a new code.']);
        }

        $code = preg_replace('/\D/', '', (string) $code);
        $row = $this->codeRow($state);
        if (!$row || strlen($code) !== 6 || !Hash::check($code, $row->code_hash)) {
            $state['wrong']++;
            $request->session()->put(self::SESSION_KEY, $state);
            $row?->increment('attempts');
            $left = self::MAX_WRONG_CODES - $state['wrong'];

            throw ValidationException::withMessages(['code' => $left > 0
                ? "The code is not correct. {$left} " . ($left === 1 ? 'try' : 'tries') . ' left.'
                : 'Too many wrong codes. Request a new code.']);
        }

        $row->update(['verified_at' => now()]);
        $state['verified_at'] = now()->getTimestamp();
        $request->session()->put(self::SESSION_KEY, $state);
    }

    /** Step 3: the new password (validated like every TrackNGo password); the account is signed out everywhere */
    public function reset(Request $request, array $input): User
    {
        $state = $this->state($request);
        $row = $state ? $this->codeRow($state) : null;
        $user = $row ? User::where('id', $state['user_id'])->where('is_active', true)->first() : null;
        if (!$state || !$state['verified_at'] || !$row?->verified_at || !$user
            || now()->getTimestamp() > (int) $state['verified_at'] + self::SET_PASSWORD_MINUTES * 60) {
            $this->forget($request);
            throw ValidationException::withMessages(['password' => 'Your reset expired. Start again and enter the new code.']);
        }

        app(ResetUserPassword::class)->reset($user, $input);
        $user->forceFill(['remember_token' => Str::random(60)])->save();
        $row->update(['used_at' => now()]);

        // Signed in somewhere else (a lost phone, a shared computer): those sessions end now
        if (config('session.driver') === 'database') {
            DB::table(config('session.table', 'sessions'))->where('user_id', $user->id)->delete();
        }
        RateLimiter::clear($this->limiterKey($user));
        $this->forget($request);

        event(new PasswordReset($user));
        $this->audit->logUserAction(
            'Password Reset',
            "{$user->name} reset their password with a code sent to their " . ($state['channel'] === 'mobile' ? 'mobile number' : 'email address') . '.',
            $user,
            $request->ip(),
            'security'
        );

        return $user;
    }

    /** Back to step 1 (another email / number) */
    public function forget(Request $request): void
    {
        $request->session()->forget(self::SESSION_KEY);
    }

    /**
     * What the page shows.
     *
     * @return array{step: string, channel: ?string, display: ?string, resendIn: int}
     */
    public function status(Request $request): array
    {
        $state = $this->state($request);
        if (!$state) {
            return ['step' => self::STEP_IDENTIFY, 'channel' => null, 'display' => null, 'resendIn' => 0];
        }
        $verified = $state['verified_at'] && now()->getTimestamp() <= (int) $state['verified_at'] + self::SET_PASSWORD_MINUTES * 60;

        return [
            'step'     => $verified ? self::STEP_PASSWORD : self::STEP_CODE,
            'channel'  => $state['channel'],
            'display'  => $state['display'],
            'resendIn' => max(0, (int) $state['sent_at'] + self::RESEND_SECONDS - now()->getTimestamp()),
        ];
    }

    /** @return array{channel: string, destination: string, display: string} */
    private function identify(mixed $identifier): array
    {
        $input = trim((string) $identifier);
        if ($input === '') {
            throw ValidationException::withMessages(['identifier' => 'Enter your email address or mobile number.']);
        }

        if (str_contains($input, '@')) {
            $email = EmailAddress::normalize($input);
            if (!$email) {
                throw ValidationException::withMessages(['identifier' => 'Enter a valid email address, e.g. juan@mati.gov.ph.']);
            }

            return ['channel' => 'email', 'destination' => $email, 'display' => EmailAddress::mask($email)];
        }

        $mobile = PhilippineMobile::normalize($input);
        if (!$mobile) {
            throw ValidationException::withMessages(['identifier' => 'Enter your email address, or your 11-digit mobile number starting with 09.']);
        }

        return ['channel' => 'mobile', 'destination' => $mobile, 'display' => substr($mobile, 0, 4) . ' ••• ' . substr($mobile, -4)];
    }

    /** The active account using this email / number, or null */
    private function accountFor(string $channel, string $destination): ?User
    {
        return User::where($channel === 'email' ? 'email' : 'mobile_number', $destination)
            ->where('is_active', true)
            ->whereNotNull('role_id')
            ->first();
    }

    private function sendCode(Request $request): void
    {
        $state = $this->state($request);
        $state['sent_at'] = now()->getTimestamp();
        $state['wrong'] = 0;
        $state['verified_at'] = null;
        $state['code_id'] = null;

        $user = $state['user_id'] ? User::find($state['user_id']) : null;
        if ($user && RateLimiter::tooManyAttempts($this->limiterKey($user), self::MAX_CODES_PER_ACCOUNT_PER_HOUR)) {
            // Same page as always; the codes simply stop until the hour has passed
            Log::warning('Password reset codes paused for an account (hourly limit reached)', ['user_id' => $user->id]);
            $user = null;
        }

        if ($user) {
            RateLimiter::hit($this->limiterKey($user), 3600);
            // A new code replaces the earlier ones
            PasswordResetCode::where('user_id', $user->id)->whereNull('used_at')->where('expires_at', '>', now())->update(['expires_at' => now()]);

            $code = str_pad((string) random_int(0, 999999), 6, '0', STR_PAD_LEFT);
            $row = PasswordResetCode::create([
                'user_id'     => $user->id,
                'channel'     => $state['channel'],
                'destination' => $state['destination'],
                'code_hash'   => Hash::make($code),
                'expires_at'  => now()->addMinutes(self::CODE_MINUTES),
                'ip_address'  => $request->ip(),
            ]);
            $result = $state['channel'] === 'mobile'
                ? $this->sms->sendVerificationCode($state['destination'], $code, $row->id, 1, $user->id, SmsService::PASSWORD_RESET)
                : $this->mailer->send($state['destination'], $code, self::CODE_MINUTES, VerificationCodeMail::PURPOSE_PASSWORD_RESET);

            if (!$result['ok']) {
                Log::warning('Password reset code could not be sent', ['user_id' => $user->id, 'channel' => $state['channel'], 'error' => $result['error']]);
                $row->update(['expires_at' => now()]);
            } else {
                if (($result['code'] ?? $code) !== $code) {
                    $row->update(['code_hash' => Hash::make($result['code'])]);
                }
                $state['code_id'] = $row->id;
            }
        }

        $request->session()->put(self::SESSION_KEY, $state);
    }

    /** The reset this browser started, unless it is too old */
    private function state(Request $request): ?array
    {
        $state = $request->session()->get(self::SESSION_KEY);
        if (!is_array($state) || now()->getTimestamp() > (int) ($state['started_at'] ?? 0) + self::FLOW_MINUTES * 60) {
            $this->forget($request);

            return null;
        }

        return $state;
    }

    private function codeRow(array $state): ?PasswordResetCode
    {
        return $state['code_id'] && $state['user_id']
            ? PasswordResetCode::whereKey($state['code_id'])->where('user_id', $state['user_id'])->whereNull('used_at')->first()
            : null;
    }

    private function limiterKey(User $user): string
    {
        return 'password-reset:user:' . $user->id;
    }
}
