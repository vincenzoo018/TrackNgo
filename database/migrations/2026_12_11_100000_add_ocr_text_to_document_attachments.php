<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * A supporting file's text (read at upload, or later with "Scan Text"), as the main document keeps its own in
 * documents.ocr_text: the viewer's OCR Text view, Find, Copy and Export work on supporting files too.
 */
return new class extends Migration
{
    public function up(): void
    {
        Schema::table('document_attachments', function (Blueprint $table) {
            $table->longText('ocr_text')->nullable()->after('file_type');
        });
    }

    public function down(): void
    {
        Schema::table('document_attachments', function (Blueprint $table) {
            $table->dropColumn('ocr_text');
        });
    }
};
