<?php

namespace App\Support;

use Illuminate\Http\UploadedFile;
use ZipArchive;

/**
 * What a signed copy built in the browser really is, read from its content.
 *
 * PHP's own type detection (libmagic, used by the "mimes" rule and by store()) cannot be trusted for these: a Word
 * file saved again after the signature table is added keeps every part, but in an order libmagic does not look
 * for, so it reports "application/octet-stream". The copy was then refused ("must be a file of type: pdf, docx")
 * and would have been stored as .bin.
 */
final class SignedCopyFile
{
    public const MIME = [
        'pdf'  => 'application/pdf',
        'docx' => 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    ];

    public const INVALID = 'The signed copy must be a PDF or Word (.docx) file. Reload the page and stamp the signatures again.';

    /** 'pdf', 'docx', or null when the file is neither */
    public static function kind(UploadedFile $file): ?string
    {
        $path = $file->getRealPath();
        if (!$path || !is_file($path)) {
            return null;
        }

        $handle = fopen($path, 'rb');
        $head = $handle ? (string) fread($handle, 4) : '';
        if ($handle) {
            fclose($handle);
        }

        if ($head === '%PDF') {
            return 'pdf';
        }

        return str_starts_with($head, "PK\x03\x04") && self::isWordPackage($path) ? 'docx' : null;
    }

    /** The MIME type of a stored signed copy, from its extension (never guessed from the content, see above) */
    public static function mimeOf(string $path): ?string
    {
        return self::MIME[strtolower(pathinfo($path, PATHINFO_EXTENSION))] ?? null;
    }

    /** A Word document: a zip holding the package's content types and the document body */
    private static function isWordPackage(string $path): bool
    {
        $zip = new ZipArchive();
        if ($zip->open($path, ZipArchive::RDONLY) !== true) {
            return false;
        }

        try {
            return $zip->locateName('[Content_Types].xml') !== false && $zip->locateName('word/document.xml') !== false;
        } finally {
            $zip->close();
        }
    }
}
