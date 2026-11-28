<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * system_settings          switches the Administrator changes in System Configuration (SMS / email power, auto-release days)
 * contact_verifications    one-time codes that prove an account's mobile number and email are real before they are saved
 * documents.release_ready_at  when an approved document reached Receiving for release (the auto-release clock starts here;
 *                             a paper-only document's clock starts when its paper is scanned in at Receiving instead)
 */
return new class extends Migration
{
    public function up(): void
    {
        Schema::create('system_settings', function (Blueprint $table) {
            $table->string('key', 64)->primary();
            $table->text('value')->nullable();
            $table->unsignedBigInteger('updated_by')->nullable();
            $table->timestamps();
        });

        Schema::create('contact_verifications', function (Blueprint $table) {
            $table->id();
            $table->string('channel', 10);
            $table->string('destination', 120);
            $table->string('code_hash');
            $table->unsignedBigInteger('requested_by');
            $table->unsignedTinyInteger('attempts')->default(0);
            $table->unsignedTinyInteger('sends')->default(1);
            $table->dateTime('expires_at');
            $table->dateTime('last_sent_at');
            $table->dateTime('verified_at')->nullable();
            $table->dateTime('consumed_at')->nullable();
            $table->timestamps();
            $table->index(['requested_by', 'channel', 'destination']);
            $table->index(['channel', 'destination', 'created_at']);
        });

        Schema::table('documents', function (Blueprint $table) {
            $table->dateTime('release_ready_at')->nullable()->after('completed_at');
        });

        // Documents already waiting at Receiving start their clock from their last change
        DB::table('documents')->whereRaw('LOWER(status) = ?', ['approved'])->update(['release_ready_at' => DB::raw('updated_at')]);
    }

    public function down(): void
    {
        Schema::table('documents', function (Blueprint $table) {
            $table->dropColumn('release_ready_at');
        });
        Schema::dropIfExists('contact_verifications');
        Schema::dropIfExists('system_settings');
    }
};
