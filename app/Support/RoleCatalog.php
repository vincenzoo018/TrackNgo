<?php

namespace App\Support;

use App\Models\Role;
use Illuminate\Support\Collection;

/**
 * Built-in roles and the custom roles the Administrator adds on top of them (Admin → Roles).
 *
 * A custom role (Secretary, Executive Assistant, ...) is a row of `roles` with base_role_id: the built-in role whose
 * kind of work it does (its "role type") and whose screens it uses, limited to the modules the Administrator ticked.
 * An account with a custom role keeps users.role_id = the built-in role, so every rule written for that role applies
 * unchanged, and users.custom_role_id = the custom role, which gives the name shown and the menu.
 *
 * The role types and their modules mirror the sidebars in resources/js/config/nav/*.nav.ts (resources/js/lib/role-modules.ts).
 */
final class RoleCatalog
{
    /** Built-in role a custom role can be based on => what it is called on the Roles page */
    public const TYPES = [
        'Department Head' => [
            'label' => 'Document Handling',
            'hint'  => 'Files, reviews, signs and passes documents on, like a Department Head.',
            'slug'  => 'department-head',
        ],
        'Mayor' => [
            'label' => "Mayor's Office",
            'hint'  => "Signs documents at the Mayor's step by authority of the City Mayor, or passes them on.",
            'slug'  => 'mayor',
        ],
        'Receiving Clerk' => [
            'label' => 'Receiving',
            'hint'  => 'Files external documents for clients and releases them.',
            'slug'  => 'receiving',
        ],
        'HR' => [
            'label' => 'Human Resources',
            'hint'  => 'Employee records, leave and HR documents.',
            'slug'  => 'hr',
        ],
        'CART' => [
            'label' => 'Monitoring',
            'hint'  => 'Read-only: watches documents, deadlines and reports.',
            'slug'  => 'cart',
        ],
    ];

    /** Menu modules of each role area (URL segment after the area prefix => sidebar title); the Dashboard is always there */
    public const MODULES = [
        'department-head' => [
            'documents'     => 'Endorsements',
            'routing-slips' => 'Routing Slips',
            'qr'            => 'QR Codes',
            'audit-trail'   => 'Audit Trail',
            'reports'       => 'Reports',
            'archived'      => 'Archived',
        ],
        'mayor' => [
            'documents'     => 'My Documents',
            'routing-slips' => 'Routing Slips',
            'qr'            => 'QR Codes',
            'audit-trail'   => 'Audit Trail',
            'reports'       => 'Reports',
            'archived'      => 'Archived',
        ],
        'receiving' => [
            'documents'     => 'My Documents',
            'routing-slips' => 'Routing Slips',
            'arta-timeline' => 'ARTA Timeline',
            'location-map'  => 'Location Map',
            'qr'            => 'QR Codes',
            'audit-trail'   => 'Audit Trail',
            'archived'      => 'Archived',
            'reports'       => 'Reports',
        ],
        'hr' => [
            'documents'     => 'HR Documents',
            'employees'     => 'Employee Records',
            'leave'         => 'Leave Management',
            'routing-slips' => 'Routing Slips',
            'qr'            => 'QR Codes',
            'audit-trail'   => 'Audit Trail',
            'archived'      => 'Archived',
            'reports'       => 'Reports',
        ],
        'cart' => [
            'monitoring'  => 'Document Monitoring',
            'alerts'      => 'Alerts',
            'audit-trail' => 'Audit Trail',
            'reports'     => 'Reports',
            'search'      => 'Search Documents',
        ],
    ];

    /** Other addresses of a module's pages and actions ('*': every area) */
    private const ALIASES = [
        '*'    => ['qr-codes' => 'qr'],
        // Account changes posted from Employee Records
        'hr'   => ['users' => 'employees'],
        // Follow-ups and closing notices are Document Monitoring's actions
        'cart' => ['escalations' => 'monitoring', 'documents' => 'monitoring'],
    ];

    /**
     * Modules whose own list is gated but whose item pages stay open: each document checks who may see it, and
     * other pages link to it. A document's actions stay open too (whoever holds it acts on it); Document Monitoring's
     * actions (follow-up, close a notice) do not.
     */
    private const LIST_ONLY = ['documents' => true, 'monitoring' => false];

    /** @var array<int, Role>|null role_id => role, read once per request */
    private static ?array $roles = null;

    /** @return array<int, Role> */
    public static function roles(): array
    {
        return self::$roles ??= Role::query()->get()->keyBy('role_id')->all();
    }

    /** Forget the cached roles (after the Roles page changes one, and between tests) */
    public static function flush(): void
    {
        self::$roles = null;
    }

    public static function find(?int $roleId): ?Role
    {
        return $roleId ? (self::roles()[$roleId] ?? null) : null;
    }

    /** "Secretary" for an account with that custom role, otherwise the built-in role's name */
    public static function label(?int $roleId, ?int $customRoleId): ?string
    {
        return self::find($customRoleId)?->role_name ?? self::find($roleId)?->role_name;
    }

    /** The URL prefix of a built-in role's area */
    public static function slugOf(?string $baseRoleName): ?string
    {
        return self::TYPES[$baseRoleName]['slug'] ?? null;
    }

    /** @return array<string, string> module key => title for a built-in role */
    public static function modulesOf(?string $baseRoleName): array
    {
        return self::MODULES[self::slugOf($baseRoleName) ?? ''] ?? [];
    }

    /** The module a request to a role area belongs to, if it is gated ("hr/employees/5/edit" → employees) */
    public static function moduleForPath(string $slug, string $path, string $method = 'GET'): ?string
    {
        $segments = array_values(array_filter(explode('/', trim($path, '/')), fn ($s) => $s !== ''));
        if (($segments[0] ?? null) !== $slug || !isset($segments[1])) {
            return null;
        }
        $module = self::ALIASES[$slug][$segments[1]] ?? self::ALIASES['*'][$segments[1]] ?? $segments[1];
        if (!array_key_exists($module, self::MODULES[$slug] ?? [])) {
            return null;
        }
        // An item page (and, for documents, its actions) is allowed whenever the person may open that item
        if (array_key_exists($module, self::LIST_ONLY) && count($segments) > 2
            && (self::LIST_ONLY[$module] || in_array(strtoupper($method), ['GET', 'HEAD'], true))) {
            return null;
        }

        return $module;
    }

    /** The custom roles, for the account forms and the Roles page */
    public static function customRoles(): Collection
    {
        return collect(self::roles())->filter(fn (Role $role) => $role->base_role_id !== null)->sortBy('role_name')->values();
    }
}
