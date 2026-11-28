<?php

namespace App\Services\Email;

use App\Jobs\SendEmailNotification;
use App\Mail\DocumentNotificationMail;
use App\Models\Document;
use App\Models\DocumentClient;
use App\Models\EmailNotification;
use App\Models\SystemSetting;
use App\Models\User;
use App\Support\EmailAddress;
use Illuminate\Database\UniqueConstraintViolationException;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Mail;
use Illuminate\Support\Str;
use Illuminate\Validation\ValidationException;
use Symfony\Component\Mailer\Exception\TransportExceptionInterface;
use Throwable;

use function Illuminate\Support\defer;

/**
 * The only place TrackNGo sends email. Every email goes through notify(), which enforces, in order:
 *   1. idempotency: one email per event_key, ever (a repeated action, a retried job or another scheduler run is ignored)
 *   2. the switches: TRACKNGO_EMAIL_ENABLED=false, or the Administrator's power switch (System Configuration) turned
 *      off, records the event as "disabled" and sends nothing
 *   3. a well-formed address that is not on a placeholder domain (TRACKNGO_EMAIL_BLOCKED_DOMAINS)
 *   4. the loop guard: a burst of emails about one document to one address is stopped (a bug, never normal use)
 * and records the outcome in email_notifications. There is no daily quota: each email is sent right after the
 * transaction commits and the response (or command) has finished, so the workflow never waits on the mail server and
 * the recipient gets it within seconds. Temporary failures are retried by the queue (SendEmailNotification) with
 * backoff up to TRACKNGO_EMAIL_MAX_ATTEMPTS; permanent ones (refused recipient, wrong SMTP login) are not; the
 * provider's own daily limit holds mail back instead of losing it. Nothing here throws into the workflow.
 */
class EmailService
{
    /** Loop guard: at most this many emails about one document to one address ... */
    private const LOOP_GUARD_MAX = 5;

    /** ... within this many minutes */
    private const LOOP_GUARD_MINUTES = 10;

    /** Minutes to wait before retry n after a temporary failure (timeout, network error, 4xx reply) */
    private const BACKOFF_MINUTES = [1 => 1, 2 => 5, 3 => 15];

    /** A send still "sending" after this many minutes was interrupted (worker stopped half-way) */
    private const STUCK_AFTER_MINUTES = 10;

    /** Hours to hold mail back after the provider reports its own sending limit (Gmail counts a rolling day) */
    private const PROVIDER_LIMIT_HOURS = 24;

    /** Deferred emails released per run of email:send-pending */
    private const RELEASE_BATCH = 50;

    /**
     * @param  array{lines: string[], action_url?: ?string, action_text?: ?string}  $content
     */
    public function notify(
        string $type,
        string $eventKey,
        ?string $address,
        string $recipientName,
        string $recipientType,
        string $subject,
        array $content,
        ?Document $document = null,
        ?int $userId = null,
    ): ?EmailNotification {
        try {
            return $this->record($type, $eventKey, $address, $recipientName, $recipientType, $subject, $content, $document, $userId);
        } catch (Throwable $e) {
            Log::error('Email could not be processed', ['event_key' => $eventKey, 'type' => $type, 'error' => $this->scrub($e->getMessage())]);

            return null;
        }
    }

    /** Document emails go out: TRACKNGO_EMAIL_ENABLED and the Administrator's power switch are both on */
    public function enabled(): bool
    {
        return $this->configured() && $this->switchedOn();
    }

    /** TRACKNGO_EMAIL_ENABLED (.env): off means no email of any kind leaves the server */
    public function configured(): bool
    {
        return (bool) config('services.email.enabled');
    }

    /** The Administrator's power switch for document emails (System Configuration) */
    public function switchedOn(): bool
    {
        return SystemSetting::emailOn();
    }

    /** Why document emails are off, for the log row and the dashboard */
    public function offReason(): string
    {
        return $this->configured()
            ? 'Email notifications are switched off in System Configuration.'
            : 'Email notifications are turned off (TRACKNGO_EMAIL_ENABLED=false).';
    }

    /** Placeholder domains of demo accounts (and their subdomains) are never emailed */
    public function blocked(string $address): bool
    {
        $domain = EmailAddress::domain($address);

        foreach ((array) config('services.email.blocked_domains', []) as $blocked) {
            if ($domain === $blocked || str_ends_with($domain, '.' . $blocked)) {
                return true;
            }
        }

        return false;
    }

    /** An SMTP mailer needs its host, username and password; the log and array mailers need nothing. */
    public function mailerConfigured(): bool
    {
        $config = (array) config('mail.mailers.' . config('mail.default'), []);
        if (($config['transport'] ?? null) !== 'smtp' || filled($config['url'] ?? null)) {
            return true;
        }

        return filled($config['host'] ?? null) && filled($config['username'] ?? null) && filled($config['password'] ?? null);
    }

    /**
     * Send one queued email (called by the SendEmailNotification job). Returns the seconds to wait before the job
     * tries again after a temporary failure, otherwise null. Safe to run twice: only one run can claim the record.
     */
    public function attempt(int $id): ?int
    {
        try {
            $claimed = EmailNotification::whereKey($id)
                ->where('status', EmailNotification::QUEUED)
                ->update(['status' => EmailNotification::SENDING, 'attempts' => DB::raw('attempts + 1'), 'next_attempt_at' => null, 'updated_at' => now()]);
            if ($claimed !== 1) {
                return null;
            }
            $email = EmailNotification::findOrFail($id);

            // Checked again at send time, so turning email off also stops anything still waiting
            if (!$this->enabled()) {
                $email->update(['status' => EmailNotification::DISABLED, 'error_message' => 'Turned off before it was sent. ' . $this->offReason()]);

                return null;
            }
            if (!$this->mailerConfigured()) {
                $this->fail($email, 'SMTP is not set up: MAIL_HOST, MAIL_USERNAME and MAIL_PASSWORD are required.');

                return null;
            }

            return $this->deliver($email);
        } catch (Throwable $e) {
            // The record stays "sending" and is marked failed by the next email:send-pending run
            Log::error('Email attempt crashed', ['email_id' => $id, 'error' => $this->scrub($e->getMessage())]);

            return null;
        }
    }

    /**
     * Run every minute by `email:send-pending`: emails held back by the provider's sending limit go out once its wait
     * is over (oldest first), emails whose after-response send never ran (the process stopped) are handed to the
     * queue, and a send interrupted half-way is marked failed rather than resent, because it may already have arrived.
     */
    public function sendDeferred(): int
    {
        EmailNotification::where('status', EmailNotification::SENDING)
            ->where('updated_at', '<', now()->subMinutes(self::STUCK_AFTER_MINUTES))
            ->update([
                'status'        => EmailNotification::FAILED,
                'error_message' => 'Interrupted while sending; not resent automatically in case it already arrived. Use Retry if it did not.',
                'updated_at'    => now(),
            ]);

        if (!$this->enabled()) {
            return 0;
        }

        // A first attempt that should have run right after its request but did not (no retry was ever scheduled)
        EmailNotification::where('status', EmailNotification::QUEUED)
            ->where('attempts', 0)
            ->whereNull('next_attempt_at')
            ->where('updated_at', '<', now()->subMinutes(2))
            ->orderBy('id')
            ->limit(self::RELEASE_BATCH)
            ->pluck('id')
            ->each(function (int $id) {
                if (EmailNotification::whereKey($id)->where('status', EmailNotification::QUEUED)->where('attempts', 0)->whereNull('next_attempt_at')
                    ->update(['next_attempt_at' => now(), 'updated_at' => now()]) === 1) {
                    SendEmailNotification::dispatch($id);
                }
            });

        $ids = EmailNotification::where('status', EmailNotification::DEFERRED)
            ->where(fn ($q) => $q->whereNull('next_attempt_at')->orWhere('next_attempt_at', '<=', now()))
            ->orderBy('id')
            ->limit(self::RELEASE_BATCH)
            ->pluck('id');

        $released = 0;
        foreach ($ids as $id) {
            $claimed = EmailNotification::whereKey($id)->where('status', EmailNotification::DEFERRED)
                ->update(['status' => EmailNotification::QUEUED, 'next_attempt_at' => null, 'error_message' => null, 'updated_at' => now()]);
            if ($claimed === 1) {
                SendEmailNotification::dispatch($id);
                $released++;
            }
        }

        return $released;
    }

    /**
     * The administrator's Retry on a failed, skipped or invalid-address email. The address is read again from the
     * account or the client record, so an address corrected since is used, and the email is queued once more.
     */
    public function retry(EmailNotification $email): EmailNotification
    {
        if (!in_array($email->status, EmailNotification::RETRYABLE, true)) {
            throw ValidationException::withMessages(['email' => 'Only failed, skipped or invalid-address emails can be retried.']);
        }
        if (!$this->enabled()) {
            throw ValidationException::withMessages(['email' => $this->offReason()]);
        }

        $onFile = $this->addressOnFile($email);
        $address = EmailAddress::normalize($onFile);
        [$status, $error] = match (true) {
            $address === null        => [EmailNotification::INVALID_EMAIL, 'Still no valid email address on file. Correct it first, then retry.'],
            $this->blocked($address) => [EmailNotification::SKIPPED, $this->blockedMessage()],
            default                  => [EmailNotification::QUEUED, null],
        };

        $email->update([
            'recipient_email' => $address ?? $this->rawAddress($onFile),
            'status'          => $status,
            'attempts'        => 0,
            'next_attempt_at' => null,
            'error_message'   => $error,
        ]);
        Log::info('Email retried by an administrator', ['email_id' => $email->id, 'status' => $status]);

        if ($status === EmailNotification::QUEUED) {
            $this->sendSoon($email->id);
        }

        return $email;
    }

    /** The send job stopped for good (timed out / killed): the record says so instead of staying "sending". */
    public function abandon(int $id, string $reason): void
    {
        EmailNotification::whereKey($id)
            ->whereIn('status', [EmailNotification::QUEUED, EmailNotification::SENDING])
            ->update(['status' => EmailNotification::FAILED, 'error_message' => mb_substr($this->scrub($reason), 0, 255), 'updated_at' => now()]);
    }

    /** @return array{sent: int, queued: int, deferred: int, failed: int} Today's numbers for the dashboard */
    public function todaySummary(): array
    {
        $today = now()->startOfDay();

        return [
            'sent'     => EmailNotification::where('status', EmailNotification::SENT)->where('sent_at', '>=', $today)->count(),
            'queued'   => EmailNotification::whereIn('status', [EmailNotification::QUEUED, EmailNotification::SENDING])->count(),
            'deferred' => EmailNotification::where('status', EmailNotification::DEFERRED)->count(),
            'failed'   => EmailNotification::whereIn('status', [EmailNotification::FAILED, EmailNotification::INVALID_EMAIL])
                ->where('updated_at', '>=', $today)->count(),
        ];
    }

    /**
     * The first attempt runs once the workflow's transaction has committed and the response (or command) has
     * finished: the recipient gets it within seconds and nobody waits on the mail server. Only a retry after a
     * temporary failure goes through the queue, with its backoff.
     */
    private function sendSoon(int $id): void
    {
        DB::afterCommit(fn () => defer(function () use ($id) {
            $retryIn = $this->attempt($id);
            if ($retryIn !== null) {
                SendEmailNotification::dispatch($id)->delay(now()->addSeconds($retryIn));
            }
        }, 'email:' . $id));
    }

    /** @param  array{lines: string[], action_url?: ?string, action_text?: ?string}  $content */
    private function record(string $type, string $eventKey, ?string $address, string $recipientName, string $recipientType, string $subject, array $content, ?Document $document, ?int $userId): ?EmailNotification
    {
        if (EmailNotification::where('event_key', $eventKey)->exists()) {
            Log::info('Email not repeated: event already handled', ['event_key' => $eventKey]);

            return null;
        }

        $normalized = EmailAddress::normalize($address);
        [$status, $error] = $this->initialStatus($address, $normalized, $document);

        try {
            $email = EmailNotification::create([
                'event_key'         => $eventKey,
                'notification_type' => $type,
                'document_id'       => $document?->document_id,
                'document_ref'      => $document ? ($document->reference_number ?: $document->tracking_number) : null,
                'user_id'           => $userId,
                'recipient_type'    => $recipientType,
                'recipient_name'    => mb_substr($recipientName, 0, 255),
                'recipient_email'   => $normalized ?? $this->rawAddress($address),
                'subject'           => mb_substr($subject, 0, 200),
                'content'           => $content,
                'status'            => $status,
                'error_message'     => $error,
            ]);
        } catch (UniqueConstraintViolationException) {
            // A concurrent request or run recorded the same event first
            return null;
        }

        Log::info('Email notification recorded', [
            'email_id' => $email->id, 'type' => $type, 'document_id' => $email->document_id, 'user_id' => $userId, 'status' => $status,
        ]);

        if ($status === EmailNotification::QUEUED) {
            $this->sendSoon($email->id);
        }

        return $email;
    }

    /** @return array{0: string, 1: ?string} status and reason for a new email */
    private function initialStatus(?string $address, ?string $normalized, ?Document $document): array
    {
        if (!$this->enabled()) {
            return [EmailNotification::DISABLED, $this->offReason()];
        }
        if ($normalized === null) {
            return [EmailNotification::INVALID_EMAIL, blank($address) ? 'No email address on file.' : 'The email address on file is not valid.'];
        }
        if ($this->blocked($normalized)) {
            return [EmailNotification::SKIPPED, $this->blockedMessage()];
        }
        if ($loop = $this->loopGuard($normalized, $document)) {
            return [EmailNotification::SKIPPED, $loop];
        }

        return [EmailNotification::QUEUED, null];
    }

    /**
     * Loop protection instead of a daily quota: normal work never emails one address about one document more than a
     * handful of times in a few minutes, so a burst like that can only be a fault (an action repeating itself).
     */
    private function loopGuard(string $address, ?Document $document): ?string
    {
        if (!$document) {
            return null;
        }
        $recent = EmailNotification::where('recipient_email', $address)
            ->where('document_id', $document->document_id)
            ->whereIn('status', [EmailNotification::QUEUED, EmailNotification::SENDING, EmailNotification::SENT, EmailNotification::FAILED, EmailNotification::DEFERRED])
            ->where('created_at', '>=', now()->subMinutes(self::LOOP_GUARD_MINUTES))
            ->count();

        return $recent >= self::LOOP_GUARD_MAX
            ? 'Loop guard: ' . self::LOOP_GUARD_MAX . ' emails about this document to this address within ' . self::LOOP_GUARD_MINUTES . ' minutes.'
            : null;
    }

    private function deliver(EmailNotification $email): ?int
    {
        try {
            Mail::to($email->recipient_email, $email->recipient_name)->send(new DocumentNotificationMail($email));
        } catch (TransportExceptionInterface $e) {
            return $this->transportFailed($email, $e);
        } catch (Throwable $e) {
            // The message could not be built or handed over (template / configuration error): retrying would not help
            $this->fail($email, 'The email could not be prepared: ' . $this->scrub($e->getMessage(), $email->recipient_email));

            return null;
        }

        $email->update(['status' => EmailNotification::SENT, 'sent_at' => now(), 'error_message' => null]);
        Log::info('Email accepted by the mail server', [
            'email_id' => $email->id, 'type' => $email->notification_type, 'document_id' => $email->document_id, 'user_id' => $email->user_id,
        ]);

        return null;
    }

    /** Permanent failures (5xx, wrong login) are not retried; timeouts, network errors and 4xx replies are. */
    private function transportFailed(EmailNotification $email, TransportExceptionInterface $e): ?int
    {
        $code = (int) $e->getCode();
        $detail = $this->scrub($e->getMessage(), $email->recipient_email);

        // Gmail: "550 5.4.5 Daily user sending limit exceeded". Hold it back instead of failing it
        if (preg_match('/\b5\.4\.5\b|sending (quota|limit)|limit exceeded/i', $detail)) {
            $email->update([
                'status'          => EmailNotification::DEFERRED,
                'attempts'        => max(0, $email->attempts - 1),
                'next_attempt_at' => now()->addHours(self::PROVIDER_LIMIT_HOURS),
                'error_message'   => "The mail provider's daily sending limit was reached; it will be sent later.",
            ]);
            Log::warning('Email deferred: provider sending limit reached', ['email_id' => $email->id]);

            return null;
        }
        if (in_array($code, [530, 534, 535], true)) {
            $this->fail($email, 'The mail server rejected the SMTP login. Check MAIL_USERNAME and the app password (MAIL_PASSWORD).');

            return null;
        }
        if ($code >= 500) {
            $this->fail($email, "The mail server refused the message (SMTP {$code}): {$detail}");

            return null;
        }

        return $this->retryOrFail($email, $code > 0 ? "Temporary mail server error (SMTP {$code}): {$detail}" : "Could not reach the mail server: {$detail}");
    }

    private function retryOrFail(EmailNotification $email, string $reason): ?int
    {
        if ($email->attempts >= $this->maxAttempts()) {
            $this->fail($email, Str::limit($reason, 200) . " (gave up after {$email->attempts} attempts)");

            return null;
        }

        $minutes = self::BACKOFF_MINUTES[$email->attempts] ?? 15;
        $email->update([
            'status'          => EmailNotification::QUEUED,
            'next_attempt_at' => now()->addMinutes($minutes),
            'error_message'   => mb_substr($reason, 0, 255),
        ]);
        Log::warning('Email attempt failed, will retry', ['email_id' => $email->id, 'attempts' => $email->attempts, 'error' => $reason]);

        return $minutes * 60;
    }

    private function fail(EmailNotification $email, string $reason): void
    {
        $email->update(['status' => EmailNotification::FAILED, 'next_attempt_at' => null, 'error_message' => mb_substr($reason, 0, 255)]);
        Log::warning('Email failed', [
            'email_id' => $email->id, 'document_id' => $email->document_id, 'user_id' => $email->user_id,
            'type' => $email->notification_type, 'error' => $reason,
        ]);
    }

    private function blockedMessage(): string
    {
        return 'Placeholder address domain (TRACKNGO_EMAIL_BLOCKED_DOMAINS); not sent.';
    }

    /** The address on file now: the staff account's, the applicant's client record, or the one a test was sent to */
    private function addressOnFile(EmailNotification $email): ?string
    {
        return match ($email->recipient_type) {
            EmailNotification::RECIPIENT_STAFF     => $email->user_id ? User::whereKey($email->user_id)->value('email') : null,
            EmailNotification::RECIPIENT_APPLICANT => $email->document_id ? DocumentClient::where('document_id', $email->document_id)->value('email') : null,
            default                                => $email->recipient_email,
        };
    }

    /** A malformed address is kept (trimmed, cut to the column) so the administrator can see what was wrong */
    private function rawAddress(?string $address): ?string
    {
        return filled($address) ? mb_substr(trim((string) $address), 0, 100) : null;
    }

    /** SMTP errors can quote the login name or the recipient: neither, nor the password, reaches a log or the table */
    private function scrub(string $text, ?string $recipient = null): string
    {
        $secrets = array_filter(
            [(string) config('mail.mailers.smtp.password'), (string) config('mail.mailers.smtp.username'), (string) $recipient],
            fn (string $secret) => mb_strlen($secret) >= 4
        );

        return Str::limit(trim((string) preg_replace('/\s+/', ' ', str_ireplace($secrets, '[redacted]', $text))), 180);
    }

    private function maxAttempts(): int
    {
        return max(1, (int) config('services.email.max_attempts'));
    }
}
