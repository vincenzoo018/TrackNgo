import type { DigitizedDocument, OcrProgress } from '@/lib/ocr';

/**
 * Reads an uploaded file at filing or on a new version (text, OCR, searchable PDF) within the upload budget. The OCR
 * module (PDF.js, Tesseract) is loaded here, when a file is picked, rather than with every page that has an upload form.
 */
export async function digitizeUpload(file: File, options: { onProgress?: OcrProgress; maxBytes?: number } = {}): Promise<DigitizedDocument> {
    const { UPLOAD_OCR_BUDGET_MS, digitizeDocument, withTimeout } = await import('@/lib/ocr');

    return withTimeout(
        digitizeDocument(file, { ...options, deadline: Date.now() + UPLOAD_OCR_BUDGET_MS }),
        // A minute past the budget: a slow OCR can never block submitting a document
        UPLOAD_OCR_BUDGET_MS + 60000,
    );
}
