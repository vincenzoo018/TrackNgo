<?php

namespace App\Services\User;

use App\Models\Role;
use App\Models\User;
use Illuminate\Validation\ValidationException;

/**
 * Who may manage which account. HR creates and manages employee accounts only (Department Head, Receiving Clerk,
 * CART, Mayor); HR and Administrator accounts are the Administrator's work, so HR neither gives those roles nor edits,
 * resets or deactivates another HR or Administrator account (their own record stays theirs to edit, except role,
 * office and status). Nobody changes their own role, office or account status (another Administrator / HR does), so
 * no one can promote or re-assign themselves. Enforced on every request, whatever the form shows.
 */
class AccountGuard
{
    /** Roles only an Administrator gives (and whose accounts only an Administrator manages) */
    public const ADMIN_MANAGED_ROLES = ['Admin', 'HR'];

    public static function adminRoleId(): ?int
    {
        return Role::where('role_name', 'Admin')->value('role_id');
    }

    public static function isAdmin(?User $user): bool
    {
        return (bool) $user?->hasRole('Admin');
    }

    /** The roles $actor may give to an account */
    public static function assignableRoles(User $actor)
    {
        return Role::query()
            ->when(!self::isAdmin($actor), fn ($q) => $q->whereNotIn('role_name', self::ADMIN_MANAGED_ROLES))
            ->orderBy('role_id')
            ->get();
    }

    /**
     * Accounts $actor manages: everyone for the Administrator; for HR, employee accounts and their own record.
     *
     * @param  \Illuminate\Database\Eloquent\Builder<User>  $query
     */
    public static function limitToManageable($query, User $actor)
    {
        return $query->when(!self::isAdmin($actor), fn ($q) => $q->where(fn ($q) => $q
            ->whereDoesntHave('role', fn ($r) => $r->whereIn('role_name', self::ADMIN_MANAGED_ROLES))
            ->orWhere('id', $actor->id)));
    }

    /** HR may not create an HR or Administrator account, nor give the HR or Admin role */
    public function ensureRoleAssignable(User $actor, mixed $roleId): void
    {
        if (self::isAdmin($actor) || $roleId === null) {
            return;
        }
        $role = Role::whereKey((int) $roleId)->value('role_name');
        if (in_array($role, self::ADMIN_MANAGED_ROLES, true)) {
            throw ValidationException::withMessages(['role_id' => 'Only an Administrator can create HR or Administrator accounts, or give those roles.']);
        }
    }

    /** HR may not edit, reset or deactivate another HR account or an Administrator account */
    public function ensureCanManage(User $actor, User $target): void
    {
        if (self::isAdmin($actor) || (int) $actor->id === (int) $target->id) {
            return;
        }
        if (self::isAdmin($target) || $target->hasRole('HR')) {
            abort(403, 'Only an Administrator can change HR or Administrator accounts.');
        }
    }

    /** Nobody changes their own role, office or account status */
    public function ensureNotSelfEscalation(User $actor, User $target, array $data): void
    {
        if ((int) $actor->id !== (int) $target->id) {
            return;
        }
        $changes = [];
        if (array_key_exists('role_id', $data) && $data['role_id'] !== null && (int) $data['role_id'] !== (int) $target->role_id) {
            $changes[] = 'role';
        }
        if (array_key_exists('department_id', $data) && $data['department_id'] !== null && (int) $data['department_id'] !== (int) $target->department_id) {
            $changes[] = 'office';
        }
        if (array_key_exists('is_active', $data) && $data['is_active'] !== null && (bool) $data['is_active'] !== (bool) $target->is_active) {
            $changes[] = 'account status';
        }
        if ($changes) {
            throw ValidationException::withMessages([
                'role_id' => 'You cannot change your own ' . implode(', ', $changes) . '. Ask another Administrator' . (self::isAdmin($actor) ? '' : ' or HR') . ' to do it.',
            ]);
        }
    }
}
