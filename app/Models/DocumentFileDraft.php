<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;

/**
 * A file of a returned document edited in the system by the person who uploaded it, kept private until they
 * resubmit (DocumentEditService). attachment_id null: the main document.
 */
class DocumentFileDraft extends Model
{
    protected $fillable = [
        'document_id',
        'user_id',
        'attachment_id',
        'base_path',
        'file_path',
        'operations',
        'changes',
        'ocr_text',
    ];

    protected $casts = [
        'operations' => 'array',
        'changes'    => 'array',
    ];

    /** The draft's own file path and the text are never sent to the page */
    protected $hidden = ['file_path', 'base_path', 'ocr_text'];

    public function document()
    {
        return $this->belongsTo(Document::class, 'document_id', 'document_id');
    }

    public function attachment()
    {
        return $this->belongsTo(DocumentAttachment::class, 'attachment_id', 'attachment_id');
    }
}
