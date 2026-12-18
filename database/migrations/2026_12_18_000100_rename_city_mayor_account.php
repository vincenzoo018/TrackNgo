<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Support\Facades\DB;

/**
 * The City Mayor is now Hon. Joel Mayo Z. Almario. The Mayor's account (built-in Mayor role, no custom role) still
 * named after the previous mayor is renamed; past signatures already stamped on files keep the name they were made with.
 */
return new class extends Migration
{
    private const OLD = ['first_name' => 'Hon.', 'middle_name' => 'Michelle N.', 'last_name' => 'Rabat'];

    private const NEW = ['first_name' => 'Hon. Joel Mayo', 'middle_name' => 'Z.', 'last_name' => 'Almario'];

    public function up(): void
    {
        $this->rename(self::OLD, self::NEW);
    }

    public function down(): void
    {
        $this->rename(self::NEW, self::OLD);
    }

    private function rename(array $from, array $to): void
    {
        $mayorRoleId = DB::table('roles')->where('role_name', 'Mayor')->value('role_id');
        if (!$mayorRoleId) {
            return;
        }

        DB::table('users')
            ->where('role_id', $mayorRoleId)
            ->where('last_name', $from['last_name'])
            ->where('middle_name', $from['middle_name'])
            ->update($to + ['updated_at' => now()]);
    }
};
