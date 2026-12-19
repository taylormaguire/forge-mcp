---
name: queues-and-scheduler
description: queue workers, Horizon, other background processes, and Laravel's scheduler on Forge
---
# Queues, background processes and the scheduler

Forge runs long-lived processes under Supervisor and calls them background processes (they were called daemons). Queue workers, Horizon, Reverb and Octane all run this way.

## See what is running
`list_background_processes` on the server shows each process, its command and its status (`running`, `stopped`, `fatal`, `backoff`, `exited`). Filter by `filter_site_id` for one site. `get_background_process_log` shows why a process keeps exiting.

## Queue worker
`create_background_process` with:
- `name`, for example `app-queue`
- `site_id` to tie it to the site
- `command`, for example `php artisan queue:work redis --sleep=3 --tries=3 --max-time=3600`
- `user`: `forge` (use `root` only if the user asks for it)
- `directory`: the site's current path; on a zero-downtime site that is the `current` directory, for example `/home/forge/example.com/current`
- `processes`: how many copies to run

Check the queue connection in `get_environment` (`QUEUE_CONNECTION`) matches the command.

## Horizon
`enable_integration` with `horizon` sets up the Horizon process for the site. Horizon must already be installed in the application. `get_integration` shows its state.

## Keep workers on the new code
Workers load the application once, so they run old code until restarted.
- Zero-downtime sites: keep `$RESTART_QUEUES()` in the deploy script. It restarts the site's queues, and Horizon if used.
- Other processes: add `sudo supervisorctl restart daemon-<id>:*` to the deploy script, after `$ACTIVATE_RELEASE()` on zero-downtime sites, where `<id>` is the background process ID.
- By hand: `background_process_action` with `restart`, or `run_command` with `php artisan queue:restart`.

## Scheduler
`enable_integration` with `laravel-scheduler` adds the every-minute job that runs `php artisan schedule:run` for the site. `get_integration` shows whether it exists. For other cron work use `create_scheduled_job` on the server with `command`, `user` and `frequency` (`minutely`, `hourly`, `nightly`, `weekly`, `monthly`, `reboot`, or `custom` with `cron`).

To hear about a scheduled task that stops running, create a heartbeat with `create_heartbeat` and add `->thenPing('<ping url>')` to the task in the scheduler. `list_heartbeats` shows the existing ones.

## Octane, Reverb, Pulse, Inertia SSR
`enable_integration` handles each:
- `octane` with `options: { "port": "8000", "server": "frankenphp" }` (`swoole`, `roadrunner` or `frankenphp`). Do not combine Octane with zero-downtime deployments.
- `reverb` with `options: { "host": "...", "port": "8080", "connections": 1000 }`
- `pulse` and `inertia` take no options.

## When jobs are not processing
1. `list_background_processes`: is the worker `running`? If it is `fatal` or `backoff`, read `get_background_process_log`.
2. `failed_jobs` with action `list` shows the failed jobs, their queues and when they failed.
3. `get_site_log` with `search` set to the job's class, or `since` set to the failure time, finds the exception and its stack trace.
4. Fix the cause, then `background_process_action` with `restart`.

## Failed jobs
`failed_jobs` runs Artisan in the site's directory:
- `retry` with `ids`, or `["all"]`, puts jobs back on the queue. A retried job runs its side effects again, such as charging a card or sending an email, so check with the user first and retry after the cause is fixed.
- `forget` with `ids` deletes jobs without running them; `flush` deletes every failed job. Neither can be undone, so say which jobs will go.
