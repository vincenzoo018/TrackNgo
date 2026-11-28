<?php

use App\Models\TeamInvitation;
use App\Services\BackgroundTasks;
use Illuminate\Support\Facades\Schedule;

Schedule::call(function () {
    TeamInvitation::query()
        ->whereNotNull('expires_at')
        ->where('expires_at', '<', now())
        ->delete();
})->daily()->description('Delete expired team invitations');

// The scheduler is alive: page loads stop running its work themselves (see BackgroundTasks)
Schedule::call(fn () => BackgroundTasks::heartbeat())->everyMinute()->name('scheduler-heartbeat');

// ARTA monitoring: overdue notices (1st, 2nd, Final) by SMS / email as soon as a document falls due
Schedule::command('arta:monitor')->everyMinute()->withoutOverlapping();

// Approved documents nobody released at Receiving within the working days set in System Configuration
Schedule::command('documents:auto-release')->everyMinute()->withoutOverlapping();

// Officer-in-Charge designations that started or ended today move the waiting documents (LGC Sec. 46)
Schedule::command('oic:sync')->everyFiveMinutes()->withoutOverlapping();

// SMS that failed once (timeout, Semaphore busy) or were paced past the per-minute limit are retried here
Schedule::command('sms:send-pending')->everyMinute()->withoutOverlapping();

// Emails held back by the provider's sending limit go out once it allows; sends interrupted half-way are marked failed
Schedule::command('email:send-pending')->everyMinute()->withoutOverlapping();

// Queued jobs (email retries after a temporary failure), so the scheduler alone is enough; a separate
// `php artisan queue:work` (or `composer dev`) may run as well, the queue hands each job to one worker only
Schedule::command('queue:work --stop-when-empty --max-time=50')->everyMinute()->withoutOverlapping();
