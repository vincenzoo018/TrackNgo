<?php

namespace App\Http\Controllers;

use App\Exceptions\DigitalCopyPageExistsException;
use App\Models\Document;
use App\Services\Document\DigitalCopyService;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Validation\Rule;

/**
 * Area OCR → "Save to document": the pages of a scanned file, read one at a time, go into that file's ONE digital copy
 * (Word): the main file's, or a scanned supporting file's (attachment_id). A page already in the copy is added below or
 * replaced (the person chooses); pages can be moved and removed.
 */
class DocumentDigitalCopyController extends Controller
{
    public function __construct(
        protected DigitalCopyService $digitalCopies
    ) {}

    public function store(Request $request, int $id): JsonResponse
    {
        $validated = $request->validate([
            'page' => 'required|integer|min:1|max:10000',
            'text' => 'required|string|max:200000',
            'mode' => ['nullable', Rule::in(DigitalCopyService::MODES)],
            'attachment_id' => 'nullable|integer',
        ], [
            'text.required' => 'There is no text to save.',
        ]);

        $text = trim($validated['text']);
        if ($text === '') {
            return response()->json(['message' => 'There is no text to save.', 'errors' => ['text' => ['There is no text to save.']]], 422);
        }

        $page = (int) $validated['page'];
        $document = Document::findOrFail($id);
        $source = $this->digitalCopies->sourceFor($document, $validated['attachment_id'] ?? null);

        try {
            $result = $this->digitalCopies->savePage(
                $document,
                $page,
                $text,
                $request->user(),
                $validated['mode'] ?? DigitalCopyService::MODE_NEW,
                $request->ip(),
                $source,
            );
        } catch (DigitalCopyPageExistsException $e) {
            // The person chooses: add below the saved text, or replace it
            return response()->json(['message' => $e->getMessage(), 'exists' => true, 'page' => $page], 409);
        }

        return response()->json($result + [
            'message' => match ($result['outcome']) {
                'added'    => $source ? "Page {$page} was saved to the digital copy of {$source->file_name}." : "Page {$page} was saved to the document's digital copy.",
                'appended' => "The text was added below page {$page}'s saved text.",
                'replaced' => "Page {$page} of the digital copy was replaced.",
            },
        ]);
    }

    public function move(Request $request, int $id, int $page): JsonResponse
    {
        $validated = $request->validate([
            'direction'     => ['required', Rule::in(['up', 'down'])],
            'attachment_id' => 'nullable|integer',
        ]);
        $document = Document::findOrFail($id);
        $source = $this->digitalCopies->sourceFor($document, $validated['attachment_id'] ?? null);

        $result = $this->digitalCopies->movePage($document, $page, $validated['direction'], $request->user(), $request->ip(), $source);

        return response()->json($result + [
            'message' => $result['moved'] ? "Page {$page} was moved {$validated['direction']}." : "Page {$page} is already " . ($validated['direction'] === 'up' ? 'first.' : 'last.'),
        ]);
    }

    public function destroy(Request $request, int $id, int $page): JsonResponse
    {
        $validated = $request->validate(['attachment_id' => 'nullable|integer']);
        $document = Document::findOrFail($id);
        $source = $this->digitalCopies->sourceFor($document, $validated['attachment_id'] ?? null);

        $result = $this->digitalCopies->removePage($document, $page, $request->user(), $request->ip(), $source);

        return response()->json($result + [
            'message' => $result['pages'] === []
                ? "Page {$page} was removed. The digital copy has no pages left, so it was removed."
                : "Page {$page} was removed from the digital copy.",
        ]);
    }
}
