<?php

namespace App\Services;

use App\Models\Document;
use App\Models\SmsNotification;
use App\Models\SystemSetting;
use App\Support\PhilippineMobile;
use Illuminate\Database\UniqueConstraintViolationException;
use Illuminate\Http\Client\ConnectionException;
use Illuminate\Http\Client\Response;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\RateLimiter;
use Illuminate\Support\Str;
use Throwable;

use function Illuminate\Support\defer;

/**
 * The only place TrackNGo talks to Semaphore. Every SMS goes through notify(), which enforces, in order:
 *   1. idempotency: one SMS per event_key, ever (a repeated event, page refresh or scheduler run is ignored)
 *   2. a valid Philippine mobile number
 *   3. the loop guard: a burst of texts about one document to one number is stopped (a bug, never normal use)
 *   4. the switches: SMS_ENABLED=false or SMS_DRY_RUN=true only log a "simulated" SMS; the Administrator's power
 *      switch (System Configuration) records it as "disabled"
 * and records the outcome in sms_notifications. There is no daily quota: each SMS goes out right after the response
 * (or command) has finished, paced below Semaphore's per-minute limit, retries with backoff up to SMS_MAX_ATTEMPTS on
 * the same record, and never throws: an SMS problem must not stop the document workflow that triggered it.
 * Verification codes (sendVerificationCode) skip the power switch and go through Semaphore's OTP route.
 */
class SmsService
{
    /** Our own ceiling, below Semaphore's 120 message calls per minute */
    private const API_CALLS_PER_MINUTE = 100;

    /** Loop guard: at most this many texts about one document to one number ... */
    private const LOOP_GUARD_MAX = 5;

    /** ... within this many minutes */
    private const LOOP_GUARD_MINUTES = 10;

    private const MAX_LENGTH = 160;

    /** notification_type of a verification code (an account's mobile number being checked) */
    public const VERIFICATION = 'verification_code';

    /** notification_type of a forgot-password code */
    public const PASSWORD_RESET = 'password_reset_code';

    private const SWITCHED_OFF = 'SMS notifications are switched off in System Configuration.';

    private const BALANCE_CACHE_KEY = 'semaphore:credit-balance';

    /** Minutes to wait before retry n (after a timeout, network error, 429 or 5xx) */
    private const BACKOFF_MINUTES = [1 => 1, 2 => 5, 3 => 15];

    public function notify(
        string $type,
        string $eventKey,
        ?string $number,
        string $recipientName,
        string $message,
        ?Document $document = null,
        ?int $userId = null,
    ): ?SmsNotification {
        try {
            return $this->record($type, $eventKey, $number, $recipientName, $message, $document, $userId);
        } catch (Throwable $e) {
            Log::error('SMS could not be processed', ['event_key' => $eventKey, 'type' => $type, 'error' => $this->scrub($e->getMessage())]);

            return null;
        }
    }

    /** SMS_ENABLED=false or SMS_DRY_RUN=true: nothing is sent to Semaphore and no credits are used. */
    public function simulating(): bool
    {
        return !config('services.sms.enabled') || (bool) config('services.sms.dry_run');
    }

    /** The Administrator's power switch for document SMS (System Configuration) */
    public function switchedOn(): bool
    {
        return SystemSetting::smsOn();
    }

    /**
     * Try to deliver one queued SMS. Safe to call twice for the same record (only one call can claim it).
     */
    public function attempt(int $id): void
    {
        try {
            $claimed = SmsNotification::whereKey($id)
                ->where('status', SmsNotification::QUEUED)
                ->where('attempts', '<', $this->maxAttempts())
                ->where(fn ($q) => $q->whereNull('next_attempt_at')->orWhere('next_attempt_at', '<=', now()))
                ->update(['status' => SmsNotification::SENDING, 'attempts' => DB::raw('attempts + 1'), 'updated_at' => now()]);
            if ($claimed !== 1) {
                return;
            }
            $sms = SmsNotification::findOrFail($id);

            // The switches are checked again at send time, so turning SMS off also stops anything still waiting
            if (!$this->switchedOn() && !in_array($sms->notification_type, [self::VERIFICATION, self::PASSWORD_RESET], true)) {
                $sms->update(['status' => SmsNotification::DISABLED, 'next_attempt_at' => null, 'error_message' => self::SWITCHED_OFF]);

                return;
            }
            if ($this->simulating()) {
                $sms->update(['status' => SmsNotification::SIMULATED, 'simulation' => true, 'next_attempt_at' => null]);

                return;
            }
            if (!$this->apiKey()) {
                $this->fail($sms, 'SEMAPHORE_API_KEY is not set.');

                return;
            }
            if (!RateLimiter::attempt('semaphore:messages', self::API_CALLS_PER_MINUTE, fn () => true, 60)) {
                // Our own per-minute ceiling is reached: give the attempt back and try again in a minute
                $sms->update(['status' => SmsNotification::QUEUED, 'attempts' => $sms->attempts - 1, 'next_attempt_at' => now()->addMinute()]);

                return;
            }

            $this->deliver($sms);
        } catch (Throwable $e) {
            Log::error('SMS attempt crashed', ['sms_id' => $id, 'error' => $this->scrub($e->getMessage())]);
        }
    }

    /**
     * Send every queued SMS that is due (first attempts that were spaced out, and retries). Run by
     * `php artisan sms:send-pending` every minute from the scheduler.
     */
    public function sendDue(int $limit = 50): int
    {
        // A send that died half-way may already have reached Semaphore: never resend it (no duplicate SMS)
        SmsNotification::where('status', SmsNotification::SENDING)
            ->where('updated_at', '<', now()->subMinutes(10))
            ->update(['status' => SmsNotification::FAILED, 'error_message' => 'Interrupted while sending; not retried to avoid a duplicate SMS.']);

        $ids = SmsNotification::where('status', SmsNotification::QUEUED)
            ->where('attempts', '<', $this->maxAttempts())
            ->where(fn ($q) => $q->whereNull('next_attempt_at')->orWhere('next_attempt_at', '<=', now()))
            ->orderBy('next_attempt_at')
            ->limit($limit)
            ->pluck('id');

        foreach ($ids as $id) {
            $this->attempt($id);
        }

        return $ids->count();
    }

    /**
     * Credit balance from Semaphore's account endpoint, cached for 5 minutes. That endpoint allows only
     * 2 requests per minute, so a failed lookup is not retried for 30 seconds. Null when unavailable.
     */
    public function creditBalance(): ?float
    {
        if (!$this->apiKey()) {
            return null;
        }
        $cached = Cache::get(self::BALANCE_CACHE_KEY);
        if ($cached !== null) {
            return (float) $cached;
        }
        if (!Cache::add(self::BALANCE_CACHE_KEY . ':lock', true, 30)) {
            return null;
        }

        try {
            $response = $this->http()->get($this->baseUrl() . '/account', ['apikey' => $this->apiKey()]);
            $balance = $response->successful() ? $response->json('credit_balance') : null;
            if (is_numeric($balance)) {
                Cache::put(self::BALANCE_CACHE_KEY, (float) $balance, now()->addMinutes(5));

                return (float) $balance;
            }
            Log::warning('Semaphore credit balance unavailable', ['http_status' => $response->status()]);
        } catch (Throwable $e) {
            Log::warning('Semaphore credit balance unavailable', ['error' => $this->scrub($e->getMessage())]);
        }

        return null;
    }

    private function record(string $type, string $eventKey, ?string $number, string $recipientName, string $message, ?Document $document, ?int $userId): ?SmsNotification
    {
        if (SmsNotification::where('event_key', $eventKey)->exists()) {
            Log::info('SMS not repeated: event already handled', ['event_key' => $eventKey]);

            return null;
        }

        $local = PhilippineMobile::normalize($number);
        $loop = $local ? $this->loopGuard($local, $document) : null;
        [$status, $error] = match (true) {
            $local === null       => [SmsNotification::INVALID_NUMBER, 'No valid Philippine mobile number on file.'],
            !$this->switchedOn()  => [SmsNotification::DISABLED, self::SWITCHED_OFF],
            $loop !== null        => [SmsNotification::SKIPPED, $loop],
            $this->simulating()   => [SmsNotification::SIMULATED, null],
            default               => [SmsNotification::QUEUED, null],
        };

        try {
            $sms = SmsNotification::create([
                'event_key'         => $eventKey,
                'notification_type' => $type,
                'document_id'       => $document?->document_id,
                'document_ref'      => $document ? ($document->reference_number ?: $document->tracking_number) : null,
                'user_id'           => $userId,
                'recipient_name'    => mb_substr($recipientName, 0, 255),
                'mobile_number'     => $local ?? mb_substr(trim((string) $number), 0, 50),
                'message'           => $this->safeMessage($message),
                'provider'          => 'semaphore',
                'status'            => $status,
                'simulation'        => $status === SmsNotification::SIMULATED,
                'next_attempt_at'   => $status === SmsNotification::QUEUED ? now() : null,
                'error_message'     => $error,
            ]);
        } catch (UniqueConstraintViolationException) {
            // A concurrent request or run recorded the same event first
            return null;
        }

        Log::info('SMS notification recorded', [
            'sms_id' => $sms->id, 'type' => $type, 'document_id' => $sms->document_id, 'user_id' => $userId, 'status' => $status,
        ]);

        if ($status === SmsNotification::QUEUED) {
            // Right after the response / command has finished, so the user never waits on Semaphore
            defer(fn () => $this->attempt($sms->id), 'sms:' . $sms->id);
        }

        return $sms;
    }

    /**
     * Loop protection instead of a daily quota: normal work never texts one number about one document more than a
     * handful of times in a few minutes, so a burst like that can only be a fault (an action repeating itself).
     */
    private function loopGuard(string $local, ?Document $document): ?string
    {
        if (!$document) {
            return null;
        }
        $recent = SmsNotification::where('mobile_number', $local)
            ->where('document_id', $document->document_id)
            ->whereIn('status', SmsNotification::COUNTED_STATUSES)
            ->where('created_at', '>=', now()->subMinutes(self::LOOP_GUARD_MINUTES))
            ->count();

        return $recent >= self::LOOP_GUARD_MAX
            ? 'Loop guard: ' . self::LOOP_GUARD_MAX . ' texts about this document to this number within ' . self::LOOP_GUARD_MINUTES . ' minutes.'
            : null;
    }

    /**
     * Send a one-time code now (someone is waiting for it), through Semaphore's OTP route, which is not delayed
     * behind regular traffic (2 credits per message): account verification codes, and forgot-password codes
     * ($type PASSWORD_RESET). The power switch does not apply; SMS_ENABLED / SMS_DRY_RUN do: in simulation nothing is
     * sent and the code is written to the application log. The log row in sms_notifications never shows the code.
     *
     * @return array{ok: bool, simulated: bool, code: ?string, error: ?string} code: the code Semaphore actually sent
     */
    public function sendVerificationCode(string $local, string $code, int $verificationId, int $send, ?int $userId = null, string $type = self::VERIFICATION): array
    {
        $template = $type === self::PASSWORD_RESET
            ? 'Your TrackNGo password reset code is {otp}. It is valid for 10 minutes. Do not share it with anyone.'
            : 'Your TrackNGo verification code is {otp}. It is valid for 10 minutes.';
        $masked = str_replace('{otp}', '******', $template);
        $record = fn (string $status, ?string $error = null, ?string $messageId = null) => SmsNotification::create([
            'event_key'           => ($type === self::PASSWORD_RESET ? 'password-reset' : 'verification') . ":{$verificationId}:{$send}",
            'notification_type'   => $type,
            'user_id'             => $userId,
            'recipient_name'      => $type === self::PASSWORD_RESET ? 'Password reset code' : 'Verification code',
            'mobile_number'       => $local,
            'message'             => $masked,
            'provider'            => 'semaphore',
            'provider_message_id' => $messageId,
            'status'              => $status,
            'simulation'          => $status === SmsNotification::SIMULATED,
            'attempts'            => $status === SmsNotification::SIMULATED ? 0 : 1,
            'error_message'       => $error ? mb_substr($this->scrub($error), 0, 255) : null,
            'sent_at'             => in_array($status, [SmsNotification::PENDING, SmsNotification::SENT], true) ? now() : null,
        ]);

        try {
            if ($this->simulating()) {
                $record(SmsNotification::SIMULATED);
                Log::info("SMS simulation: verification code {$code} for {$local}");

                return ['ok' => true, 'simulated' => true, 'code' => $code, 'error' => null];
            }
            if (!$this->apiKey()) {
                $record(SmsNotification::FAILED, 'SEMAPHORE_API_KEY is not set.');

                return ['ok' => false, 'simulated' => false, 'code' => null, 'error' => 'SMS sending is not set up on the server.'];
            }

            $response = $this->http()->asForm()->post($this->baseUrl() . '/otp', array_filter([
                'apikey'     => $this->apiKey(),
                'number'     => PhilippineMobile::toInternational($local),
                'message'    => $template,
                'code'       => $code,
                'sendername' => config('services.semaphore.sender_name') ?: null,
            ]));
            $accepted = $response->successful() ? ($response->json()[0] ?? null) : null;
            if (!is_array($accepted) || empty($accepted['message_id'])) {
                $reason = "Semaphore refused the code (HTTP {$response->status()}): " . $this->providerError($response);
                $record(SmsNotification::FAILED, $reason);
                Log::warning('Verification SMS failed', ['verification_id' => $verificationId, 'error' => $this->scrub($reason)]);

                return ['ok' => false, 'simulated' => false, 'code' => null, 'error' => $this->accountProblem($response)
                    ?? 'The code could not be sent to this number. Check it and try again.'];
            }

            $record(strtolower((string) ($accepted['status'] ?? '')) === 'sent' ? SmsNotification::SENT : SmsNotification::PENDING, null, (string) $accepted['message_id']);
            // Semaphore puts the code it sent in the reply (as a number, so a leading zero is lost); it is ours unless
            // the route ignored the "code" field and made its own
            $returned = $accepted['code'] ?? null;
            $sentCode = is_numeric($returned) && (int) $returned !== (int) $code
                ? str_pad((string) (int) $returned, strlen($code), '0', STR_PAD_LEFT)
                : $code;

            return ['ok' => true, 'simulated' => false, 'code' => $sentCode, 'error' => null];
        } catch (ConnectionException $e) {
            $record(SmsNotification::FAILED, 'Could not reach Semaphore: ' . $e->getMessage());

            return ['ok' => false, 'simulated' => false, 'code' => null, 'error' => 'The SMS service could not be reached. Try again in a moment.'];
        } catch (Throwable $e) {
            Log::error('Verification SMS crashed', ['verification_id' => $verificationId, 'error' => $this->scrub($e->getMessage())]);

            return ['ok' => false, 'simulated' => false, 'code' => null, 'error' => 'The code could not be sent. Try again in a moment.'];
        }
    }

    private function deliver(SmsNotification $sms): void
    {
        try {
            $response = $this->http()->asForm()->post($this->baseUrl() . '/messages', array_filter([
                'apikey'     => $this->apiKey(),
                'number'     => PhilippineMobile::toInternational($sms->mobile_number),
                'message'    => $sms->message,
                'sendername' => config('services.semaphore.sender_name') ?: null,
            ]));
        } catch (ConnectionException $e) {
            $this->retryOrFail($sms, 'Could not reach Semaphore: ' . $e->getMessage());

            return;
        }

        $accepted = $response->successful() ? ($response->json()[0] ?? null) : null;
        $refused = !is_array($accepted) || empty($accepted['message_id']);

        // Semaphore answers "no approved sender name" with HTTP 500, but it is not an outage: a retry would fail too
        if (($response->status() === 429 || $response->serverError()) && !($refused && $this->accountProblem($response))) {
            $this->retryOrFail($sms, "Semaphore HTTP {$response->status()}: " . $this->providerError($response));

            return;
        }

        if ($refused) {
            // Invalid key, no credits, no approved sender name, rejected number, ... retrying would not help
            $this->fail($sms, "Semaphore rejected the message (HTTP {$response->status()}): " . $this->providerError($response));

            return;
        }

        $status = match (strtolower((string) ($accepted['status'] ?? ''))) {
            'sent'     => SmsNotification::SENT,
            'failed'   => SmsNotification::FAILED,
            'refunded' => SmsNotification::REFUNDED,
            default    => SmsNotification::PENDING, // Queued / Pending at Semaphore
        };
        $sms->update([
            'status'              => $status,
            'provider_message_id' => (string) $accepted['message_id'],
            'sent_at'             => now(),
            'next_attempt_at'     => null,
            'error_message'       => $status === SmsNotification::FAILED ? 'Semaphore reported the message as failed.' : null,
        ]);
        Log::info('SMS accepted by Semaphore', [
            'sms_id' => $sms->id, 'document_id' => $sms->document_id, 'user_id' => $sms->user_id,
            'type' => $sms->notification_type, 'provider_message_id' => $sms->provider_message_id, 'status' => $status,
        ]);
    }

    private function retryOrFail(SmsNotification $sms, string $reason): void
    {
        if ($sms->attempts >= $this->maxAttempts()) {
            $this->fail($sms, $reason . " (gave up after {$sms->attempts} attempts)");

            return;
        }
        $sms->update([
            'status'          => SmsNotification::QUEUED,
            'next_attempt_at' => now()->addMinutes(self::BACKOFF_MINUTES[$sms->attempts] ?? 15),
            'error_message'   => mb_substr($this->scrub($reason), 0, 255),
        ]);
        Log::warning('SMS attempt failed, will retry', ['sms_id' => $sms->id, 'attempts' => $sms->attempts, 'error' => $this->scrub($reason)]);
    }

    private function fail(SmsNotification $sms, string $reason): void
    {
        $sms->update([
            'status'          => SmsNotification::FAILED,
            'next_attempt_at' => null,
            'error_message'   => mb_substr($this->scrub($reason), 0, 255),
        ]);
        Log::warning('SMS failed', [
            'sms_id' => $sms->id, 'document_id' => $sms->document_id, 'user_id' => $sms->user_id,
            'type' => $sms->notification_type, 'error' => $this->scrub($reason),
        ]);
    }

    /**
     * A refusal caused by the Semaphore account (no approved sender name, no credits, a wrong API key) rather than by
     * the number: every SMS fails the same way until the account is fixed, so the person sending is told why.
     */
    private function accountProblem(Response $response): ?string
    {
        $text = strtolower($this->providerError($response));

        return match (true) {
            str_contains($text, 'sender name') || str_contains($text, 'sendername') => 'SMS cannot be sent yet: the Semaphore sender name is not approved.',
            str_contains($text, 'balance') || str_contains($text, 'credit')          => 'SMS cannot be sent: the Semaphore account has no credits left.',
            str_contains($text, 'apikey') || str_contains($text, 'api key')         => 'SMS cannot be sent: the Semaphore API key is not valid.',
            default                                                                 => null,
        };
    }

    /** Readable error text from a Semaphore response (JSON errors flattened), with the key removed. */
    private function providerError(Response $response): string
    {
        $json = $response->json();
        $text = is_array($json) ? implode(' ', array_map(fn ($v) => is_scalar($v) ? (string) $v : '', \Illuminate\Support\Arr::flatten($json))) : $response->body();

        return Str::limit($this->scrub(trim($text)) ?: 'no details', 180);
    }

    /**
     * Plain ASCII (GSM-7): accents are transliterated and emoji / Unicode dropped, because Unicode cuts an
     * SMS to 70 characters and costs more credits. Capped at 160 characters (one credit). Semaphore
     * silently ignores messages that start with "TEST", so such a message gets a "TrackNGo:" prefix.
     */
    private function safeMessage(string $message): string
    {
        $text = preg_replace('/[^\x20-\x7E]|[\[\]{}\\\\^~|]/', '', Str::ascii($message));
        $text = trim(preg_replace('/\s+/', ' ', $text));
        if (stripos($text, 'test') === 0) {
            $text = 'TrackNGo: ' . $text;
        }

        return mb_substr($text, 0, self::MAX_LENGTH);
    }

    /** Never let the API key reach a log line or the database. */
    private function scrub(string $text): string
    {
        $key = (string) $this->apiKey();

        return $key !== '' ? str_replace($key, '[redacted]', $text) : $text;
    }

    private function http()
    {
        return Http::acceptJson()
            ->connectTimeout((int) config('services.semaphore.connect_timeout', 5))
            ->timeout((int) config('services.semaphore.timeout', 10));
    }

    private function apiKey(): ?string
    {
        return config('services.semaphore.api_key') ?: null;
    }

    private function baseUrl(): string
    {
        return rtrim((string) config('services.semaphore.base_url'), '/');
    }

    private function maxAttempts(): int
    {
        return max(1, (int) config('services.sms.max_attempts'));
    }
}
