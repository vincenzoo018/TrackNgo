<?php

namespace App\Models;

use App\Support\RoleCatalog;
use Illuminate\Database\Eloquent\Factories\HasFactory;
use Illuminate\Database\Eloquent\Model;

/**
 * A built-in role (base_role_id null), or a custom role the Administrator added on top of one (see RoleCatalog).
 */
class Role extends Model
{
    use HasFactory;

    protected $table = 'roles';
    protected $primaryKey = 'role_id';
    protected $fillable = ['role_name', 'position', 'base_role_id', 'modules'];

    protected $casts = [
        'base_role_id' => 'integer',
        'modules'      => 'array',
    ];

    /** Serialized for the account forms: which built-in role a choice stands for (PIN rule, HR limits) */
    protected $appends = ['base_role_name'];

    protected static function booted(): void
    {
        // Labels and menus read the roles once per request
        static::saved(fn () => RoleCatalog::flush());
        static::deleted(fn () => RoleCatalog::flush());
    }

    public function users()
    {
        return $this->hasMany(User::class, 'role_id', 'role_id');
    }

    /** Accounts that have this custom role */
    public function customUsers()
    {
        return $this->hasMany(User::class, 'custom_role_id', 'role_id');
    }

    public function baseRole()
    {
        return $this->belongsTo(Role::class, 'base_role_id', 'role_id');
    }

    public function isCustom(): bool
    {
        return $this->base_role_id !== null;
    }

    /** The built-in role this one is (itself for a built-in role) */
    public function baseName(): ?string
    {
        return $this->isCustom() ? RoleCatalog::find($this->base_role_id)?->role_name : $this->role_name;
    }

    protected function baseRoleName(): \Illuminate\Database\Eloquent\Casts\Attribute
    {
        return \Illuminate\Database\Eloquent\Casts\Attribute::make(get: fn () => $this->baseName());
    }
}
