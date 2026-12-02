<?php

namespace App\Http\Controllers;

use App\Exceptions\DigitalCopyPageExistsException;
use App\Models\Document;
use App\Services\Document\DigitalCopyService;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Validation\Rule;

/**
 * Area OCR → "Save to document": the pages of a document's main file, scanned one at a time, go into ONE digital copy
 * (Word). A page already in the copy is added below or replaced (the person chooses); pages can be moved and removed.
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
        ], [
            'text.required' => 'There is no text to save.',
        ]);

        $text = trim($validated['text']);
        if ($text === '') {
            return response()->json(['message' => 'There is no text to save.', 'errors' => ['text' => ['There is no text to save.']]], 422);
        }

        $page = (int) $validated['page'];

        try {
            $result = $this->digitalCopies->savePage(
                Document::findOrFail($id),
                $page,
                $text,
                $request->user(),
                $validated['mode'] ?? DigitalCopyService::MODE_NEW,
                $request->ip(),
            );
        } catch (DigitalCopyPageExistsException $e) {
            // The person chooses: add below the saved text, or replace it
            return response()->json(['message' => $e->getMessage(), 'exists' => true, 'page' => $page], 409);
        }

        return response()->json($result + [
            'message' => match ($result['outcome']) {
                'added'    => "Page {$page} was saved to the document's digital copy.",
                'appended' => "The text was added below page {$page}'s saved text.",
                'replaced' => "Page {$page} of the digital copy was replaced.",
            },
        ]);
    }

    public function move(Request $request, int $id, int $page): JsonResponse
    {
        $validated = $request->validate([
            'direction' => ['required', Rule::in(['up', 'down'])],
        ]);

        $result = $this->digitalCopies->movePage(Document::findOrFail($id), $page, $validated['direction'], $request->user(), $request->ip());

        return response()->json($result + [
            'message' => $result['moved'] ? "Page {$page} was moved {$validated['direction']}." : "Page {$page} is already " . ($validated['direction'] === 'up' ? 'first.' : 'last.'),
        ]);
    }

    public function destroy(Request $request, int $id, int $page): JsonResponse
    {
        $result = $this->digitalCopies->removePage(Document::findOrFail($id), $page, $request->user(), $request->ip());

        return response()->json($result + [
            'message' => $result['pages'] === []
                ? "Page {$page} was removed. The digital copy has no pages left, so it was removed."
                : "Page {$page} was removed from the digital copy.",
        ]);
    }
}
