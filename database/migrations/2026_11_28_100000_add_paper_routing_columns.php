<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * Paper-only documents: thick originals that are not uploaded travel with a printed routing slip, and every person
 * on the route scans its QR when the paper reaches them.
 *
 * documents.is_physical        no file in the system; the paper is tracked by scanning
 * documents.paper_contents     what the bundle holds ("2 folders, ~250 pages") so each receiver can check it
 * documents.paper_received_at  the current holder (or their office / OIC) scanned it in; null while on the way
 * routing_slips.received_at    when that hop was scanned in (received_by already exists)
 * document_route_stops.unconfirmed  the holder never tapped Forward: the next person's scan closed their step
 */
return new class extends Migration
{
    public function up(): void
    {
        Schema::table('documents', function (Blueprint $table) {
            $table->boolean('is_physical')->default(false)->after('is_internal');
            $table->string('paper_contents', 255)->nullable()->after('is_physical');
            $table->dateTime('paper_received_at')->nullable()->after('paper_contents');
            $table->unsignedBigInteger('paper_received_by')->nullable()->after('paper_received_at');
        });

        Schema::table('routing_slips', function (Blueprint $table) {
            $table->dateTime('received_at')->nullable()->after('received_by');
        });

        Schema::table('document_route_stops', function (Blueprint $table) {
            $table->boolean('unconfirmed')->default(false)->after('previously_approved_at');
        });
    }

    public function down(): void
    {
        Schema::table('document_route_stops', function (Blueprint $table) {
            $table->dropColumn('unconfirmed');
        });

        Schema::table('routing_slips', function (Blueprint $table) {
            $table->dropColumn('received_at');
        });

        Schema::table('documents', function (Blueprint $table) {
            $table->dropColumn(['is_physical', 'paper_contents', 'paper_received_at', 'paper_received_by']);
        });
    }
};
