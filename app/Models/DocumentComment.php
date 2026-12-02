<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Factories\HasFactory;
use Illuminate\Database\Eloquent\Model;

class DocumentComment extends Model
{
    use HasFactory;

    protected $table = 'document_comments';

    protected $fillable = [
        'document_id',
        'user_id',
        'comment',
        'is_anchored',
        'quoted_text',
        // Anchored comments: the file (null: main document), version and page they are about
        'attachment_id',
        'version_number',
        'page_number',
        // Marked Fixed by the uploader; the comment's author can reopen it
        'fixed_at',
        'fixed_by',
    ];

    protected $casts = [
        'is_anchored'    => 'boolean',
        'attachment_id'  => 'integer',
        'version_number' => 'integer',
        'page_number'    => 'integer',
        'fixed_at'       => 'datetime',
    ];

    public function document()
    {
        return $this->belongsTo(Document::class, 'document_id', 'document_id');
    }

    public function user()
    {
        return $this->belongsTo(User::class, 'user_id', 'id');
    }
}
