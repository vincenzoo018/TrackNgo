import { useCallback, useRef, useState } from 'react';
import { digitizeUpload } from '@/lib/ocr-upload';

type ReadResult = { text: string; converted: boolean };

/**
 * A file told apart by what it is, not by object: Inertia's form copies its data whenever one field is set, and
 * each File becomes a new object (es-toolkit's cloneDeep: same name, type and bytes, but a new lastModified).
 */
export const fileKey = (file: File): string => `${file.name}\u0000${file.size}\u0000${file.type}`;

/**
 * Supporting files are read like the main document as they are added: their text (PDF text layer, OCR of scans and
 * photos, Word paragraphs) is kept to upload with them, and a scan or photo with text is replaced by its searchable
 * PDF (onConverted swaps it in the owner's list; compare with fileKey). One file at a time, so a 5-file upload never
 * runs five OCRs at once.
 */
export function useSupportingFileText(maxBytes: number) {
    const [results, setResults] = useState<Map<string, ReadResult>>(() => new Map());
    const [reading, setReading] = useState<string[]>([]);
    const queue = useRef<Promise<void>>(Promise.resolve());

    const read = useCallback((files: File[], onConverted: (original: File, converted: File) => void) => {
        if (!files.length) {
            return;
        }

        setReading(prev => [...prev, ...files.map(fileKey)]);
        files.forEach(file => {
            queue.current = queue.current.then(async () => {
                try {
                    const result = await digitizeUpload(file, { maxBytes });
                    setResults(prev => new Map(prev).set(fileKey(result.file), { text: result.text.trim(), converted: result.converted }));

                    if (result.file !== file) {
                        onConverted(file, result.file);
                    }
                } catch (error) {
                    // Kept as chosen, without text: "Scan Text" in the viewer can read it later
                    console.error('Error reading a supporting file:', error);
                } finally {
                    const key = fileKey(file);
                    setReading(prev => {
                        const index = prev.indexOf(key);

                        return index < 0 ? prev : [...prev.slice(0, index), ...prev.slice(index + 1)];
                    });
                }
            });
        });
    }, [maxBytes]);

    /** The text read from a file the owner already has (e.g. the main document moved to the supporting files) */
    const remember = useCallback((file: File, text: string, converted = false) => {
        setResults(prev => new Map(prev).set(fileKey(file), { text: text.trim(), converted }));
    }, []);

    const clear = useCallback(() => {
        setResults(new Map());
    }, []);

    return {
        read,
        remember,
        clear,
        /** Files still being read (submitting waits for them) */
        reading,
        isReading: (file: File) => reading.includes(fileKey(file)),
        textFor: (file: File) => results.get(fileKey(file))?.text ?? '',
        convertedFor: (file: File) => results.get(fileKey(file))?.converted ?? false,
    };
}
