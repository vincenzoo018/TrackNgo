<?php

namespace App\Http\Controllers;

use App\Models\ContactVerification;
use App\Services\User\AccountGuard;
use App\Services\User\ContactVerificationService;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Validation\Rule;

/**
 * The "Send code" / "Verify" buttons beside the mobile number and email of the account forms (HR, Administrator)
 * and of the user's own profile. See ContactVerificationService.
 */
class ContactVerificationController extends Controller
{
    public function __construct(
        protected ContactVerificationService $verifications
    ) {}

    public function send(Request $request): JsonResponse
    {
        $data = $request->validate([
            'channel' => ['required', Rule::in(ContactVerification::CHANNELS)],
            'value'   => ['nullable', 'string', 'max:120'],
            'user_id' => ['nullable', 'integer'],
        ]);

        $result = $this->verifications->send($request->user(), $data['channel'], $data['value'] ?? '', $this->accountBeingEdited($request, $data['user_id'] ?? null));

        return response()->json([
            'resend_in'  => $result['resend_in'],
            'expires_in' => $result['expires_in'],
            'simulated'  => $result['simulated'],
        ]);
    }

    public function check(Request $request): JsonResponse
    {
        $data = $request->validate([
            'channel' => ['required', Rule::in(ContactVerification::CHANNELS)],
            'value'   => ['nullable', 'string', 'max:120'],
            'code'    => ['nullable', 'string', 'max:12'],
        ]);

        $this->verifications->check($request->user(), $data['channel'], $data['value'] ?? '', $data['code'] ?? '');

        return response()->json(['verified' => true]);
    }

    /**
     * Whose current number / address is not counted as "already used": HR and the Administrator edit other accounts;
     * everyone else only their own
     */
    private function accountBeingEdited(Request $request, ?int $userId): ?int
    {
        $actor = $request->user();
        if ($userId && ($actor->hasRole('HR') || AccountGuard::isAdmin($actor))) {
            return $userId;
        }

        return $userId ? $actor->id : null;
    }
}
