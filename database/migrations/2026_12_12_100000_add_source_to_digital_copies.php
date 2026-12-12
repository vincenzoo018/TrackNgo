<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * A digital copy for each scanned file: the main file keeps its copy (source_attachment_id null) and each scanned
 * supporting file can have its own Word copy, built from the pages of that file read with Area OCR.
 */
return new class extends Migration
{
    public function up(): void
    {
        Schema::table('document_attachments', function (Blueprint $table) {
            // A digital copy: the supporting file it was made from (null: the main file)
            $table->unsignedBigInteger('source_attachment_id')->nullable()->after('kind');
            $table->index('source_attachment_id');
        });

        Schema::table('document_digital_copy_pages', function (Blueprint $table) {
            $table->unsignedBigInteger('source_attachment_id')->nullable()->after('document_id');
            $table->dropUnique(['document_id', 'page_number']);
            $table->unique(['document_id', 'source_attachment_id', 'page_number'], 'digital_copy_pages_source_page_unique');
        });
    }

    public function down(): void
    {
        Schema::table('document_digital_copy_pages', function (Blueprint $table) {
            $table->dropUnique('digital_copy_pages_source_page_unique');
        });
        \Illuminate\Support\Facades\DB::table('document_digital_copy_pages')->whereNotNull('source_attachment_id')->delete();
        Schema::table('document_digital_copy_pages', function (Blueprint $table) {
            $table->dropColumn('source_attachment_id');
            $table->unique(['document_id', 'page_number']);
        });

        Schema::table('document_attachments', function (Blueprint $table) {
            $table->dropIndex(['source_attachment_id']);
            $table->dropColumn('source_attachment_id');
        });
    }
};
