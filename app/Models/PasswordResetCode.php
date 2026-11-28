<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;

/** One forgot-password code; see App\Services\User\PasswordResetCodeService. */
class PasswordResetCode extends Model
{
    protected $table = 'password_reset_codes';

    protected $fillable = [
        'user_id',
        'channel',
        'destination',
        'code_hash',
        'attempts',
        'expires_at',
        'verified_at',
        'used_at',
        'ip_address',
    ];

    protected $hidden = ['code_hash'];

    protected $casts = [
        'expires_at'  => 'datetime',
        'verified_at' => 'datetime',
        'used_at'     => 'datetime',
        'attempts'    => 'integer',
    ];

    public function user()
    {
        return $this->belongsTo(User::class, 'user_id', 'id');
    }
}
