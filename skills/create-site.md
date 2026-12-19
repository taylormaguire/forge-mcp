---
name: create-site
description: adding a new site to a server, connecting its repository, database and first deployment
---
# Create a site

## Before you start
Settle these with the user:
- Which server (`list_servers`; `get_server_overview` shows what is already on it and which PHP versions are installed).
- The domain. With `domain_mode: "on-forge"` the site gets a free `on-forge.com` address with HTTPS and no DNS work, which suits staging and previews but is not recommended for production. With `domain_mode: "custom"`, `name` is the user's own domain.
- The repository and branch, and whether deployment on push is wanted.
- Whether it needs a database.

## Steps
1. Database, if needed: `create_database` on the server, optionally with a user. Ask the user for the password or have them set it; do not invent one and leave it unrecorded.
2. `create_site` with at least `type` (`laravel`, `php`, `nextjs`, `nuxtjs`, `static-html`, `wordpress`, `statamic`, `symfony`, `other`) and `name`. Useful options:
   - `source_control_provider`, `repository` (for example `acme/app`) and `branch`
   - `php_version` (must be installed on the server)
   - `database_id` and `database_user_id` to wire the site to the database
   - `push_to_deploy`
   - `zero_downtime_deployments`: on by default and only selectable now. Turn it off for Laravel Octane sites. Next.js and Nuxt sites always use it.
   - `shared_paths` for files that must survive across releases, such as `storage` or an SQLite file. The `.env` file is shared automatically.
3. Creation runs in the background. Check `get_site` until the status settles.
4. Environment: review with `get_environment`, then `set_environment_variables` for the values the app needs. Ask the user for secrets rather than guessing.
5. First deployment: `deploy_site`. If it fails, follow the deploy-site skill.
6. Custom domain: follow the add-domain-and-ssl skill for DNS and the certificate.
7. Laravel extras, as needed: `enable_integration` for `laravel-scheduler`, `horizon`, `pulse`, `reverb`, `octane` or `inertia`; `create_background_process` for a queue worker (see queues-and-scheduler).

## Check
Finish with `diagnose_site`: the site status, the latest deployment and the domain status should all be healthy. Tell the user the address and anything still waiting on them, such as DNS.
