<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;

/**
 * One page of a digital copy: the text read by Area OCR, checked and saved by someone involved. The copy is the main
 * file's (source_attachment_id null) or a scanned supporting file's.
 */
class DocumentDigitalCopyPage extends Model
{
    protected $fillable = [
        'document_id',
        'source_attachment_id',
        'page_number',
        'position',
        'text',
        'saved_by',
    ];

    protected $casts = [
        'source_attachment_id' => 'integer',
        'page_number'          => 'integer',
        'position'             => 'integer',
    ];

    public function document()
    {
        return $this->belongsTo(Document::class, 'document_id', 'document_id');
    }

    public function saver()
    {
        return $this->belongsTo(User::class, 'saved_by', 'id');
    }
}
