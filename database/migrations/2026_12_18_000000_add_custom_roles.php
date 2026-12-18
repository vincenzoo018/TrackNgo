<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Custom roles (Admin → Roles): a role the Administrator adds on top of a built-in one, e.g. Secretary (works like a
 * Department Head) or Executive Assistant (works for the Mayor), with the menu modules ticked for it.
 *  - roles.base_role_id: the built-in role it is based on (null: a built-in role)
 *  - roles.modules: the module keys it may open (App\Support\RoleCatalog::MODULES)
 *  - users.custom_role_id: the account's custom role; users.role_id stays the built-in role it is based on
 * Each step is skipped when already done, so a half-finished run on MySQL / MariaDB can simply be run again.
 */
return new class extends Migration
{
    public function up(): void
    {
        if (!Schema::hasColumn('roles', 'base_role_id')) {
            Schema::table('roles', function (Blueprint $table) {
                $table->unsignedBigInteger('base_role_id')->nullable()->after('position');
            });
        }
        if (!Schema::hasColumn('roles', 'modules')) {
            Schema::table('roles', function (Blueprint $table) {
                $table->text('modules')->nullable()->after('base_role_id');
            });
        }
        if (!Schema::hasIndex('roles', 'roles_base_role_id_index')) {
            Schema::table('roles', function (Blueprint $table) {
                $table->index('base_role_id');
            });
        }
        if (!Schema::hasColumn('users', 'custom_role_id')) {
            Schema::table('users', function (Blueprint $table) {
                $table->unsignedBigInteger('custom_role_id')->nullable()->after('role_id');
            });
        }
        if (!Schema::hasIndex('users', 'users_custom_role_id_index')) {
            Schema::table('users', function (Blueprint $table) {
                $table->index('custom_role_id');
            });
        }

        // The two roles asked for when this was built
        $this->addRole('Executive Assistant', 'Executive Assistant', 'Mayor', ['documents', 'routing-slips', 'qr', 'audit-trail', 'reports', 'archived']);
        $this->addRole('Secretary', 'Secretary', 'Department Head', ['documents', 'routing-slips', 'qr', 'audit-trail', 'reports', 'archived']);
    }

    public function down(): void
    {
        DB::table('users')->whereNotNull('custom_role_id')->update(['custom_role_id' => null]);
        DB::table('roles')->whereNotNull('base_role_id')->delete();

        if (Schema::hasIndex('users', 'users_custom_role_id_index')) {
            Schema::table('users', fn (Blueprint $table) => $table->dropIndex('users_custom_role_id_index'));
        }
        if (Schema::hasColumn('users', 'custom_role_id')) {
            Schema::table('users', fn (Blueprint $table) => $table->dropColumn('custom_role_id'));
        }
        if (Schema::hasIndex('roles', 'roles_base_role_id_index')) {
            Schema::table('roles', fn (Blueprint $table) => $table->dropIndex('roles_base_role_id_index'));
        }
        foreach (['modules', 'base_role_id'] as $column) {
            if (Schema::hasColumn('roles', $column)) {
                Schema::table('roles', fn (Blueprint $table) => $table->dropColumn($column));
            }
        }
    }

    private function addRole(string $name, string $position, string $base, array $modules): void
    {
        $baseId = DB::table('roles')->where('role_name', $base)->whereNull('base_role_id')->value('role_id');
        if (!$baseId || DB::table('roles')->where('role_name', $name)->exists()) {
            return;
        }

        DB::table('roles')->insert([
            'role_name'    => $name,
            'position'     => $position,
            'base_role_id' => $baseId,
            'modules'      => json_encode($modules),
            'created_at'   => now(),
            'updated_at'   => now(),
        ]);
    }
};
