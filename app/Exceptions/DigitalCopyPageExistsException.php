<?php

namespace App\Exceptions;

use RuntimeException;

/** "Save to document" on a page that is already in the digital copy: the person chooses Add below or Replace */
class DigitalCopyPageExistsException extends RuntimeException
{
    public function __construct(public readonly int $pageNumber)
    {
        parent::__construct("Page {$pageNumber} is already in the digital copy.");
    }
}
