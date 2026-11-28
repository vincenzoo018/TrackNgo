<?php

namespace App\Services\User;

use App\Mail\VerificationCodeMail;
use App\Models\ContactVerification;
use App\Models\User;
use App\Rules\PhilippineMobileNumber;
use App\Services\Email\EmailService;
use App\Services\SmsService;
use App\Support\EmailAddress;
use App\Support\PhilippineMobile;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Mail;
use Illuminate\Support\Facades\RateLimiter;
use Illuminate\Support\Facades\Validator;
use Illuminate\Validation\Rule;
use Illuminate\Validation\ValidationException;
use Symfony\Component\Mailer\Exception\TransportExceptionInterface;
use Throwable;

/**
 * Proves an account's mobile number and email address are real before they are saved: a 6-digit code goes to each
 * (SMS through Semaphore's OTP route, and email), the person reads it out and the HR officer / Administrator (or the
 * user, in their own profile) types it in. A new account needs both verified; an edit only the ones that changed.
 *
 * A verification belongs to whoever requested it and is used up by the save it allowed. Codes are stored hashed,
 * expire after CODE_MINUTES, allow MAX_WRONG_CODES tries, and can be resent after RESEND_SECONDS; sends are capped per
 * destination and per requester each hour so the form can never be used to drain SMS credits or flood a mailbox.
 * The Administrator's notification power switches do not apply to codes (SMS_DRY_RUN / TRACKNGO_EMAIL_ENABLED do:
 * in simulation the code is written to the application log instead).
 */
class ContactVerificationService
{
    public const CODE_MINUTES = 10;

    /** A verified contact must be saved within this many minutes */
    public const VALID_MINUTES = 30;

    public const RESEND_SECONDS = 60;

    private const MAX_WRONG_CODES = 5;

    private const MAX_SENDS_PER_DESTINATION_PER_HOUR = 5;

    private const MAX_SENDS_PER_REQUESTER_PER_HOUR = 30;

    /** Form field of each channel */
    public const FIELDS = [ContactVerification::EMAIL => 'email', ContactVerification::SMS => 'mobile_number'];

    public function __construct(
        protected SmsService $sms,
        protected EmailService $emails
    ) {}

    /**
     * Send a new code. $ignoreUserId: the account being edited, whose own current number / address is not "taken".
     *
     * @return array{destination: string, resend_in: int, expires_in: int, simulated: bool}
     */
    public function send(User $actor, string $channel, mixed $value, ?int $ignoreUserId = null): array
    {
        $field = self::FIELDS[$channel];
        $destination = $this->validDestination($channel, $value, $ignoreUserId);

        $pending = $this->latest($actor, $channel, $destination);
        if ($pending && $pending->last_sent_at->gt(now()->subSeconds(self::RESEND_SECONDS))) {
            $wait = self::RESEND_SECONDS - (int) $pending->last_sent_at->diffInSeconds(now(), true);
            throw ValidationException::withMessages([$field => 'A code was just sent. You can send another in ' . max(1, $wait) . ' seconds.']);
        }
        $destinationKey = "contact-verify:{$channel}:" . sha1($destination);
        $requesterKey = "contact-verify:by:{$actor->id}";
        if (RateLimiter::tooManyAttempts($destinationKey, self::MAX_SENDS_PER_DESTINATION_PER_HOUR)
            || RateLimiter::tooManyAttempts($requesterKey, self::MAX_SENDS_PER_REQUESTER_PER_HOUR)) {
            throw ValidationException::withMessages([$field => 'Too many codes were sent. Please try again later.']);
        }

        $code = str_pad((string) random_int(0, 999999), 6, '0', STR_PAD_LEFT);
        $fresh = [
            'code_hash'    => Hash::make($code),
            'attempts'     => 0,
            'expires_at'   => now()->addMinutes(self::CODE_MINUTES),
            'last_sent_at' => now(),
        ];
        $row = $pending && !$pending->verified_at
            ? tap($pending)->update($fresh + ['sends' => $pending->sends + 1])
            : ContactVerification::create($fresh + ['channel' => $channel, 'destination' => $destination, 'requested_by' => $actor->id, 'sends' => 1]);

        $result = $channel === ContactVerification::SMS
            ? $this->sms->sendVerificationCode($destination, $code, $row->id, $row->sends, $actor->id)
            : $this->mailCode($destination, $code);

        if (!$result['ok']) {
            $row->update(['expires_at' => now()]);
            throw ValidationException::withMessages([$field => $result['error']]);
        }
        if (($result['code'] ?? $code) !== $code) {
            $row->update(['code_hash' => Hash::make($result['code'])]);
        }
        RateLimiter::hit($destinationKey, 3600);
        RateLimiter::hit($requesterKey, 3600);

        return [
            'destination' => $destination,
            'resend_in'   => self::RESEND_SECONDS,
            'expires_in'  => self::CODE_MINUTES * 60,
            'simulated'   => $result['simulated'],
        ];
    }

    /** Check the code typed in; marks the contact verified for $actor */
    public function check(User $actor, string $channel, mixed $value, mixed $code): void
    {
        $field = self::FIELDS[$channel];
        $destination = $this->normalize($channel, $value);
        $row = $destination ? $this->latest($actor, $channel, $destination) : null;
        $code = preg_replace('/\D/', '', (string) $code);

        if (!$row || $row->verified_at || $row->expires_at->isPast()) {
            throw ValidationException::withMessages([$field => 'This code has expired. Send a new one.']);
        }
        if ($row->attempts >= self::MAX_WRONG_CODES) {
            throw ValidationException::withMessages([$field => 'Too many wrong codes. Send a new one.']);
        }
        if (strlen($code) !== 6 || !Hash::check($code, $row->code_hash)) {
            $row->increment('attempts');
            $left = self::MAX_WRONG_CODES - $row->attempts;
            throw ValidationException::withMessages([$field => $left > 0
                ? "The code is not correct. {$left} " . ($left === 1 ? 'try' : 'tries') . ' left.'
                : 'Too many wrong codes. Send a new one.']);
        }

        $row->update(['verified_at' => now()]);
    }

    public function isVerified(User $actor, string $channel, string $destination): bool
    {
        return ContactVerification::where('requested_by', $actor->id)
            ->where('channel', $channel)
            ->where('destination', $destination)
            ->whereNotNull('verified_at')
            ->whereNull('consumed_at')
            ->where('verified_at', '>=', now()->subMinutes(self::VALID_MINUTES))
            ->exists();
    }

    /**
     * Refuse to save a contact $actor has not verified: every one given for a new account ($account null), or only
     * the ones that differ from the account's current values when it is edited.
     *
     * @param  array<string, mixed>  $values  validated form data ('email', 'mobile_number')
     */
    public function ensureVerified(User $actor, array $values, ?User $account = null): void
    {
        $errors = [];
        foreach ($this->changed($values, $account) as $channel => $destination) {
            if (!$this->isVerified($actor, $channel, $destination)) {
                $errors[self::FIELDS[$channel]] = $channel === ContactVerification::EMAIL
                    ? 'Verify this email address with the code sent to it before saving.'
                    : 'Verify this mobile number with the code sent to it before saving.';
            }
        }
        if ($errors) {
            throw ValidationException::withMessages($errors);
        }
    }

    /** The verifications that allowed this save are used up */
    public function consume(User $actor, array $values): void
    {
        foreach ($this->changed($values, null) as $channel => $destination) {
            ContactVerification::where('requested_by', $actor->id)
                ->where('channel', $channel)
                ->where('destination', $destination)
                ->whereNotNull('verified_at')
                ->whereNull('consumed_at')
                ->update(['consumed_at' => now()]);
        }
    }

    /** @return array<string, string> channel => normalized value, for the contacts that are new or changed */
    private function changed(array $values, ?User $account): array
    {
        $changed = [];
        foreach (self::FIELDS as $channel => $field) {
            $value = $this->normalize($channel, $values[$field] ?? null);
            if ($value === null) {
                continue; // empty or malformed: the field's own validation reports it
            }
            if ($account && $this->normalize($channel, $account->getAttribute($field)) === $value) {
                continue;
            }
            $changed[$channel] = $value;
        }

        return $changed;
    }

    private function normalize(string $channel, mixed $value): ?string
    {
        if (!is_string($value)) {
            return null;
        }

        return $channel === ContactVerification::EMAIL ? EmailAddress::normalize($value) : PhilippineMobile::normalize($value);
    }

    /** The normalized destination, or the same validation messages the account forms show */
    private function validDestination(string $channel, mixed $value, ?int $ignoreUserId): string
    {
        $field = self::FIELDS[$channel];
        $input = $channel === ContactVerification::EMAIL ? EmailAddress::normalizeInput($value) : PhilippineMobile::normalizeInput($value);

        $rules = $channel === ContactVerification::EMAIL
            ? ['required', 'string', EmailAddress::RULE, 'max:100', Rule::unique('users', 'email')->ignore($ignoreUserId)]
            : PhilippineMobileNumber::forAccount($ignoreUserId);
        Validator::make([$field => $input], [$field => $rules], PhilippineMobileNumber::accountMessages() + [
            'email.required' => 'Enter the email address first.',
            'email.email'    => 'Please enter a valid email address.',
            'email.unique'   => 'This email address is already registered to another account.',
        ])->validate();

        $destination = (string) $this->normalize($channel, $input);
        if ($channel === ContactVerification::EMAIL && $this->emails->blocked($destination)) {
            throw ValidationException::withMessages([$field => 'This email domain cannot receive TrackNGo email. Use a real address.']);
        }

        return $destination;
    }

    private function latest(User $actor, string $channel, string $destination): ?ContactVerification
    {
        return ContactVerification::where('requested_by', $actor->id)
            ->where('channel', $channel)
            ->where('destination', $destination)
            ->whereNull('consumed_at')
            ->orderByDesc('id')
            ->first();
    }

    /** @return array{ok: bool, simulated: bool, code: ?string, error: ?string} */
    private function mailCode(string $address, string $code): array
    {
        if (!$this->emails->configured()) {
            Log::info("Email simulation: verification code {$code} for {$address}");

            return ['ok' => true, 'simulated' => true, 'code' => $code, 'error' => null];
        }
        if (!$this->emails->mailerConfigured()) {
            return ['ok' => false, 'simulated' => false, 'code' => null, 'error' => 'Email sending is not set up on the server.'];
        }

        try {
            Mail::to($address)->send(new VerificationCodeMail($code, self::CODE_MINUTES));

            return ['ok' => true, 'simulated' => false, 'code' => $code, 'error' => null];
        } catch (TransportExceptionInterface $e) {
            Log::warning('Verification email failed', ['smtp_code' => $e->getCode()]);

            return ['ok' => false, 'simulated' => false, 'code' => null, 'error' => (int) $e->getCode() >= 500 && !in_array((int) $e->getCode(), [530, 534, 535], true)
                ? 'The mail server refused this address. Check it and try again.'
                : 'The code could not be emailed right now. Try again in a moment.'];
        } catch (Throwable $e) {
            Log::error('Verification email crashed', ['error' => $e->getMessage()]);

            return ['ok' => false, 'simulated' => false, 'code' => null, 'error' => 'The code could not be emailed right now. Try again in a moment.'];
        }
    }
}
