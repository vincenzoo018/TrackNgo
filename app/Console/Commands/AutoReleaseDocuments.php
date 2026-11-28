<?php

namespace App\Console\Commands;

use App\Services\Document\AutoReleaseService;
use Illuminate\Console\Command;

class AutoReleaseDocuments extends Command
{
    protected $signature = 'documents:auto-release';

    protected $description = 'Release approved documents nobody released at Receiving within the working days set in System Configuration';

    public function handle(AutoReleaseService $autoRelease): int
    {
        $count = $autoRelease->run();

        $this->info("Documents released automatically: {$count}.");

        return self::SUCCESS;
    }
}
