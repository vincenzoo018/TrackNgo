<?php

namespace App\Services\Document;

use RuntimeException;
use ZipArchive;

/**
 * A Word (.docx) file built from plain text, the same format as resources/js/lib/docx-text.ts (Calibri 11, justified,
 * A4 with 1-inch margins). Each saved page starts on a new Word page, with no heading, so the copy reads like the
 * scanned document. The title and note are kept in the file's properties (File → Info in Word), not on the page.
 * Paragraphs are separated by a blank line; a single line break is kept as a break.
 */
class DigitalCopyDocx
{
    private const RUN = '<w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:cs="Calibri"/><w:sz w:val="22"/></w:rPr>';
    /** At the start of a page's first paragraph: that page begins on a new Word page (the in-app viewer splits on it too) */
    private const PAGE_BREAK = '<w:r><w:br w:type="page"/></w:r>';

    /**
     * @param  list<string>  $pages  each page's text, in the copy's order
     * @return string the .docx file's bytes
     */
    public function build(string $title, string $note, array $pages): string
    {
        $body = '';
        foreach (array_values($pages) as $index => $text) {
            $paragraphs = array_values(array_filter(array_map('trim', preg_split('/\n{2,}/', str_replace(["\r\n", "\r"], "\n", $text)) ?: [])));
            foreach ($paragraphs ?: [''] as $number => $paragraph) {
                $body .= $this->paragraph($paragraph, self::RUN, 'both', 200, $index > 0 && $number === 0);
            }
        }
        if ($body === '') {
            $body = $this->paragraph('', self::RUN, 'both', 200);
        }

        $document = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            . '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>'
            . $body
            . '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr>'
            . '</w:body></w:document>';

        $temp = tempnam(sys_get_temp_dir(), 'tng-docx');
        $zip = new ZipArchive();
        if ($temp === false || $zip->open($temp, ZipArchive::OVERWRITE) !== true) {
            throw new RuntimeException('The Word file could not be created.');
        }
        $zip->addFromString('[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            . '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
            . '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
            . '<Default Extension="xml" ContentType="application/xml"/>'
            . '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>'
            . '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>'
            . '</Types>');
        $zip->addFromString('_rels/.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            . '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
            . '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>'
            . '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>'
            . '</Relationships>');
        $zip->addFromString('word/document.xml', $document);
        $zip->addFromString('docProps/core.xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            . '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" '
            . 'xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" '
            . 'xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">'
            . '<dc:title>' . $this->escape($title) . '</dc:title>'
            . '<dc:description>' . $this->escape($note) . '</dc:description>'
            . '<dc:creator>TrackNGo</dc:creator>'
            . '<dcterms:modified xsi:type="dcterms:W3CDTF">' . gmdate('Y-m-d\TH:i:s\Z') . '</dcterms:modified>'
            . '</cp:coreProperties>');
        $zip->close();

        $bytes = (string) file_get_contents($temp);
        @unlink($temp);

        return $bytes;
    }

    /** One paragraph; single line breaks inside it are kept. $newPage: it starts on a new Word page */
    private function paragraph(string $text, string $run, string $align, int $after, bool $newPage = false): string
    {
        $runs = implode("<w:r>{$run}<w:br/></w:r>", array_map(
            fn (string $line) => "<w:r>{$run}<w:t xml:space=\"preserve\">" . $this->escape($line) . '</w:t></w:r>',
            explode("\n", $text),
        ));
        $break = $newPage ? self::PAGE_BREAK : '';

        return "<w:p><w:pPr><w:spacing w:after=\"{$after}\" w:line=\"276\" w:lineRule=\"auto\"/><w:jc w:val=\"{$align}\"/></w:pPr>{$break}{$runs}</w:p>";
    }

    /** XML-safe text: markup escaped, characters XML 1.0 does not allow removed */
    private function escape(string $text): string
    {
        $clean = (string) preg_replace('/[^\x{9}\x{A}\x{D}\x{20}-\x{D7FF}\x{E000}-\x{FFFD}\x{10000}-\x{10FFFF}]/u', '', $text);

        return htmlspecialchars($clean, ENT_XML1 | ENT_QUOTES, 'UTF-8');
    }
}
