<?php

namespace App\Http\Controllers;

use App\Http\Requests\StoreDocumentRequest;
use App\Models\Document;
use App\Models\DocumentComment;
use App\Services\Document\DocumentEditService;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;

/**
 * Editing a returned document in the system (DocumentEditService): the uploader's private drafts of the files they
 * uploaded, and the Fixed status of the anchored comments that guided the edit.
 */
class DocumentEditController extends Controller
{
    public function __construct(
        protected DocumentEditService $edits
    ) {}

    /** Save the edited file (built in the browser) as the uploader's draft of that file */
    public function saveDraft(Request $request, int $id): JsonResponse
    {
        $validated = $request->validate([
            // 'main' or the supporting file's id
            'target'     => ['required', 'string', 'regex:/^(main|\d+)$/'],
            'file'       => 'required|file|max:' . (StoreDocumentRequest::APP_MAX_UPLOAD_KB * 2),
            'operations' => 'required|json|max:2000000',
            'changes'    => 'required|json|max:500000',
            'ocr_text'   => 'nullable|string|max:5000000',
        ], [
            'file.uploaded' => 'The edited file could not be uploaded. The server accepts files up to ' . StoreDocumentRequest::maxUploadLabel() . '.',
        ]);

        $operations = json_decode($validated['operations'], true);
        $changes = json_decode($validated['changes'], true);
        if (!is_array($operations) || !is_array($changes)) {
            return response()->json(['message' => 'The edits could not be read. Try again.'], 422);
        }

        $draft = $this->edits->saveDraft(
            Document::findOrFail($id), $validated['target'], $request->file('file'), $operations, $changes,
            $validated['ocr_text'] ?? null, $request->user()
        );

        return response()->json([
            'message'  => 'Draft saved. Only you can see it until you resubmit the document.',
            'draft_id' => $draft->id,
        ]);
    }

    public function discardDraft(Request $request, int $id, string $target): JsonResponse
    {
        abort_unless(preg_match('/^(main|\d+)$/', $target) === 1, 404);
        $this->edits->discardDraft(Document::findOrFail($id), $target, $request->user());

        return response()->json(['message' => 'Draft discarded. The file stays as it was.']);
    }

    public function markFixed(Request $request, int $id, int $commentId): JsonResponse
    {
        $document = Document::findOrFail($id);
        $this->edits->markFixed($document, DocumentComment::with('user')->findOrFail($commentId), $request->user(), $request->ip());

        return response()->json(['message' => 'Comment marked as fixed.']);
    }

    public function reopen(Request $request, int $id, int $commentId): JsonResponse
    {
        $document = Document::findOrFail($id);
        $this->edits->reopen($document, DocumentComment::findOrFail($commentId), $request->user(), $request->ip());

        return response()->json(['message' => 'Comment reopened.']);
    }
}
