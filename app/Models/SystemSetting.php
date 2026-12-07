<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;
use Illuminate\Support\Facades\Cache;
use Throwable;

/**
 * Settings the Administrator changes in System Configuration. Read through the helpers below (cached for a minute and
 * cleared on every change, so every web request, queue worker and scheduler run sees a change within a minute at most).
 */
class SystemSetting extends Model
{
    /** Power switch for document SMS notifications (verification codes are not affected) */
    public const SMS_NOTIFICATIONS = 'sms_notifications_on';

    /** Power switch for document email notifications (verification codes are not affected) */
    public const EMAIL_NOTIFICATIONS = 'email_notifications_on';

    /** Working days an approved document may wait at Receiving before it is released automatically (0 = never) */
    public const AUTO_RELEASE_DAYS = 'auto_release_working_days';

    /**
     * Whether a NEW account's mobile number must be confirmed with an SMS code before it is saved (its email always
     * is). Off by default since Dec 2026: Semaphore sends nothing until the sender name is approved, so account
     * creation could not be demonstrated; the Administrator turns it on once the name is approved. Edits and My
     * Profile always need the code for a changed number.
     */
    public const NEW_ACCOUNT_SMS_CODE = 'new_account_sms_code_on';

    public const DEFAULTS = [
        self::SMS_NOTIFICATIONS    => '1',
        self::EMAIL_NOTIFICATIONS  => '1',
        self::AUTO_RELEASE_DAYS    => '3',
        self::NEW_ACCOUNT_SMS_CODE => '0',
    ];

    public const MAX_AUTO_RELEASE_DAYS = 30;

    private const CACHE_KEY = 'system_settings:all';

    protected $table = 'system_settings';

    protected $primaryKey = 'key';

    public $incrementing = false;

    protected $keyType = 'string';

    protected $fillable = ['key', 'value', 'updated_by'];

    public static function read(string $key): ?string
    {
        return self::cached()[$key] ?? self::DEFAULTS[$key] ?? null;
    }

    public static function isOn(string $key): bool
    {
        return self::read($key) === '1';
    }

    public static function smsOn(): bool
    {
        return self::isOn(self::SMS_NOTIFICATIONS);
    }

    public static function emailOn(): bool
    {
        return self::isOn(self::EMAIL_NOTIFICATIONS);
    }

    public static function newAccountSmsCodeOn(): bool
    {
        return self::isOn(self::NEW_ACCOUNT_SMS_CODE);
    }

    public static function autoReleaseDays(): int
    {
        return max(0, min(self::MAX_AUTO_RELEASE_DAYS, (int) self::read(self::AUTO_RELEASE_DAYS)));
    }

    public static function put(string $key, string $value, ?User $by = null): void
    {
        self::updateOrCreate(['key' => $key], ['value' => $value, 'updated_by' => $by?->id]);
        Cache::forget(self::CACHE_KEY);
    }

    /** @return array<string, ?string> */
    private static function cached(): array
    {
        try {
            return Cache::remember(self::CACHE_KEY, 60, fn () => self::query()->pluck('value', 'key')->all());
        } catch (Throwable) {
            // Table not migrated yet (fresh install mid-deploy): the defaults apply
            return [];
        }
    }
}
