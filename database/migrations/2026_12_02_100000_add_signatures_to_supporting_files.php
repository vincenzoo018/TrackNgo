<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * Signing supporting files: on "Sign & Approve" the signer chooses which of the document's supporting files also get
 * their signature (the main document always does). Each choice is kept with the signature (and a fingerprint of the
 * file signed), and each signed supporting file gets its own stamped copy, like the main document's signed copy.
 */
return new class extends Migration
{
    public function up(): void
    {
        Schema::create('document_attachment_signatures', function (Blueprint $table) {
            $table->id();
            $table->unsignedBigInteger('attachment_id');
            $table->unsignedBigInteger('signature_id');
            // sha256 of the supporting file when it was signed
            $table->string('file_hash', 64)->nullable();
            $table->timestamps();

            $table->unique(['attachment_id', 'signature_id']);
            $table->foreign('attachment_id')->references('attachment_id')->on('document_attachments')->cascadeOnDelete();
            $table->foreign('signature_id')->references('signature_id')->on('digital_signatures')->cascadeOnDelete();
        });

        Schema::table('document_attachments', function (Blueprint $table) {
            // The supporting file with the signatures given on it so far stamped (built in the browser)
            $table->string('signed_file_path')->nullable()->after('file_path');
            $table->unsignedInteger('signed_copy_signatures')->default(0)->after('signed_file_path');
        });
    }

    public function down(): void
    {
        Schema::table('document_attachments', function (Blueprint $table) {
            $table->dropColumn(['signed_file_path', 'signed_copy_signatures']);
        });
        Schema::dropIfExists('document_attachment_signatures');
    }
};
