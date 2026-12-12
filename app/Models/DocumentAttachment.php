<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Factories\HasFactory;
use Illuminate\Database\Eloquent\Model;

class DocumentAttachment extends Model
{
    use HasFactory;

    protected $primaryKey = 'attachment_id';

    protected $fillable = [
        'document_id',
        'user_id',
        'file_name',
        'file_path',
        'file_size',
        'file_type',
        // Text read from the file (at upload, or later with "Scan Text" in the viewer)
        'ocr_text',
        'reason',
        'kind',
        // A digital copy: the supporting file it was made from (null: the main file)
        'source_attachment_id',
        'signed_file_path',
        'signed_copy_signatures',
        // Edited in the system: the earlier version it replaced, its version, when it was replaced, what changed
        'previous_attachment_id',
        'version_number',
        'superseded_at',
        'changes',
    ];

    protected $casts = [
        'signed_copy_signatures' => 'integer',
        'previous_attachment_id' => 'integer',
        'source_attachment_id'   => 'integer',
        'version_number'         => 'integer',
        'superseded_at'          => 'datetime',
        'changes'                => 'array',
    ];

    /**
     * A file replaced by its corrected version takes its digital copy with it: the copy was made from the earlier
     * file (it becomes an earlier version too, and goes when the earlier versions are cleared)
     */
    protected static function booted(): void
    {
        static::updated(function (DocumentAttachment $file) {
            if ($file->kind === null && $file->superseded_at !== null && $file->wasChanged('superseded_at')) {
                static::where('document_id', $file->document_id)->where('kind', self::KIND_DIGITAL_COPY)
                    ->where('source_attachment_id', $file->attachment_id)->whereNull('superseded_at')
                    ->update(['superseded_at' => $file->superseded_at]);
            }
        });
    }

    /** Text read from a file in the browser, trimmed; nothing read is stored as null */
    public static function cleanText(mixed $text): ?string
    {
        $text = is_string($text) ? trim($text) : '';

        return $text === '' ? null : $text;
    }

    /** Replaced by an edited version (kept as its earlier version, no longer in the document's file list) */
    public function isSuperseded(): bool
    {
        return $this->superseded_at !== null;
    }

    /** The Word copy built from the pages saved with Area OCR (DigitalCopyService) */
    public const KIND_DIGITAL_COPY = 'digital_copy';

    /** Files a signature can be stamped on: PDF and photos (stamped into a PDF), Word (a "Signatures" table) */
    public const STAMPABLE_EXTENSIONS = ['pdf', 'docx', 'png', 'jpg', 'jpeg'];

    public function isDigitalCopy(): bool
    {
        return $this->kind === self::KIND_DIGITAL_COPY;
    }

    /**
     * A file the signers may choose to sign besides the main document: a supporting file of a type that can be stamped,
     * or the digital copy (Word), which is locked once it carries a signature (DigitalCopyService)
     */
    public function isStampable(): bool
    {
        return ($this->kind === null || $this->isDigitalCopy())
            && !$this->isSuperseded()
            && in_array(strtolower(pathinfo((string) $this->file_path, PATHINFO_EXTENSION)), self::STAMPABLE_EXTENSIONS, true);
    }

    /** Every signature stamped on this file (all versions of the document; see SignatureService for the current ones) */
    public function signatures()
    {
        return $this->belongsToMany(DigitalSignature::class, 'document_attachment_signatures', 'attachment_id', 'signature_id')
            ->withPivot('file_hash')
            ->withTimestamps();
    }

    public function document()
    {
        return $this->belongsTo(Document::class, 'document_id', 'document_id');
    }

    public function user()
    {
        return $this->belongsTo(User::class, 'user_id', 'id');
    }
}
