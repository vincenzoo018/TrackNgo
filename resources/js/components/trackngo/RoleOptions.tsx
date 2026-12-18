type RoleOption = { role_id: number | string; role_name: string; base_role_id?: number | null };

/**
 * The <option>s of a role dropdown: the built-in roles, then the custom roles the Administrator added (Admin → Roles).
 * A custom role's value is its own id; the server saves it as the built-in role it is based on (AccountGuard::roleColumns).
 */
export function RoleOptions({ roles }: { roles: RoleOption[] }) {
    const builtIn = roles.filter((r) => !r.base_role_id);
    const custom = roles.filter((r) => r.base_role_id);

    return (
        <>
            {builtIn.map((r) => (
                <option key={r.role_id} value={r.role_id}>
                    {r.role_name}
                </option>
            ))}
            {custom.length > 0 && (
                <optgroup label="Custom roles">
                    {custom.map((r) => (
                        <option key={r.role_id} value={r.role_id}>
                            {r.role_name}
                        </option>
                    ))}
                </optgroup>
            )}
        </>
    );
}
