<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;

/** One verification code sent to a mobile number or email address; see App\Services\User\ContactVerificationService. */
class ContactVerification extends Model
{
    public const SMS = 'mobile';
    public const EMAIL = 'email';

    public const CHANNELS = [self::SMS, self::EMAIL];

    protected $table = 'contact_verifications';

    protected $fillable = [
        'channel',
        'destination',
        'code_hash',
        'requested_by',
        'attempts',
        'sends',
        'expires_at',
        'last_sent_at',
        'verified_at',
        'consumed_at',
    ];

    protected $hidden = ['code_hash'];

    protected $casts = [
        'expires_at'   => 'datetime',
        'last_sent_at' => 'datetime',
        'verified_at'  => 'datetime',
        'consumed_at'  => 'datetime',
        'attempts'     => 'integer',
        'sends'        => 'integer',
    ];
}
