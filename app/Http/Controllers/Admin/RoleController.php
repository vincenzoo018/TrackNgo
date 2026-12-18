<?php

namespace App\Http\Controllers\Admin;

use App\Contracts\AuditTrailServiceInterface;
use App\Http\Controllers\Controller;
use App\Models\Role;
use App\Models\User;
use App\Support\RoleCatalog;
use Illuminate\Http\RedirectResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Validation\Rule;
use Illuminate\Validation\ValidationException;
use Inertia\Inertia;
use Inertia\Response;

/**
 * Admin → Roles: the built-in roles, and custom roles added on top of them. A custom role picks a role type (the
 * built-in role whose kind of work it does, App\Support\RoleCatalog::TYPES) and the menu modules of that type it may
 * open. Accounts get it on the account forms (Admin; HR too, except HR-type roles), see AccountGuard::roleColumns.
 */
class RoleController extends Controller
{
    public function __construct(
        protected AuditTrailServiceInterface $auditTrailService
    ) {}

    public function index(): Response
    {
        $roles = Role::query()->orderBy('role_id')->get();
        $builtIn = $roles->whereNull('base_role_id');
        // Accounts per role: a custom role counts its own accounts; a built-in role those without a custom role
        $customCounts = User::whereNotNull('custom_role_id')->groupBy('custom_role_id')->selectRaw('custom_role_id, COUNT(*) AS n')->pluck('n', 'custom_role_id');
        $builtInCounts = User::whereNull('custom_role_id')->groupBy('role_id')->selectRaw('role_id, COUNT(*) AS n')->pluck('n', 'role_id');

        $rows = $roles->map(function (Role $role) use ($builtIn, $customCounts, $builtInCounts) {
            $base = $role->isCustom() ? $builtIn->firstWhere('role_id', $role->base_role_id) : $role;
            $all = RoleCatalog::modulesOf($base?->role_name);

            return [
                'role_id'   => $role->role_id,
                'name'      => $role->role_name,
                'custom'    => $role->isCustom(),
                'base_role' => $base?->role_name,
                'type'      => RoleCatalog::TYPES[$base?->role_name]['label'] ?? $base?->role_name,
                'modules'   => $role->isCustom() ? array_values(array_intersect(array_keys($all), (array) $role->modules)) : null,
                'accounts'  => (int) ($role->isCustom() ? ($customCounts[$role->role_id] ?? 0) : ($builtInCounts[$role->role_id] ?? 0)),
            ];
        })
            // Custom roles first (what the Administrator manages), then the built-in ones
            ->sortBy(fn (array $row) => [$row['custom'] ? 0 : 1, $row['custom'] ? strtolower($row['name']) : $row['role_id']])
            ->values();

        return Inertia::render('admin/roles/Index', [
            'roles' => $rows,
            'types' => collect(RoleCatalog::TYPES)->map(fn (array $type, string $base) => [
                'base_role' => $base,
                'label'     => $type['label'],
                'hint'      => $type['hint'],
                'modules'   => collect(RoleCatalog::modulesOf($base))->map(fn (string $title, string $key) => ['key' => $key, 'title' => $title])->values(),
            ])->values(),
        ]);
    }

    public function store(Request $request): RedirectResponse
    {
        $data = $this->validated($request);

        $role = Role::create([
            'role_name'    => $data['name'],
            'position'     => $data['name'],
            'base_role_id' => $data['base_role_id'],
            'modules'      => $data['modules'],
        ]);

        $this->auditTrailService->logUserAction(
            action: 'Create Role',
            description: "Admin created the role {$role->role_name} (" . $this->typeLabel($data['base_role']) . '): ' . $this->moduleList($data['base_role'], $data['modules']) . '.',
            actor: $request->user(),
            ipAddress: $request->ip()
        );

        return back()->with('success', "Role {$role->role_name} added. Give it to accounts under User Accounts.");
    }

    public function update(Request $request, Role $role): RedirectResponse
    {
        abort_unless($role->isCustom(), 403, 'Built-in roles cannot be changed.');
        $data = $this->validated($request, $role);
        $inUse = $role->customUsers()->count();
        if ($inUse > 0 && (int) $data['base_role_id'] !== (int) $role->base_role_id) {
            throw ValidationException::withMessages([
                'base_role' => "{$inUse} " . ($inUse === 1 ? 'account has' : 'accounts have') . ' this role, so its type cannot change. Add a new role instead.',
            ]);
        }

        $before = $role->role_name;
        DB::transaction(function () use ($role, $data) {
            $role->update(['role_name' => $data['name'], 'position' => $data['name'], 'base_role_id' => $data['base_role_id'], 'modules' => $data['modules']]);
        });

        $this->auditTrailService->logUserAction(
            action: 'Update Role',
            description: "Admin updated the role {$before}" . ($before !== $role->role_name ? " (now {$role->role_name})" : '') . ': '
                . $this->moduleList($data['base_role'], $data['modules']) . '.',
            actor: $request->user(),
            ipAddress: $request->ip()
        );

        return back()->with('success', "Role {$role->role_name} saved.");
    }

    /** Only a custom role no account has is deleted (accounts are moved to another role first) */
    public function destroy(Request $request, Role $role): RedirectResponse
    {
        abort_unless($role->isCustom(), 403, 'Built-in roles cannot be deleted.');
        $inUse = $role->customUsers()->count();
        if ($inUse > 0) {
            return back()->with('error', "{$inUse} " . ($inUse === 1 ? 'account has' : 'accounts have') . " the role {$role->role_name}. Give them another role first.");
        }

        $name = $role->role_name;
        $role->delete();

        $this->auditTrailService->logUserAction(
            action: 'Delete Role',
            description: "Admin deleted the role {$name}.",
            actor: $request->user(),
            ipAddress: $request->ip()
        );

        return back()->with('success', "Role {$name} deleted.");
    }

    /** @return array{name: string, base_role: string, base_role_id: int, modules: list<string>} */
    private function validated(Request $request, ?Role $role = null): array
    {
        $request->merge(['name' => preg_replace('/\s+/', ' ', trim((string) $request->input('name')))]);
        $data = $request->validate([
            'name'      => [
                'required', 'string', 'min:2', 'max:60', "regex:/^[\\pL\\pM][\\pL\\pM .'&()\\/-]*$/u",
                // Unique among all roles, ignoring case ("secretary" = "Secretary")
                function (string $attribute, mixed $value, \Closure $fail) use ($role) {
                    $taken = Role::whereRaw('LOWER(role_name) = ?', [mb_strtolower((string) $value)])
                        ->when($role, fn ($q) => $q->whereKeyNot($role->role_id))
                        ->exists();
                    if ($taken) {
                        $fail('A role with this name already exists.');
                    }
                },
            ],
            'base_role' => ['required', 'string', Rule::in(array_keys(RoleCatalog::TYPES))],
            'modules'   => ['required', 'array', 'min:1'],
            'modules.*' => ['string', 'distinct'],
        ], [
            'name.regex'        => 'The role name may contain letters, spaces and . \' & ( ) / - only.',
            'base_role.required' => 'Choose what kind of work this role does.',
            'modules.required'  => 'Tick at least one module.',
            'modules.min'       => 'Tick at least one module.',
        ]);

        $allowed = array_keys(RoleCatalog::modulesOf($data['base_role']));
        $unknown = array_diff($data['modules'], $allowed);
        if ($unknown) {
            throw ValidationException::withMessages(['modules' => 'Choose modules of the selected role type only.']);
        }
        $baseId = Role::whereNull('base_role_id')->where('role_name', $data['base_role'])->value('role_id');
        if (!$baseId) {
            throw ValidationException::withMessages(['base_role' => 'That role type is not set up on this server.']);
        }

        return [
            'name'         => $data['name'],
            'base_role'    => $data['base_role'],
            'base_role_id' => (int) $baseId,
            // Kept in menu order
            'modules'      => array_values(array_intersect($allowed, $data['modules'])),
        ];
    }

    private function typeLabel(string $baseRole): string
    {
        return RoleCatalog::TYPES[$baseRole]['label'] ?? $baseRole;
    }

    private function moduleList(string $baseRole, array $modules): string
    {
        $titles = RoleCatalog::modulesOf($baseRole);

        return 'Dashboard, ' . implode(', ', array_map(fn (string $key) => $titles[$key] ?? $key, $modules));
    }
}
