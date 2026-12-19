---
name: databases-and-backups
description: creating databases and users, backup schedules, running a backup, restoring one
---
# Databases and backups

## Databases and users
- `list_databases` and `list_database_users` show what a server has.
- `create_database` creates a database, optionally with a new user in the same call (`user`, `password`).
- `create_database_user` creates a user with access to chosen databases (`database_ids`); `read_only: true` suits reporting tools.
- If databases were created on the server outside Forge, the "synchronizations" operation brings Forge's list up to date (`search_api` "database synchronize").

Passwords: ask the user to supply one, or agree with them how a generated one will be recorded. This connection masks passwords in responses, so a password you invent and do not hand over is lost.

Deleting a database (`delete_database`) drops all of its data. It needs full access and the user's explicit agreement. Run a backup first.

## Backup configurations
A backup configuration is a schedule that writes dumps of chosen databases to a storage provider: a bucket the organization has connected to Forge.
- `list_backup_configurations` shows schedule, storage, retention and covered databases.
- Creating or changing a configuration, and connecting a storage provider, go through `search_api` ("backup configuration", "storage provider"). A configuration needs `storage_provider_id`, `frequency` (`hourly`, `daily`, `weekly` or `custom` with `cron`), `database_ids` and `retention`.

If a server has databases and no backup configuration, say so. It is the most common gap.

## Take a backup now
`run_backup` with the `backup_configuration_id`. Then `list_backups` until the newest one shows a finished status. Do this before risky migrations, before deleting anything, and before a restore.

## Restore
`restore_backup` overwrites the target database with the backup's contents. Everything written since that backup is lost. It needs full access and `confirm: true`.

Before restoring:
1. Confirm with the user which backup (`list_backups`: date, size, status) and which database.
2. Take a fresh backup of the current state with `run_backup`, so the restore itself can be undone.
3. Consider putting the site into maintenance mode (`enable_integration` with `laravel-maintenance`) so no writes arrive mid-restore, and take it out again afterwards (`disable_integration`).

A safer pattern when the user only needs some data back: create a new database, restore into that, and copy what is needed.
