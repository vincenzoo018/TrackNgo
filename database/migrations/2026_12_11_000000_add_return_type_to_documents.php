<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * Why a document was returned: "content" (the reviewer annotated what to change in the file) or "supporting"
 * (a supporting document is missing). Cleared with return_reason when the uploader resubmits.
 */
return new class extends Migration
{
    public function up(): void
    {
        Schema::table('documents', function (Blueprint $table) {
            $table->string('return_type', 20)->nullable()->after('return_reason');
        });
    }

    public function down(): void
    {
        Schema::table('documents', function (Blueprint $table) {
            $table->dropColumn('return_type');
        });
    }
};
