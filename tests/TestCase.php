<?php

namespace Tests;

use App\Models\ContactVerification;
use App\Models\User;
use App\Support\EmailAddress;
use App\Support\PhilippineMobile;
use Illuminate\Foundation\Testing\TestCase as BaseTestCase;
use Illuminate\Support\Facades\Hash;
use Laravel\Fortify\Features;

abstract class TestCase extends BaseTestCase
{
    protected function skipUnlessFortifyHas(string $feature, ?string $message = null): void
    {
        if (! Features::enabled($feature)) {
            $this->markTestSkipped($message ?? "Fortify feature [{$feature}] is not enabled.");
        }
    }

    /**
     * The account form $payload, as if $actor had confirmed its email and mobile number with the codes sent to them
     * (App\Services\User\ContactVerificationService), so it can be saved.
     */
    protected function withVerifiedContacts(User $actor, array $payload): array
    {
        $contacts = [
            ContactVerification::EMAIL => EmailAddress::normalize(EmailAddress::normalizeInput($payload['email'] ?? null)),
            ContactVerification::SMS   => PhilippineMobile::normalize(PhilippineMobile::normalizeInput($payload['mobile_number'] ?? null)),
        ];
        foreach ($contacts as $channel => $destination) {
            if ($destination) {
                ContactVerification::create([
                    'channel'      => $channel,
                    'destination'  => $destination,
                    'code_hash'    => Hash::make('000000'),
                    'requested_by' => $actor->id,
                    'expires_at'   => now()->addMinutes(10),
                    'last_sent_at' => now(),
                    'verified_at'  => now(),
                ]);
            }
        }

        return $payload;
    }
}
