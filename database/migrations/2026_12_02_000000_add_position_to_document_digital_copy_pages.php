<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Order of the pages inside a document's digital copy (Word). New pages go in page-number order; people can move a
 * page up or down on the Digital Copy card, so the order is kept separately from the page number.
 */
return new class extends Migration
{
    public function up(): void
    {
        Schema::table('document_digital_copy_pages', function (Blueprint $table) {
            $table->unsignedInteger('position')->default(0)->after('page_number');
        });

        // Pages saved before this: in page-number order
        DB::table('document_digital_copy_pages')
            ->orderBy('document_id')
            ->orderBy('page_number')
            ->get(['id', 'document_id'])
            ->groupBy('document_id')
            ->each(function ($rows) {
                foreach ($rows->values() as $index => $row) {
                    DB::table('document_digital_copy_pages')->where('id', $row->id)->update(['position' => $index + 1]);
                }
            });
    }

    public function down(): void
    {
        Schema::table('document_digital_copy_pages', function (Blueprint $table) {
            $table->dropColumn('position');
        });
    }
};
