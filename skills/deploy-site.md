---
name: deploy-site
description: deploying a site, reading a failed deployment, editing the deploy script, push to deploy
---
# Deploy a site and fix failed deployments

## Deploy
1. Find the site with `search_sites` (filter_name is the domain).
2. Call `deploy_site`. It runs the site's deployment script and waits. If it returns `still_running`, check again with `get_deployment`, then `get_deployment_log`.
3. On success, confirm the site responds. On failure, read the end of the returned log.

Forge fails any deployment that runs longer than 10 minutes.

## Read a failure
The cause is almost always in the last 20 to 40 lines of the deployment log. Common ones:

| Log shows | Usual cause | Fix |
| --- | --- | --- |
| Composer memory or dependency errors | lock file out of date, or a private package without credentials | fix in the repository, or add Composer credentials (`search_api` "composer credentials") |
| `npm` or Vite build errors | missing Node dependency or a build that fails locally too | fix in the repository |
| Migration error | schema conflict or missing database access | read the exact SQL error; check `DB_*` with `get_environment` |
| `Permission denied` on `storage` or `bootstrap/cache` | ownership changed by a command run as root | fix ownership with `run_command`, after telling the user |
| Git authentication failure | deploy key or source control access removed | `update_site_repository`, or check the deploy key (`search_api` "deploy key") |
| Status `failed-build` | the build failed | read the build output in the log |

On a zero-downtime site a failed deployment leaves the previous release live, so the site stays up while you fix it. On a standard site a failure partway through can leave the site broken: check it with `diagnose_site`.

If a site is stuck on "deploying" and nothing is running, `reset_deployment_status` clears it.

## Edit the deploy script
Read it with `get_deployment_script`, change only what is needed, and write it back with `update_deployment_script`. Show the user the change first.

Zero-downtime sites (the default for new sites) depend on three macros. Keep all three:
- `$CREATE_RELEASE()` creates the release directory and clones the code into it.
- `$ACTIVATE_RELEASE()` points the `current` symlink at the new release.
- `$RESTART_QUEUES()` restarts the site's Laravel queues, and Horizon if it is used.

Forge puts `cd $FORGE_RELEASE_DIRECTORY` after `$CREATE_RELEASE()`. Commands that need the new code go after that line. Commands that must run once the release is live, such as restarting a background process, go after `$ACTIVATE_RELEASE()`.

Use Forge's variables instead of hard-coded values: `$FORGE_PHP` (the site's PHP binary), `$FORGE_COMPOSER`, `$FORGE_SITE_BRANCH`, `$FORGE_SITE_PATH`, `$FORGE_RELEASE_DIRECTORY`. Do not define your own variables with the `FORGE_` prefix.

Zero-downtime deployments can only be chosen when a site is created. Do not use them with Laravel Octane, which handles graceful restarts itself.

## Push to deploy
`set_push_to_deploy` turns automatic deployment on push on or off. It is on by default for new sites using GitHub, GitLab or Bitbucket. Sites on a custom Git provider need the deployment hook URL called from CI instead.

## Rolling back
Forge keeps the last few releases of a zero-downtime site (4 by default; `update_site` sets `deployment_retention`). The Forge API has no rollback operation: the user rolls back from the site's Deployments page in the Forge dashboard. The alternative is to revert the commit and deploy again.
