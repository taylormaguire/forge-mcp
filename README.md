# forge-mcp

An MCP server for [Laravel Forge](https://forge.laravel.com). It lets AI agents such as Claude Code, Claude Desktop, Cursor and Amp manage your Forge servers, sites, deployments, databases and logs.

It runs on your own machine over stdio and talks to the Forge API with your own token. Nothing is sent anywhere else.

This is an independent project. It is not made or endorsed by Laravel.

## What it does

- **69 tools** for everyday Forge work: servers, sites, domains and certificates, deployments, commands, environment files, databases and backups, background processes, failed queue jobs, scheduled jobs, firewall rules and Laravel integrations (Horizon, Octane, Reverb, Pulse, Inertia SSR, maintenance mode, scheduler).
- **One-call workflows**: `deploy_site` deploys and waits for the result, `diagnose_site` gathers status, deployments and logs for a broken site, `run_command` runs a command and returns its output.
- **The whole Forge API**: all 279 operations are reachable through `search_api`, `describe_api_operation` and `call_api`, generated from Forge's own OpenAPI spec.
- **Access levels**: read-only, read-write or full, set per connection and per organization. Irreversible actions need an explicit confirmation.
- **Secrets stay out of the conversation**: `.env` values, passwords and deploy hook tokens are masked. Variables can be changed without the agent ever reading the secrets around them.
- **No token in configuration files**: your Forge API token is kept in the system keychain or fetched from your password manager.
- **Agent skills**: nine Forge-specific guides the agent reads before deploying, debugging, adding a domain, provisioning a server and so on.

## Quick start

> The npm package is not published yet. Until it is, use [Run from source](#run-from-source) below.

1. Create a Forge API token at <https://forge.laravel.com/profile/api>. Give it only the scopes you want an agent to have.
2. Save it in your system keychain. You are asked to paste the token; it is not shown and is not written to any file.

   ```bash
   npx -y @taylormaguire/forge-mcp login
   ```

3. Add the server to your MCP client. No token goes in the client's configuration.

**Claude Code**

```bash
claude mcp add forge -- npx -y @taylormaguire/forge-mcp
```

**Claude Desktop, Cursor and other clients that use an `mcpServers` JSON block**

```json
{
  "mcpServers": {
    "forge": {
      "command": "npx",
      "args": ["-y", "@taylormaguire/forge-mcp"],
      "env": {
        "FORGE_ACCESS_LEVEL": "read-write"
      }
    }
  }
}
```

Then ask your agent something like "what's on my Forge account?" or "why did the last deploy of example.com fail?".

Requires Node.js 20 or newer.

### Run from source

```bash
git clone https://github.com/taylormaguire/forge-mcp.git
cd forge-mcp
npm install
```

`npm install` builds the server. Save your token with `node /path/to/forge-mcp/dist/index.js login`, then point your client at the server with `"command": "node"` and `"args": ["/path/to/forge-mcp/dist/index.js"]`.

## Where the token is kept

The server uses the first token it finds, looking in this order: `FORGE_API_TOKEN`, then `FORGE_API_TOKEN_COMMAND`, then the system keychain. The keychain or a password manager is the better choice.

**System keychain.** `login` saves the token in the macOS Keychain, or on Linux in the Secret Service keyring (GNOME Keyring, KWallet) through `secret-tool`. Windows is not supported yet; use a password manager there.

```bash
npx -y @taylormaguire/forge-mcp login    # paste the token at the prompt, or pipe it in
npx -y @taylormaguire/forge-mcp status   # shows which source is in use, never the token
npx -y @taylormaguire/forge-mcp logout   # removes the saved token
```

**Password manager.** Set `FORGE_API_TOKEN_COMMAND` to a command that prints the token, and the token is never stored by this server at all:

```json
"env": {
  "FORGE_API_TOKEN_COMMAND": "op read \"op://Private/Forge/credential\""
}
```

That example is the 1Password CLI; `pass show forge/token` works the same way. The first line the command prints is used. The command runs when the first tool is called, so your password manager may ask you to approve at that point.

**Environment variable.** `FORGE_API_TOKEN` still works, and wins when it is set. It leaves the token as plain text in your client's configuration file, where it can be read by anything that reads that file: backups, a dotfiles repository, or the agent itself.

Things to know:

- A saved token is filed under the Forge API address it was saved for and is only sent there. A configuration that sets `FORGE_API_URL` to another address does not get it.
- The token is looked up when the first tool is called, and again if Forge rejects it. After `login`, or after replacing the token in your password manager, there is no need to restart your client.
- The keychain keeps the token encrypted on disk and out of configuration files, shell history and the process list. It does not stop a program running as you, including an agent that can run shell commands, from asking the keychain for it. Limit the token's scopes in Forge to limit what a leaked token can do.

## Configuration

Everything else is set through environment variables in your MCP client's configuration.

| Variable | Default | Purpose |
| --- | --- | --- |
| `FORGE_API_TOKEN` | none | Your Forge API token as plain text. Not needed after `login`. |
| `FORGE_API_TOKEN_COMMAND` | none | A command that prints the token, such as a password manager CLI. |
| `FORGE_ORG` | none | Default organization slug. Not needed if the token reaches a single organization. |
| `FORGE_ACCESS_LEVEL` | `read-write` | What the agent may do: `read-only`, `read-write` or `full`. |
| `FORGE_ORG_ACCESS` | none | Per-organization overrides, for example `acme=full,client-x=read-only,old-co=none`. |
| `FORGE_REVEAL_SECRETS` | `false` | Set to `true` to let the agent see credentials Forge returns and to request unmasked `.env` values. |

## Access levels

| Level | The agent can |
| --- | --- |
| `read-only` | View everything. Tools that change anything are not offered at all. |
| `read-write` | Also create and change: deploy, run commands, edit configuration, create servers and sites. It cannot delete servers, sites, databases, database users or backups, restore a backup, archive a server, regenerate a server's key, run recipes, or delete teams, roles and storage providers. It also cannot remove a site's domains or certificates, PHP versions, SSH keys, or logs. Smaller removals, such as a firewall rule, a scheduled job or an environment variable, are allowed. |
| `full` | Everything. Each irreversible action must be called with `confirm: true`, and the agent is told to get your agreement first. |
| `none` | Only in `FORGE_ORG_ACCESS`: hides an organization from the connection. |

Some things to know:

- Access levels are enforced inside this server, on every route to the API including `call_api`. For a hard guarantee, also limit the scopes of the Forge token itself, and your role in the organization still applies on top.
- `read-write` includes running commands on your sites and creating servers, which are billed. Use `read-only` if you only want an agent to look.
- Your MCP client may ask you to approve tool calls. Tools are annotated as read-only or destructive so clients can decide which ones need approval.

## Secrets

- `get_environment` returns the `.env` file with values masked, apart from well-known non-secret settings such as `APP_ENV`, `APP_DEBUG`, `DB_CONNECTION` and `QUEUE_CONNECTION`.
- `set_environment_variables` adds, changes or removes named variables. The server reads the real file, edits those lines and writes it back, so the agent never sees the rest.
- Passwords, tokens, private keys and deploy hook URLs in API responses are masked. When a write returns a credential that was hidden, the result says so.
- The placeholder `[masked]` is refused if anything tries to send it back to Forge.
- Logs and command output are not masked. If your application logs secrets, an agent reading the log will see them.

## Tools

**Start here**: `get_context`, `get_server_overview`, `diagnose_site`

**Servers**: `list_servers`, `get_server`, `create_server`, `delete_server`, `server_action`, `service_action`, `list_server_events`, `get_server_event_output`, `get_server_log`, `list_php_versions`, `list_providers`, `list_provider_regions`, `list_provider_sizes`, `list_server_credentials`

**Sites**: `search_sites`, `get_site`, `create_site`, `update_site`, `delete_site`, `update_site_repository`, `get_site_log`, `get_nginx_config`, `update_nginx_config`

**Domains and certificates**: `list_domains`, `create_domain`, `get_domain_dns_instructions`, `domain_action`, `list_domain_certificates`, `create_certificate`

**Deployments**: `deploy_site`, `list_deployments`, `get_deployment`, `get_deployment_log`, `get_deployment_script`, `update_deployment_script`, `reset_deployment_status`, `set_push_to_deploy`

**Commands**: `run_command`, `get_command_output`, `failed_jobs`

**Environment**: `get_environment`, `set_environment_variables`

**Databases and backups**: `list_databases`, `create_database`, `delete_database`, `list_database_users`, `create_database_user`, `list_backup_configurations`, `list_backups`, `run_backup`, `restore_backup`

**Processes and jobs**: `list_background_processes`, `create_background_process`, `background_process_action`, `get_background_process_log`, `list_scheduled_jobs`, `create_scheduled_job`

**Laravel integrations**: `get_integration`, `enable_integration`, `disable_integration`

**Network**: `list_firewall_rules`, `create_firewall_rule`

**Everything else**: `search_api`, `describe_api_operation`, `call_api`

**Guides**: `get_skill`

`get_site_log` takes `search` and `since` to keep only the log entries that matter; each entry keeps its stack trace. `failed_jobs` lists, retries and deletes failed queue jobs with Artisan.

Site tools take `site_id` and work out the server for you. `organization` is optional whenever a default is known.

`npm run tools` prints the tools offered at each access level.

### The rest of the API

SSH keys, monitors, recipes, PHP versions and configuration, redirect rules, security rules, heartbeats, Nginx templates, webhooks, deploy keys, Composer and npm credentials, load balancing, teams, roles and storage providers have no dedicated tool. The agent finds the operation with `search_api`, reads its parameters with `describe_api_operation` and runs it with `call_api`. Access levels, confirmation and masking apply in the same way.

## Skills

Guides the agent reads with `get_skill` before starting a task. They are also exposed as MCP resources.

| Skill | Covers |
| --- | --- |
| `deploy-site` | Deploying, reading a failed deployment, the deploy script and its zero-downtime macros, push to deploy |
| `debug-site` | A site that is down, erroring or slow, and queues or scheduled tasks that are not running |
| `create-site` | A new site with its repository, database, environment and first deployment |
| `add-domain-and-ssl` | Custom domains, DNS records, Let's Encrypt and other certificates |
| `provision-server` | Choosing a provider, region, size and type, including Laravel VPS |
| `environment-variables` | Reading and changing `.env` without exposing secrets |
| `queues-and-scheduler` | Queue workers, Horizon, background processes and the scheduler |
| `databases-and-backups` | Databases, users, backup schedules, running and restoring backups |
| `use-the-full-api` | Reaching features with no dedicated tool; filtering, sorting and pagination |

The skills are Markdown files in [`skills/`](skills). Edit them or add your own; each needs `name` and `description` in its front matter.

## Good to know

- **Rate limit**: Forge allows 60 API requests a minute per user. The server waits out short limits and tells the agent when a limit will take longer.
- **Background work**: many Forge changes are accepted straight away and applied in the background. `deploy_site` and `run_command` wait for you, for 50 seconds by default; pass `timeout_seconds` to wait longer if your client allows long tool calls.
- **Prompt injection**: logs, command output and deployment output can contain text written by other people. The server tells the agent to treat it as data, but be careful about combining full access with tools that read untrusted content.
- **File uploads**: the redirect-rule CSV import is the one operation the server does not send. Use the Forge dashboard for it.

## Keeping up with the Forge API

Tool parameters come from Forge's OpenAPI spec, compiled into `src/generated/operations.json`. To pick up API changes:

```bash
npm run sync-spec   # downloads the spec and rebuilds the registry
npm test
```

## Development

```bash
npm install
npm run build
npm test        # end-to-end tests against a mock Forge API, plus unit tests
npm run tools   # list tools by access level
```

The tests start the built server over stdio, connect a real MCP client to it and point it at a mock Forge API, so they exercise the same path a client does.

Layout:

- `src/client.ts`: HTTP, rate limiting and error messages
- `src/token.ts`: finding the API token: environment, command, then keychain
- `src/secret-store.ts`: the macOS Keychain and Linux Secret Service
- `src/cli.ts`: the `login`, `logout` and `status` commands
- `src/forge.ts`: organization and server lookup, access checks, running operations
- `src/registry.ts`: the operation registry, search and access classification
- `src/format.ts`: response shaping and secret masking
- `src/tools/curated.ts`: the operations that get their own tool
- `src/tools/workflows.ts`: multi-step tools
- `src/tools/fallback.ts`: `search_api`, `describe_api_operation`, `call_api`
- `skills/`: the agent guides
