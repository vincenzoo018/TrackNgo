<?php

namespace App\Services;

use App\Services\Cart\ArtaMonitor;
use App\Services\Document\AutoReleaseService;
use App\Services\Email\EmailService;
use Illuminate\Support\Facades\Artisan;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\Log;
use Throwable;

use function Illuminate\Support\defer;

/**
 * Overdue notices, automatic releases, SMS / email retries and queued jobs normally run from the scheduler
 * (routes/console.php, one cron entry for `php artisan schedule:run`). If that cron is missing or stopped on the
 * server, these would silently stop, so while the scheduler has not run for SCHEDULER_STALE_SECONDS, signed-in page
 * loads run them instead: after the response is sent (nobody waits), at most once a minute across all users.
 */
class BackgroundTasks
{
    public const HEARTBEAT_KEY = 'scheduler:last-run';

    private const SCHEDULER_STALE_SECONDS = 180;

    /** Called by the scheduler every minute */
    public static function heartbeat(): void
    {
        Cache::put(self::HEARTBEAT_KEY, now()->getTimestamp(), 3600);
    }

    public static function schedulerRunning(): bool
    {
        $last = Cache::get(self::HEARTBEAT_KEY);

        return $last !== null && now()->getTimestamp() - (int) $last < self::SCHEDULER_STALE_SECONDS;
    }

    /** From page loads: runs the scheduler's work when the scheduler is not running */
    public function runIfSchedulerIsDown(): void
    {
        if (app()->runningUnitTests() || self::schedulerRunning() || !Cache::add('background-tasks:fallback', true, 60)) {
            return;
        }

        defer(function () {
            foreach ([
                'ARTA monitor'  => fn () => app(ArtaMonitor::class)->run(),
                'auto-release'  => fn () => app(AutoReleaseService::class)->run(),
                'pending SMS'   => fn () => app(SmsService::class)->sendDue(),
                'pending email' => fn () => app(EmailService::class)->sendDeferred(),
                // Email retries waiting on the queue (a short run that stops when the queue is empty). --sleep=0: an
                // idle worker otherwise sleeps 3 s before it notices the queue is empty, which held up a page load
                'queue'         => fn () => Artisan::call('queue:work', ['--stop-when-empty' => true, '--max-time' => 20, '--sleep' => 0]),
            ] as $task => $run) {
                try {
                    $run();
                } catch (Throwable $e) {
                    Log::error("Background task ({$task}) failed while the scheduler is not running", ['error' => $e->getMessage()]);
                }
            }
        }, 'background-tasks');
    }
}
