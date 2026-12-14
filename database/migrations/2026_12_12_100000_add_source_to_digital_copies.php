<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * A digital copy for each scanned file: the main file keeps its copy (source_attachment_id null) and each scanned
 * supporting file can have its own Word copy, built from the pages of that file read with Area OCR.
 *
 * MySQL / MariaDB: the old unique key (document_id, page_number) is also the index of the document_id foreign key, so
 * it can only be dropped once the new key (which starts with document_id too) exists. The first version of this
 * migration dropped it first and failed there; MySQL does not roll back schema changes, so that run left the new
 * columns behind. Every step below is skipped when it is already done, so a fresh database, one left by that failed
 * run, and one where the migration already worked (SQLite) all end with the same schema.
 */
return new class extends Migration
{
    private const OLD_UNIQUE = 'document_digital_copy_pages_document_id_page_number_unique';

    private const NEW_UNIQUE = 'digital_copy_pages_source_page_unique';

    public function up(): void
    {
        // A digital copy: the supporting file it was made from (null: the main file)
        if (!Schema::hasColumn('document_attachments', 'source_attachment_id')) {
            Schema::table('document_attachments', function (Blueprint $table) {
                $table->unsignedBigInteger('source_attachment_id')->nullable()->after('kind');
            });
        }
        if (!Schema::hasIndex('document_attachments', 'document_attachments_source_attachment_id_index')) {
            Schema::table('document_attachments', function (Blueprint $table) {
                $table->index('source_attachment_id');
            });
        }

        if (!Schema::hasColumn('document_digital_copy_pages', 'source_attachment_id')) {
            Schema::table('document_digital_copy_pages', function (Blueprint $table) {
                $table->unsignedBigInteger('source_attachment_id')->nullable()->after('document_id');
            });
        }
        // New key first, then the old one can go (see above)
        if (!Schema::hasIndex('document_digital_copy_pages', self::NEW_UNIQUE)) {
            Schema::table('document_digital_copy_pages', function (Blueprint $table) {
                $table->unique(['document_id', 'source_attachment_id', 'page_number'], self::NEW_UNIQUE);
            });
        }
        if (Schema::hasIndex('document_digital_copy_pages', self::OLD_UNIQUE)) {
            Schema::table('document_digital_copy_pages', function (Blueprint $table) {
                $table->dropUnique(self::OLD_UNIQUE);
            });
        }
    }

    public function down(): void
    {
        // The supporting files' pages cannot stay under the old key (page numbers repeat across files)
        DB::table('document_digital_copy_pages')->whereNotNull('source_attachment_id')->delete();

        // Old key back first, for the same foreign-key reason, then the new one and the column go
        Schema::table('document_digital_copy_pages', function (Blueprint $table) {
            $table->unique(['document_id', 'page_number'], self::OLD_UNIQUE);
        });
        Schema::table('document_digital_copy_pages', function (Blueprint $table) {
            $table->dropUnique(self::NEW_UNIQUE);
        });
        Schema::table('document_digital_copy_pages', function (Blueprint $table) {
            $table->dropColumn('source_attachment_id');
        });

        Schema::table('document_attachments', function (Blueprint $table) {
            $table->dropIndex(['source_attachment_id']);
            $table->dropColumn('source_attachment_id');
        });
    }
};
