<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * Digital copy of a scanned document: the text people read with Area OCR and saved, page by page, is kept here and
 * rebuilt into one Word file attached to the document (document_attachments.kind = 'digital_copy').
 */
return new class extends Migration
{
    public function up(): void
    {
        Schema::table('document_attachments', function (Blueprint $table) {
            // null: an ordinary attached file; 'digital_copy': the Word copy built from the saved OCR pages
            $table->string('kind', 30)->nullable()->after('reason');
        });

        Schema::create('document_digital_copy_pages', function (Blueprint $table) {
            $table->id();
            $table->unsignedBigInteger('document_id');
            $table->unsignedInteger('page_number');
            $table->longText('text');
            $table->unsignedBigInteger('saved_by')->nullable();
            $table->timestamps();

            $table->unique(['document_id', 'page_number']);
            $table->foreign('document_id')->references('document_id')->on('documents')->onDelete('cascade');
            $table->foreign('saved_by')->references('id')->on('users')->nullOnDelete();
        });
    }

    public function down(): void
    {
        Schema::dropIfExists('document_digital_copy_pages');
        Schema::table('document_attachments', function (Blueprint $table) {
            $table->dropColumn('kind');
        });
    }
};
