<?php

namespace App\Mail;

use Illuminate\Mail\Mailable;
use Illuminate\Mail\Mailables\Content;
use Illuminate\Mail\Mailables\Envelope;

/**
 * A one-time code by email: proving an address is real before an account is saved with it (PURPOSE_VERIFY), or
 * resetting a forgotten password (PURPOSE_PASSWORD_RESET).
 */
class VerificationCodeMail extends Mailable
{
    public const PURPOSE_VERIFY = 'verify';

    public const PURPOSE_PASSWORD_RESET = 'password_reset';

    public function __construct(
        public readonly string $code,
        public readonly int $minutes,
        public readonly string $purpose = self::PURPOSE_VERIFY,
    ) {}

    public function envelope(): Envelope
    {
        return new Envelope(subject: $this->purpose === self::PURPOSE_PASSWORD_RESET
            ? "TrackNGo password reset code: {$this->code}"
            : "TrackNGo verification code: {$this->code}");
    }

    public function content(): Content
    {
        $reset = $this->purpose === self::PURPOSE_PASSWORD_RESET;

        return new Content(
            view: 'mail.verification-code',
            text: 'mail.verification-code-text',
            with: [
                'heading' => $reset ? 'Your TrackNGo password reset code is:' : 'Your TrackNGo verification code is:',
                'note'    => $reset
                    ? 'If you did not ask to reset your password, ignore this email: your password stays the same. Never share this code with anyone.'
                    : 'If you did not expect this email, you can ignore it.',
            ],
        );
    }
}
