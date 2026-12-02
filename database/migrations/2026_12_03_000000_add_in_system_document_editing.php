<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * Editing a returned document in the system. Only the person who uploaded a file edits it, while the document is
 * returned to them: Word files are typed into, PDFs and photos get replace text / add text / white-out. Each saved
 * edit is a private draft until they resubmit; then the main document becomes a new version and an edited supporting
 * file replaces the old one in the list (the old one is kept as its earlier version). What changed is kept with the
 * new version so the system can highlight it (files themselves stay clean). Anchored comments remember the file and
 * page they are about, and the uploader marks them Fixed.
 */
return new class extends Migration
{
    public function up(): void
    {
        Schema::create('document_file_drafts', function (Blueprint $table) {
            $table->id();
            $table->unsignedBigInteger('document_id');
            $table->unsignedBigInteger('user_id');
            // null: the main document; otherwise the supporting file being edited
            $table->unsignedBigInteger('attachment_id')->nullable();
            // The file the edits were made on (a draft is refused once that file is no longer current)
            $table->string('base_path');
            // The edited file (private: only its author opens it)
            $table->string('file_path');
            // The edits, re-applied to the original file whenever the draft is saved again
            $table->longText('operations')->nullable();
            // Where the file changed, highlighted in the system after resubmitting
            $table->longText('changes')->nullable();
            // Main document: the text of the edited file (searching)
            $table->longText('ocr_text')->nullable();
            $table->timestamps();

            $table->foreign('document_id')->references('document_id')->on('documents')->cascadeOnDelete();
            $table->foreign('user_id')->references('id')->on('users')->cascadeOnDelete();
            $table->foreign('attachment_id')->references('attachment_id')->on('document_attachments')->cascadeOnDelete();
        });

        Schema::table('document_revisions', function (Blueprint $table) {
            // Edited in the system: where this version differs from the one before (highlighted in the viewer)
            $table->longText('changes')->nullable()->after('revision_reason');
        });

        Schema::table('document_attachments', function (Blueprint $table) {
            // Edited supporting files: the earlier version this one replaced, and when this one was replaced
            $table->unsignedBigInteger('previous_attachment_id')->nullable()->after('kind');
            $table->unsignedInteger('version_number')->default(1)->after('previous_attachment_id');
            $table->timestamp('superseded_at')->nullable()->after('version_number');
            $table->longText('changes')->nullable()->after('superseded_at');
        });

        Schema::table('document_comments', function (Blueprint $table) {
            // Anchored comments: the file (null: main document), its version and the page they are about
            $table->unsignedBigInteger('attachment_id')->nullable()->after('quoted_text');
            $table->unsignedInteger('version_number')->nullable()->after('attachment_id');
            $table->unsignedInteger('page_number')->nullable()->after('version_number');
            // Marked Fixed by the uploader (the comment's author can reopen it)
            $table->timestamp('fixed_at')->nullable()->after('page_number');
            $table->unsignedBigInteger('fixed_by')->nullable()->after('fixed_at');
        });
    }

    public function down(): void
    {
        Schema::table('document_comments', function (Blueprint $table) {
            $table->dropColumn(['attachment_id', 'version_number', 'page_number', 'fixed_at', 'fixed_by']);
        });
        Schema::table('document_attachments', function (Blueprint $table) {
            $table->dropColumn(['previous_attachment_id', 'version_number', 'superseded_at', 'changes']);
        });
        Schema::table('document_revisions', function (Blueprint $table) {
            $table->dropColumn('changes');
        });
        Schema::dropIfExists('document_file_drafts');
    }
};
