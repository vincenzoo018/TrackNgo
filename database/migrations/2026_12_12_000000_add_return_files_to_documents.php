<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * The files a content-correction return sends back to the uploader: "main" and/or supporting file ids, the files
 * the person who returned it annotated (an open anchored comment). Only those can be edited or replaced; the other
 * files stay as approved. Null: no limit (a document returned before this rule). Cleared on resubmit.
 */
return new class extends Migration
{
    public function up(): void
    {
        Schema::table('documents', function (Blueprint $table) {
            $table->json('return_files')->nullable()->after('return_type');
        });

        // Documents waiting for a content correction now: the files their returner annotated
        $returned = DB::table('documents')
            ->whereRaw('lower(status) = ?', ['returned'])
            ->where('return_type', 'content')
            ->where(fn ($q) => $q->where('is_physical', false)->orWhereNull('is_physical'))
            ->pluck('document_id');

        foreach ($returned as $documentId) {
            $returner = DB::table('routing_slips')->where('document_id', $documentId)->where('action', 'return')
                ->orderByDesc('slip_id')->value('from_user_id');
            if (!$returner) {
                continue;
            }

            $files = DB::table('document_attachments')->where('document_id', $documentId)
                ->get(['attachment_id', 'kind', 'superseded_at'])->keyBy('attachment_id');
            $mainVersion = (int) (DB::table('document_revisions')->where('document_id', $documentId)->max('version_number') ?: 1);
            $targets = [];

            // Notes on the files as they are now (one on an earlier version is about a file already replaced; one on
            // the digital copy is about the main document)
            $annotated = DB::table('document_comments')->where('document_id', $documentId)->where('user_id', $returner)
                ->where('is_anchored', true)->whereNull('fixed_at')->get(['attachment_id', 'version_number']);
            foreach ($annotated as $comment) {
                if (!$comment->attachment_id) {
                    if ($comment->version_number === null || (int) $comment->version_number === $mainVersion) {
                        $targets['main'] = 'main';
                    }
                    continue;
                }
                $file = $files->get($comment->attachment_id);
                if ($file && $file->kind !== null) {
                    $targets['main'] = 'main';
                } elseif ($file && $file->superseded_at === null) {
                    $targets[(int) $file->attachment_id] = (int) $file->attachment_id;
                }
            }

            if ($targets !== []) {
                DB::table('documents')->where('document_id', $documentId)->update(['return_files' => json_encode(self::ordered($targets))]);
            }
        }
    }

    public function down(): void
    {
        Schema::table('documents', function (Blueprint $table) {
            $table->dropColumn('return_files');
        });
    }

    /** "main" first, then the supporting files in upload order */
    private static function ordered(array $targets): array
    {
        $ids = array_values(array_filter($targets, 'is_int'));
        sort($ids);

        return array_merge(isset($targets['main']) ? ['main'] : [], $ids);
    }
};
