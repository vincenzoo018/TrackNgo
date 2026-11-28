<?php

namespace App\Services\Security;

use App\Mail\VerificationCodeMail;
use App\Services\Email\EmailService;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Mail;
use Symfony\Component\Mailer\Exception\TransportExceptionInterface;
use Throwable;

/**
 * Emails a one-time code right away (someone is waiting for it): account verification and forgot-password codes.
 * The Administrator's email power switch does not apply; TRACKNGO_EMAIL_ENABLED=false does: nothing is sent and the
 * code is written to the application log instead (simulation).
 */
class CodeMailer
{
    public function __construct(
        protected EmailService $emails
    ) {}

    /** @return array{ok: bool, simulated: bool, code: ?string, error: ?string} */
    public function send(string $address, string $code, int $minutes, string $purpose = VerificationCodeMail::PURPOSE_VERIFY): array
    {
        if (!$this->emails->configured()) {
            Log::info("Email simulation: {$purpose} code {$code} for {$address}");

            return ['ok' => true, 'simulated' => true, 'code' => $code, 'error' => null];
        }
        if (!$this->emails->mailerConfigured()) {
            return ['ok' => false, 'simulated' => false, 'code' => null, 'error' => 'Email sending is not set up on the server.'];
        }

        try {
            Mail::to($address)->send(new VerificationCodeMail($code, $minutes, $purpose));

            return ['ok' => true, 'simulated' => false, 'code' => $code, 'error' => null];
        } catch (TransportExceptionInterface $e) {
            $smtp = (int) $e->getCode();
            Log::warning('Code email failed', ['purpose' => $purpose, 'smtp_code' => $smtp]);

            return ['ok' => false, 'simulated' => false, 'code' => null, 'error' => $smtp >= 500 && !in_array($smtp, [530, 534, 535], true)
                ? 'The mail server refused this address. Check it and try again.'
                : 'The code could not be emailed right now. Try again in a moment.'];
        } catch (Throwable $e) {
            Log::error('Code email crashed', ['purpose' => $purpose, 'error' => $e->getMessage()]);

            return ['ok' => false, 'simulated' => false, 'code' => null, 'error' => 'The code could not be emailed right now. Try again in a moment.'];
        }
    }
}
