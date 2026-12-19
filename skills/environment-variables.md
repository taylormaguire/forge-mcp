---
name: environment-variables
description: reading and changing a site's .env file safely without exposing secrets
---
# Environment variables

A site's environment lives in its `.env` file on the server. This connection is built so that secrets do not need to pass through the conversation.

## Read
`get_environment` returns the file with values masked as `[masked]`, except well-known non-secret settings such as `APP_ENV`, `APP_DEBUG`, `APP_URL`, `LOG_LEVEL`, `DB_CONNECTION`, `DB_HOST`, `QUEUE_CONNECTION`, `CACHE_STORE` and `SESSION_DRIVER`. That is enough to see which keys exist, which are empty, and how the app is wired.

Real values are returned only when the user has set `FORGE_REVEAL_SECRETS=true` on this server and you pass `reveal: true`. Only do that when the user asks to see them.

## Change
Use `set_environment_variables`:

```json
{ "site_id": 123, "set": { "QUEUE_CONNECTION": "redis", "MAIL_MAILER": "resend" }, "unset": ["OLD_FLAG"] }
```

It reads the real file on the server side, changes only the named keys, and writes it back. Every other line, including secrets you cannot see, is preserved. Values are quoted for you when they contain spaces or special characters.

Never write `[masked]` back to Forge: it would replace a real secret with that text. The server refuses requests that contain it.

When a new secret is needed, such as an API key, ask the user for it. Do not invent credentials. If the user would rather not paste a secret into the conversation, they can add it themselves in the site's environment settings in the Forge dashboard.

## Make the change take effect
- Laravel apps that cache configuration keep the old values until the cache is rebuilt: `run_command` with `php artisan config:cache`, or `deploy_site` if the deploy script does it.
- Queue workers and Horizon hold the old environment until restarted: `run_command` with `php artisan queue:restart`, or `php artisan horizon:terminate` for Horizon.
- Octane keeps the app in memory: `run_command` with `php artisan octane:reload`.

## Deploy scripts
Forge can make `.env` variables available to the deployment script; the user turns this on in the site's deployment settings. Forge's own injected variables all start with `FORGE_`, so do not name your own variables that way.

## Checks worth making
- `APP_DEBUG` should be `false` and `APP_ENV` should be `production` on a production site.
- On zero-downtime sites `.env` is a shared file, so it survives deployments. A value that "disappears" after a deploy usually means configuration was cached before the value was set.
