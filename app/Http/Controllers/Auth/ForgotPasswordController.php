<?php

namespace App\Http\Controllers\Auth;

use App\Http\Controllers\Controller;
use App\Rules\PassesTurnstile;
use App\Services\Security\Turnstile;
use App\Services\User\PasswordResetCodeService;
use Illuminate\Http\RedirectResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Validator;
use Inertia\Inertia;
use Inertia\Response;

/**
 * Forgot password: email address or mobile number → 6-digit code → new password, on one page (see
 * PasswordResetCodeService). Replaces Fortify's emailed reset link. The first step carries the captcha.
 */
class ForgotPasswordController extends Controller
{
    public function __construct(
        protected PasswordResetCodeService $resets,
        protected Turnstile $turnstile
    ) {}

    public function show(Request $request): Response
    {
        return Inertia::render('auth/forgot-password', $this->resets->status($request) + [
            'status'           => $request->session()->get('status'),
            'turnstileSiteKey' => $this->turnstile->siteKey(),
            'passwordHint'     => app()->isProduction()
                ? 'At least 12 characters, with upper- and lower-case letters, a number and a symbol.'
                : 'At least 8 characters.',
        ]);
    }

    public function send(Request $request): RedirectResponse
    {
        Validator::make($request->all(), [
            'identifier' => ['nullable', 'string', 'max:120'],
        ] + ($this->turnstile->enabled()
            ? [Turnstile::FIELD => ['bail', 'required', new PassesTurnstile(Turnstile::ACTION_PASSWORD_RESET, $request)]]
            : []), [Turnstile::FIELD . '.required' => 'Please complete the security check.'])->validate();

        $this->resets->start($request, $request->input('identifier'));

        return redirect()->route('password.request');
    }

    public function resend(Request $request): RedirectResponse
    {
        $this->resets->resend($request);

        return redirect()->route('password.request')->with('status', 'A new code was sent.');
    }

    public function verify(Request $request): RedirectResponse
    {
        $request->validate(['code' => ['nullable', 'string', 'max:12']]);
        $this->resets->verify($request, $request->input('code'));

        return redirect()->route('password.request');
    }

    public function reset(Request $request): RedirectResponse
    {
        $this->resets->reset($request, $request->only('password', 'password_confirmation'));

        return redirect()->route('login')->with('status', 'Your password has been changed. Log in with your new password.');
    }

    public function restart(Request $request): RedirectResponse
    {
        $this->resets->forget($request);

        return redirect()->route('password.request');
    }
}
