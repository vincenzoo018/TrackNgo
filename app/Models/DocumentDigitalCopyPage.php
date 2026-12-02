<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;

/** One page of a document's digital copy: the text read by Area OCR, checked and saved by someone involved */
class DocumentDigitalCopyPage extends Model
{
    protected $fillable = [
        'document_id',
        'page_number',
        'position',
        'text',
        'saved_by',
    ];

    protected $casts = [
        'page_number' => 'integer',
        'position'    => 'integer',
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
