# Forge MCP

> Connect Claude Code, Cursor, Codex, Amp and other AI agents to Laravel Forge. Let them deploy, debug and manage your servers and sites, with the access level you choose.

> [!IMPORTANT]
> **Forge MCP is an unofficial, community-built project.** It is not made, endorsed, sponsored or supported by Laravel, and it is not affiliated with Laravel Holdings Inc. in any way. For problems with this server, [open an issue here](https://github.com/taylormaguire/forge-mcp/issues), not with Laravel support.

## Introduction

Forge MCP is a [Model Context Protocol](https://modelcontextprotocol.io) (MCP) server that lets AI agents manage your Laravel Forge servers, sites, deployments, databases and logs.

It runs on your own machine over stdio and talks to the Forge API with your own API token. Nothing is sent anywhere else. Your agent can do what the token can do, limited further by the access level you set for each organization. Changes your agent makes affect real servers, and your server provider bills you for any servers it creates.

Its design follows Laravel's own [Laravel Cloud MCP server](https://laravel.com/cloud/docs/mcp-server), which is official but covers Laravel Cloud, not Forge.

## Connecting your agent

Requires Node.js 20 or newer.

### 1. Save a Forge API token

Create a token at <https://forge.laravel.com/profile/api>, giving it only the scopes you want an agent to have. Then save it in your system keychain:

```bash
npx -y @taylormaguire/forge-mcp login
```

You are asked to paste the token. It is not shown, and it is not written to any file. No token goes in your MCP client's configuration. [Managing your token](#managing-your-token) covers password managers and other options.

### 2. Add the server to your client

> [!NOTE]
> Claude.ai and Claude's custom connectors need a remote server. Forge MCP runs locally, so use Claude Code or the Claude desktop app's local configuration instead.

**Claude Code**

```bash
claude mcp add forge -- npx -y @taylormaguire/forge-mcp
```

**Claude desktop app**

Add the following to `claude_desktop_config.json` (on macOS, in `~/Library/Application Support/Claude/`), then restart the app:

```json
{
  "mcpServers": {
    "forge": {
      "command": "npx",
      "args": ["-y", "@taylormaguire/forge-mcp"]
    }
  }
}
```

**Codex CLI**

```bash
codex mcp add forge -- npx -y @taylormaguire/forge-mcp
```

**Cursor**

Add the following to `~/.cursor/mcp.json`:

```json
{
  "mcpServers": {
    "forge": {
      "command": "npx",
      "args": ["-y", "@taylormaguire/forge-mcp"]
    }
  }
}
```

**Amp CLI**

```bash
amp mcp add forge -- npx -y @taylormaguire/forge-mcp
```

**Antigravity**

Add the following to `~/.gemini/config/mcp_config.json`, then refresh the list of MCP servers in Antigravity's customization settings:

```json
{
  "mcpServers": {
    "forge": {
      "command": "npx",
      "args": ["-y", "@taylormaguire/forge-mcp"]
    }
  }
}
```

**Other clients**

Any MCP client that can start a local server over stdio can use Forge MCP. Give it the command `npx` with the arguments `-y @taylormaguire/forge-mcp`.

Settings such as the access level are environment variables in the same configuration. By default the server starts in `read-only` mode; add an `env` block next to `command` and `args` to grant write access, for example `"env": { "FORGE_ACCESS_LEVEL": "read-write" }`. In Claude Code and Codex, pass `-e FORGE_ACCESS_LEVEL=read-write` or `--env FORGE_ACCESS_LEVEL=read-write` before the `--`.

Then ask your agent something like "what's on my Forge account?" or "why did the last deploy of example.com fail?".

### Run from source

```bash
git clone https://github.com/taylormaguire/forge-mcp.git
cd forge-mcp
npm install
```

`npm install` builds the server. Save your token with `node /path/to/forge-mcp/dist/index.js login`, then point your client at the server with the command `node` and the argument `/path/to/forge-mcp/dist/index.js`.

## Authorizing access

You choose an access level for the connection with `FORGE_ACCESS_LEVEL`, and can set a different one for each organization with `FORGE_ORG_ACCESS`, for example `acme=full,client-x=read-only,old-co=none`.

| Access level | What your agent can do |
| --- | --- |
| `read-only` (default) | View everything, without making changes. Tools that change anything are not offered at all. |
| `read-write` | Create and change everyday resources (deploy sites, manage safe `.env` changes, add domains/certificates, create databases, restart services, retry/forget failed jobs, create servers — which are billed). Arbitrary shell commands, deploy-script edits, Git repository switches, daemons and cron jobs stay off unless `FORGE_ALLOW_COMMANDS=true` is also set. |
| `full` | Everything the token allows, including deleting servers, sites and databases, running/editing recipes, editing raw Nginx/Supervisor/PHP configs, and other high-impact actions. Every irreversible or high-impact action requires `confirm: true`, and the agent is told to get your agreement first. |
| `none` | Only in `FORGE_ORG_ACCESS`: hide this organization and its data from the connection. |

The Forge token's scopes and your role in each organization still apply on top of the access level. For example, if the token has no scope for deleting servers, your agent can't delete one, even with `full` access.

Access levels, command gating, server/site allowlists and taint guards are enforced inside this server on every route to the API, including `call_api_read`, `call_api_write` and `FORGE_TOOLS=all`. `get_context` shows the agent the active access levels, command policy, allowlists and taint state for the connection.

### Enforcing read-only connections

Connections default to `FORGE_ACCESS_LEVEL=read-only`. To guarantee an agent can only read even if the server's configuration changes, also give the token read-only scopes in Forge.

### Scoping to specific servers or sites

Within an organization, set `FORGE_ALLOWED_SERVERS` and/or `FORGE_ALLOWED_SITES` to comma-separated IDs to pin an agent to specific infrastructure (for example, staging only). Requests targeting other servers or sites — including site-only lookups whose resolved server is outside the allowlist, org-wide event/deployment/recipe-run listings, and creating new servers or sites — are refused before acting, and list/include responses are filtered to allowed IDs only.

## Managing your token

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

**Environment variable.** `FORGE_API_TOKEN` still works, and wins when it is set. It leaves the token as plain text in your client's configuration file, where anything that reads that file can see it: backups, a dotfiles repository, or the agent itself.

### Revoking access

To disconnect an agent, delete its token on your [Forge API tokens page](https://forge.laravel.com/profile/api). Forge stops accepting it straight away, wherever it is stored. Then run `logout` to remove it from the keychain, or remove the server from your client. Using one token per agent or machine lets you revoke one without affecting the others.

Things to know:

- A saved token is filed under the Forge API address it was saved for and is only sent there. By default `FORGE_API_URL` is restricted to `https://forge.laravel.com` (default HTTPS port) and loopback addresses for testing; custom hosts are rejected unless `FORGE_ALLOW_CUSTOM_API_URL=true` is explicitly set.
- If `FORGE_API_TOKEN` is used, the server removes it from `process.env` immediately after startup and strips it from child-process environments.
- The token is looked up when the first tool is called, and again if Forge rejects it. After `login`, or after replacing the token in your password manager, there is no need to restart your client.
- The keychain keeps the token encrypted on disk and out of configuration files, shell history and the process list. It does not stop a program running as you, including an agent that can run shell commands, from asking the keychain for it. Limit the token's scopes in Forge to limit what a leaked token can do.

## What your agent can do

The server has tools for the everyday work in the Forge dashboard, and reaches the rest of the Forge API through three general tools. Each tool is marked as read-only or able to make changes, and as destructive where it deletes or overwrites something, so your MCP client can decide which calls need your approval.

| Area | Capabilities |
| --- | --- |
| **Servers** | Create, reboot and delete servers, install PHP versions, add SSH keys, restart services such as Nginx and PHP-FPM, and read server events and logs |
| **Sites** | Create, update and delete sites, connect repositories, and edit Nginx configuration |
| **Deployments** | Deploy and wait for the result, read deployment logs, edit the deploy script, and turn push to deploy on or off |
| **Environment variables** | Read `.env` with values masked, and set or remove variables without exposing the rest of the file |
| **Databases and backups** | Create databases and users, run backups, and restore a backup |
| **Domains and certificates** | Add domains, get the DNS records to create, and add Let's Encrypt or other certificates |
| **Queues and processes** | Manage queue workers and other background processes, list, retry or delete failed jobs, and manage scheduled jobs |
| **Commands** | Run commands, such as database migrations, in a site's directory and read their output |
| **Laravel integrations** | Set up Horizon, Octane, Reverb, Pulse, Inertia SSR, the scheduler and maintenance mode |
| **Observability** | Diagnose a broken site in one call, search application and Nginx logs by text and time, set disk, CPU and memory alerts, and create heartbeats that catch missed scheduled tasks |
| **Everything else** | PHP configuration, recipes, redirect and security rules, teams, roles and every other Forge API operation, through `search_api`, `describe_api_operation`, `call_api_read` and `call_api_write` |

Forge has no API for metrics, exceptions or usage, so the agent can't read them. Laravel Nightwatch has its own MCP server for exceptions and performance.

### High-impact and irreversible actions

Actions that can cause data loss, downtime, privilege escalation or traffic hijacking require `full` access **and** `confirm: true`, and the server instructs your agent to confirm with you first. This includes:

- **Destructive deletions & restores:** deleting servers, sites, databases, database users, backups, backup configs, domains, certificates, PHP versions, SSH keys, security rules, logs, command history, webhooks, deploy keys, package credentials, monitors or heartbeats; restoring a backup; emptying a background process log; flushing all failed jobs.
- **Root, raw configs & recipes:** creating, editing, deleting, sharing or running recipes (or provisioning a server with `recipe_id` / `provider: "custom"`); adding SSH keys or rotating the server key; editing raw Supervisor, Nginx or PHP FPM/CLI/pool configs; running background processes or cron jobs as `root` / UID `0`.
- **Network, routing & security posture:** updating server IP addresses, server networks or load balancer nodes; opening non-HTTP(S) firewall ports to all IPs or broad CIDR ranges; disabling a domain or SSL certificate; stopping `nginx`, `mysql` or `postgres`; creating external or root-path redirects; editing security rules; rotating database passwords or updating DB user grants; creating or editing backup configurations; changing a site's root/web directory to `/` or `..`; replacing `.env` raw; enabling `APP_DEBUG` or downgrading `APP_ENV` on a production site, or unsetting `APP_KEY`; changing organization roles, teams, credential shares or storage providers.

With `read-write` access, your agent can still make everyday changes (such as deploying, updating safe `.env` keys, restarting services, removing a firewall rule, or retrying/forgetting individual failed jobs) without risking the actions above.

> [!WARNING]
> `delete_server` with `preserve_at_provider: true` removes a server from Forge but leaves it running at your provider, which keeps billing for it.

### Agent skills

The server also provides Forge-specific guides for common tasks. Your agent reads them with the `get_skill` tool, and the server's instructions tell it to read the relevant one before starting a task. They are also exposed as MCP resources.

| Skill | Covers |
| --- | --- |
| `deploy-site` | Deploying, reading a failed deployment, the deploy script and its zero-downtime macros, push to deploy, and rolling back a release |
| `debug-site` | A site that is down, erroring or slow, and queues or scheduled tasks that are not running |
| `create-site` | A new site with its repository, database, environment and first deployment |
| `add-domain-and-ssl` | Custom domains, DNS records, Let's Encrypt and other certificates |
| `provision-server` | Choosing a provider, region, size and type, including Laravel VPS |
| `environment-variables` | Reading and changing `.env` without exposing secrets |
| `queues-and-scheduler` | Queue workers, Horizon, failed jobs, background processes and the scheduler |
| `databases-and-backups` | Databases, users, backup schedules, running and restoring backups |
| `use-the-full-api` | Reaching features with no dedicated tool; filtering, sorting and pagination |

The skills are Markdown files in [`skills/`](skills). Edit them or add your own; each needs `name` and `description` in its front matter.

## Security

Connecting an agent to Forge gives it access to real infrastructure. Forge MCP is built with defense-in-depth against both accidental mistakes and agentic / indirect prompt-injection attacks:

- **Read-only by default.** New connections start at `FORGE_ACCESS_LEVEL=read-only` with zero write tools offered. Grant `read-write` or `full` only where needed, per organization via `FORGE_ORG_ACCESS`, and scope your Forge API token to match.
- **Arbitrary command execution is separate from `read-write`.** `run_command`, `update_deployment_script`, `update_site_repository`, `create_background_process`, `create_scheduled_job` (and `create_site` with `frontend_build_command` or `custom` Git) are hidden and blocked at `read-write` unless `FORGE_ALLOW_COMMANDS=true` is explicitly set (or can be forced off even at `full` with `FORGE_ALLOW_COMMANDS=false`).
- **Prompt-injection isolation (`FORGE_TAINT_GUARD`).** Untrusted server outputs (logs, command output, deployment output, commit messages, scripts, configs, recipes) are tagged as untrusted data and stripped of ANSI escapes and hidden Unicode Tag (`U+E0000`–`U+E007F`), BiDi override, and zero-width characters. Setting `FORGE_TAINT_GUARD=true` enforces a one-way session lock: as soon as any untrusted server output is read, **all subsequent writes and secret reveals are blocked** for the rest of that session.
- **Universal secret masking.** Forge MCP masks `.env` values (including commented-out secrets) other than well-known non-secret keys (`APP_ENV`, `DB_CONNECTION`, etc.), sensitive structured fields, deploy hook and webhook URLs, and high-confidence leaked secrets (PEM private keys, credential URLs, `Authorization`/`Cookie` headers, sensitive query params, JWTs, provider tokens, and inline env secrets) across **all** string attributes, logs, command outputs, scripts, and configs. `set_environment_variables` edits named keys without exposing the rest of `.env`, blocks `FORGE_*` and runtime-hijack variables (`LD_PRELOAD`, `BASH_ENV`, `GIT_SSH_COMMAND`, `PATH`, etc.), serializes concurrent writes per site, and refuses `[masked]` placeholders.
- **Blast-radius, velocity & concurrency limits.** Pin agents to specific servers/sites with `FORGE_ALLOWED_SERVERS` and `FORGE_ALLOWED_SITES`. Mutating API calls are capped by a rolling per-minute circuit breaker (`FORGE_MAX_WRITES_PER_MINUTE`, default `30`), and concurrent in-flight tool calls are capped at `10`.
- **Secret-free local audit log.** Set `FORGE_AUDIT_LOG` to `stderr` or a file path to log every tool call as JSONL (`ts`, `tool`, `outcome`, `duration_ms`, `access`, `tainted`, `reveal`, target IDs) with `0600` permissions and symlink protection — never recording tokens, passwords, `.env` values, commands, or request bodies.
- **Transport & client hygiene.** Verify you install `@taylormaguire/forge-mcp` (and pin `@<version>` when using `npx`), use `login` or a password manager instead of `FORGE_API_TOKEN`, keep MCP client approval prompts enabled for `destructiveHint: true` tools, and never blindly accept workspace `.mcp.json` configs from untrusted repositories (`FORGE_API_TOKEN_COMMAND` runs a local command).

### Recommended hardened setup

For agents debugging or deploying a specific staging server while keeping production read-only and blocking prompt-injection write chains:

```json
{
  "mcpServers": {
    "forge": {
      "command": "npx",
      "args": ["-y", "@taylormaguire/forge-mcp@0.2.0"],
      "env": {
        "FORGE_ACCESS_LEVEL": "read-only",
        "FORGE_ORG_ACCESS": "staging=read-write,prod=read-only,old-co=none",
        "FORGE_ALLOWED_SERVERS": "123",
        "FORGE_TAINT_GUARD": "true",
        "FORGE_MAX_WRITES_PER_MINUTE": "15",
        "FORGE_AUDIT_LOG": "/path/to/forge-mcp-audit.jsonl"
      }
    }
  }
}
```

To report a security problem in Forge MCP, see [SECURITY.md](SECURITY.md) and use [GitHub's private vulnerability reporting](https://github.com/taylormaguire/forge-mcp/security/advisories/new) rather than a public issue. Problems in Forge itself go to Laravel.

## Configuration

Everything is set through environment variables in your MCP client's configuration.

| Variable | Default | Purpose |
| --- | --- | --- |
| `FORGE_API_TOKEN` | none | Your Forge API token as plain text. Not needed after `login`. |
| `FORGE_API_TOKEN_COMMAND` | none | A command that prints the token, such as a password manager CLI. |
| `FORGE_ORG` | none | Default organization slug. Not needed if the token reaches a single organization. |
| `FORGE_ACCESS_LEVEL` | `read-only` | What the agent may do: `read-only`, `read-write` or `full`. |
| `FORGE_ORG_ACCESS` | none | Per-organization overrides, for example `acme=full,client-x=read-only,old-co=none`. |
| `FORGE_ALLOW_COMMANDS` | `false` (`true` at `full`) | Set to `true` to allow arbitrary server commands, deploy script edits, Git repo switches, cron jobs and daemons at `read-write`, or `false` to disable them even at `full`. |
| `FORGE_ALLOWED_SERVERS` | none | Comma-separated server ID allowlist to restrict blast radius within an organization. |
| `FORGE_ALLOWED_SITES` | none | Comma-separated site ID allowlist to restrict blast radius within an organization. |
| `FORGE_REVEAL_SECRETS` | `false` | Set to `true` to let the agent see credentials Forge returns and to request unmasked `.env` values (still locked when `FORGE_TAINT_GUARD=true` and untrusted output has been read). |
| `FORGE_TOOLS` | `curated` | Set to `all` to add one tool for every Forge API operation without a dedicated tool: about 297 tools (~64,000 tokens) at `full` access, against 42 tools (~9,500 tokens) at default `read-only` or 77 tools (~21,000 tokens) at `full`. Useful when your client loads tools on demand or enforces per-tool approvals. |
| `FORGE_MAX_WRITES_PER_MINUTE` | `30` | Maximum write operations allowed per rolling 60-second window before pausing (`0` disables). |
| `FORGE_TAINT_GUARD` | `false` | Set to `true` to lock all writes and secret reveals for the rest of a session once untrusted server output (logs, command output, commit messages, scripts, configs) is read. |
| `FORGE_AUDIT_LOG` | none | Set to `stderr` or a file path to record secret-free JSONL audit logs (`0600`, no symlinks). |
| `FORGE_API_URL` | `https://forge.laravel.com/api` | Override the Forge API base URL (loopback allowed for tests; non-Forge hosts require `FORGE_ALLOW_CUSTOM_API_URL=true`). |

## Tools

Site tools take `site_id` and work out the server for you. `organization` is optional whenever a default is known. `npm run tools` prints the tools offered at each access level.

Access is the lowest access level at which a tool is offered. Your client sees only the tools your access level and `FORGE_ALLOW_COMMANDS` setting allow. Tools marked `destructive` advertise `destructiveHint: true` so MCP clients can prompt for approval; `full` tools (and high-impact variants of conditional tools) also require `confirm: true`. Set `FORGE_TOOLS=all` to add one tool for each remaining Forge API operation as well.

<!-- tools:start -->
<!-- Generated by `npm run readme` from the tool definitions. Edit scripts/build-readme.mjs, not this section. -->

### Start here

| Tool | Access | What it does |
| --- | --- | --- |
| `get_context` | read-only | Start here. Shows who the Forge token belongs to, the organizations it can reach, the access level this connection has for each, and the remaining API rate limit. |
| `get_server_overview` | read-only | One-call picture of a server: its details, the sites on it, installed PHP versions, background processes, monitors and the most recent Forge events. |
| `diagnose_site` | read-only | One-call troubleshooting snapshot of a site: its status, recent deployments, the log of the latest deployment if it failed, the end of the application log and the Nginx error log, and domain status. |

### Servers

| Tool | Access | What it does |
| --- | --- | --- |
| `list_servers` | read-only | List the servers in an organization, with provider, region, size, IP address, PHP and database versions, and whether each is ready. |
| `get_server` | read-only | Get one server. For a fuller picture in one call, use get_server_overview. |
| `create_server` | read-write, destructive | Provision a new server. This starts billing with the provider. |
| `delete_server` | full, destructive | Delete a server from Forge and destroy it at the provider, with every site and database on it. |
| `server_action` | read-write, destructive | Reboot or power-cycle a whole server. Every site on it goes down until it is back. |
| `service_action` | read-write, destructive | Restart, reload or stop one service on a server: nginx, php, mysql, postgres, redis or supervisor. |
| `list_server_events` | read-only | List what Forge has run on a server (installs, restarts, config changes), newest first. |
| `get_server_event_output` | read-only | Get the output of one server event, for example to see why an install or restart failed. |
| `get_server_log` | read-only | Read a server-level log. "key" is one of: nginx-access, nginx-error, database-mysql, database-mariadb, database-postgresql, redis-server, meilisearch, ssh, unattended-upgrades, or php-<version> such as php-8.4. |
| `list_php_versions` | read-only | List the PHP versions installed on a server and which are the CLI and site defaults. |
| `install_php_version` | read-write | Install another PHP version on a server, such as php84, so its sites can move to it with update_site. |
| `list_ssh_keys` | read-only | List the SSH keys Forge has added to a server, with the name and server user of each. |
| `add_ssh_key` | full, destructive | Add a public SSH key to a server so its owner can log in, as the forge user unless "user" names another. |
| `list_providers` | read-only | List the server providers Forge supports, with the IDs that list_provider_regions needs. |
| `list_provider_regions` | read-only | List the regions a provider offers. Use the region with list_provider_sizes and create_server. |
| `list_provider_sizes` | read-only | List the server sizes a provider offers in one region. |
| `list_server_credentials` | read-only | List the provider accounts connected to an organization. create_server needs one of these IDs for every provider except Laravel VPS. |

### Sites

| Tool | Access | What it does |
| --- | --- | --- |
| `search_sites` | read-only | Find sites across every server in an organization, optionally by name. |
| `get_site` | read-only | Get one site: status, repository and branch, PHP version, deployment settings and maintenance mode. |
| `create_site` | read-write, destructive | Create a site on a server. "name" is the domain, or the subdomain when domain_mode is "on-forge". |
| `update_site` | read-write, destructive | Change a site's type, PHP version, directories, deploy branch, push-to-deploy setting or release retention. |
| `delete_site` | full, destructive | Delete a site and remove it from its server. Forge applies this in the background. |
| `update_site_repository` | read-write, destructive, requires `FORGE_ALLOW_COMMANDS` | Connect a site to a Git repository and branch, or switch it to a different one. |
| `get_site_log` | read-only | Read the end of one of a site's logs: "application" (the app's own log, such as storage/logs/laravel.log), "nginx-error" or "nginx-access". |
| `get_nginx_config` | read-only | Read a site's Nginx configuration. Sites created since October 2025 keep one config per domain; read those through call_api_read. |
| `update_nginx_config` | full, destructive | Replace a site's Nginx configuration. Read the current config first and change only what is needed; a broken config takes the site down. |

### Domains and certificates

| Tool | Access | What it does |
| --- | --- | --- |
| `list_domains` | read-only | List a site's domains with their status, www redirect and wildcard settings. |
| `create_domain` | read-write | Add a custom domain to a site. Point DNS at the server and add a certificate afterwards; the add-domain-and-ssl skill has the order. |
| `get_domain_dns_instructions` | read-only | Get the DNS records the user must create for a domain, including the CNAME that Let's Encrypt DNS-01 verification needs. |
| `domain_action` | read-write, destructive | Enable or disable a domain, or mark it as the site's primary domain. |
| `list_domain_certificates` | read-only | List the certificates on a domain with their type, status and which one is active. |
| `create_certificate` | read-write, destructive | Add a certificate to a domain. For a free certificate use type "letsencrypt" and set letsencrypt.verification_method: "dns-01" works for wildcards and proxied domains but needs a CNAME first; "http-01" needs the domain already resolving to the server on port 80. |

### Deployments

| Tool | Access | What it does |
| --- | --- | --- |
| `deploy_site` | read-write | Deploy a site now by running its deployment script, then wait for the result. |
| `list_deployments` | read-only | List a site's deployments, newest first, with status, commit and timing. |
| `get_deployment` | read-only | Get one deployment's status, commit and timing. Read its output with get_deployment_log. |
| `get_deployment_log` | read-only | Read the output of a deployment. The cause of a failure is usually near the end. |
| `get_deployment_script` | read-only | Read the script Forge runs on each deployment. |
| `update_deployment_script` | read-write, destructive, requires `FORGE_ALLOW_COMMANDS` | Replace a site's deployment script. Read it first. On zero-downtime sites keep the $CREATE_RELEASE(), $ACTIVATE_RELEASE() and $RESTART_QUEUES() macros, or deployments stop working. |
| `reset_deployment_status` | read-write, destructive | Reset a site's deployment state when it is stuck on "deploying" and no deployment is running. |
| `set_push_to_deploy` | read-write | Turn push to deploy on or off for a site. When on, Forge deploys automatically whenever the site's branch receives a push. |

### Commands

| Tool | Access | What it does |
| --- | --- | --- |
| `run_command` | read-write, destructive, requires `FORGE_ALLOW_COMMANDS` | Run a shell command in a site's directory as the site's user, for example "php artisan migrate --force" or "php artisan queue:restart", then return its exit code and output. |
| `get_command_output` | read-only | Read the output of a command that was run on a site. run_command returns the command ID. |

### Environment

| Tool | Access | What it does |
| --- | --- | --- |
| `get_environment` | read-only | Read a site's .env file. Values are masked except well-known non-secret settings such as APP_ENV, APP_DEBUG and the driver choices, so it shows which keys exist and how the app is configured without exposing credentials. |
| `set_environment_variables` | read-write, destructive | Add, change or remove individual variables in a site's .env file. |

### Databases and backups

| Tool | Access | What it does |
| --- | --- | --- |
| `list_databases` | read-only | List the databases on a server. |
| `create_database` | read-write | Create a database on a server, optionally with a new user. Have the user choose the password; never invent one silently. |
| `delete_database` | full, destructive | Drop a database and all of its data from a server. Forge applies this in the background. |
| `list_database_users` | read-only | List the database users on a server and the databases each can access. |
| `create_database_user` | read-write | Create a database user and grant it access to databases on the server. |
| `list_backup_configurations` | read-only | List a server's database backup configurations: schedule, storage, retention and which databases each covers. |
| `list_backups` | read-only | List the backups taken under one backup configuration, with status and size. |
| `run_backup` | read-write | Take a backup now under an existing backup configuration. Worth doing before a risky migration. |
| `restore_backup` | full, destructive | Restore a backup into a database, overwriting what the database holds now. |

### Queues and processes

| Tool | Access | What it does |
| --- | --- | --- |
| `list_background_processes` | read-only | List the Supervisor-managed background processes on a server, such as queue workers, with their status. |
| `create_background_process` | read-write, destructive, requires `FORGE_ALLOW_COMMANDS` | Create a Supervisor-managed background process, for example a queue worker. |
| `background_process_action` | read-write, destructive | Restart, stop or start a background process, or empty its log. |
| `get_background_process_log` | read-only | Read a background process's log, for example to see why a queue worker keeps exiting. |
| `failed_jobs` | read-write, destructive | Work with a Laravel site's failed queue jobs by running Artisan in the site's directory. |
| `list_scheduled_jobs` | read-only | List the cron jobs Forge manages on a server. |
| `create_scheduled_job` | read-write, destructive, requires `FORGE_ALLOW_COMMANDS` | Create a cron job on a server. For a Laravel site's scheduler, enable_integration with "laravel-scheduler" is simpler. |

### Laravel integrations

| Tool | Access | What it does |
| --- | --- | --- |
| `get_integration` | read-only | Check whether a Laravel integration is set up on a site and how: horizon, octane, reverb, pulse, inertia (SSR), laravel-maintenance (maintenance mode) or laravel-scheduler. |
| `enable_integration` | read-write | Set up a Laravel integration on a site. horizon, pulse, inertia and laravel-scheduler take no options. |
| `disable_integration` | read-write, destructive | Remove a Laravel integration from a site. For laravel-maintenance this brings the site out of maintenance mode. |

### Monitoring

| Tool | Access | What it does |
| --- | --- | --- |
| `list_monitors` | read-only | List a server's monitors: the CPU load, disk and memory thresholds that email someone when crossed, and whether each is alerting now. |
| `create_monitor` | read-write | Add a monitor that emails "notify" when a server crosses a threshold, for example type "disk", operator "gte" and threshold 80 to alert when the disk is 80% full. |
| `list_heartbeats` | read-only | List a site's heartbeats, the URLs scheduled tasks ping on each run so Forge notices a missed run, with their ping URLs. |
| `create_heartbeat` | read-write | Create a heartbeat: a URL a scheduled task pings on each run, so Forge notices when a run is missed. |

### Network

| Tool | Access | What it does |
| --- | --- | --- |
| `list_firewall_rules` | read-only | List a server's firewall rules. |
| `create_firewall_rule` | read-write, destructive | Add a firewall rule to a server. Opening a port to every address exposes that service to the internet, so check the scope with the user. |

### Everything else

| Tool | Access | What it does |
| --- | --- | --- |
| `search_api` | read-only | Find Forge API operations that have no dedicated tool, such as recipes, PHP configuration, redirect rules, security rules, Nginx templates, webhooks, teams, roles, storage providers, Composer and npm credentials and load balancing. |
| `describe_api_operation` | read-only | Get the full details of one Forge API operation before calling it: path parameters, query parameters, request body schema, required permission and access level. |
| `call_api_read` | read-only | Run any GET operation of the Forge API by ID, for operations with no dedicated tool. |
| `call_api_write` | read-write, destructive | Run any Forge API operation that creates, changes or deletes something (POST, PUT, PATCH or DELETE), for operations with no dedicated tool. |

### Guides

| Tool | Access | What it does |
| --- | --- | --- |
| `get_skill` | read-only | Read a step-by-step Forge guide before starting a task it covers. |

<!-- tools:end -->

## How it differs from Laravel Cloud MCP

- **It runs locally.** Cloud MCP is a remote server you sign in to with OAuth. Forge only offers personal API tokens, so Forge MCP runs on your machine with a token you save once.
- **Access levels live in configuration.** Cloud asks for them on its sign-in screen; here they are environment variables.
- **Tools wait for results.** `deploy_site` and `run_command` wait for the deployment or command to finish and return its output, where Cloud's tools return straight away.
- **The whole API is reachable.** Cloud has a tool for each action. Forge MCP has dedicated tools for everyday work and reaches the other operations through `call_api_read` and `call_api_write`, which keeps the tool list short.

## Good to know

- **Start with `get_context`**: Agents should call `get_context` first — it returns visible organizations, per-org access levels, `commands_allowed`, `taint_guard`, `session_tainted`, `allowed_servers`/`allowed_sites`, secret visibility, and remaining API rate limit.
- **Rate limits & caps**: Forge allows 60 API requests a minute per user (the server waits out short limits and reports longer ones). In addition, Forge MCP caps write velocity (`FORGE_MAX_WRITES_PER_MINUTE`, default `30`), concurrent in-flight tool calls (`10`), request bodies (`512 KB`), and response bodies (`10 MB`).
- **Strict API validation**: `call_api_read` and `call_api_write` validate `path_params`, `query`, and `body` fields against the Forge OpenAPI schema and reject unknown keys, `_method` overrides, and prototype keys. Call `describe_api_operation` before `call_api_write` so field names are exact.
- **Untrusted output warnings**: Responses from logs, commands, deployments, scripts, and configs include a `note` reminding the agent to treat them as untrusted data (and flag when hidden Unicode control characters were stripped). If `FORGE_TAINT_GUARD=true` is set, start a fresh session after reading untrusted output before attempting any writes or secret reveals.
- **Background work**: Many Forge changes are accepted straight away and applied in the background. `deploy_site` and `run_command` wait for you, for 50 seconds by default; pass `timeout_seconds` to wait longer if your client allows long tool calls.
- **File uploads**: The redirect-rule CSV import is the one operation the server does not send. Use the Forge dashboard for it.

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
npm test        # end-to-end tests against a mock Forge API, plus unit tests and a README check
npm run tools   # list tools by access level
npm run readme  # regenerate the tool reference in this README
```

The tests start the built server over stdio, connect a real MCP client to it and point it at a mock Forge API, so they exercise the same path a client does.

Layout:

- `src/client.ts`: HTTP, rate limiting and error messages
- `src/token.ts`: finding the API token: environment, command, then keychain
- `src/secret-store.ts`: the macOS Keychain and Linux Secret Service
- `src/cli.ts`: the `login`, `logout` and `status` commands
- `src/forge.ts`: organization and server lookup, access/scope/taint/velocity checks, running operations
- `src/registry.ts`: the operation registry, search and access classification
- `src/format.ts`: response shaping, stealth-Unicode stripping and secret masking
- `src/audit.ts`: secret-free JSONL audit logging
- `src/tools/curated.ts`: the operations that get their own tool
- `src/tools/workflows.ts`: multi-step tools
- `src/tools/fallback.ts`: `search_api`, `describe_api_operation`, `call_api_read`, `call_api_write`
- `skills/`: the agent guides

### Releasing

Set `version` in `package.json`, commit it, and publish a GitHub release tagged `v` plus that version, such as `v0.2.0`. The [Publish workflow](.github/workflows/publish.yml) checks that the tag matches, runs the tests and publishes to npm with a [provenance attestation](https://docs.npmjs.com/generating-provenance-statements) that links the package to the commit it was built from.

## Contributing

Issues and pull requests are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md) and the [Code of Conduct](CODE_OF_CONDUCT.md) before getting started, and run `npm test` before opening a pull request; it also fails if the tool reference above needs regenerating with `npm run readme`.

## Credits and trademarks

Forge MCP depends entirely on work by Laravel:

- [Laravel Forge](https://forge.laravel.com) and its API are built and run by Laravel. This server only calls that API on your behalf.
- Tool parameters are generated from Forge's published [OpenAPI specification](https://forge.laravel.com/api/docs.openapi), which belongs to Laravel.
- The access levels, tool design and agent skills follow Laravel's [Laravel Cloud MCP server](https://laravel.com/cloud/docs/mcp-server).
- Horizon, Octane, Reverb, Pulse, Nightwatch and the Laravel framework that these tools manage are Laravel projects.

Laravel, Laravel Forge, Laravel Cloud, Laravel VPS, Laravel Nightwatch and the Laravel logo are trademarks of Laravel Holdings Inc. They are used here only to describe what this software works with, in line with [Laravel's trademark policy](https://laravel.com/legal/trademark), and their use does not imply any endorsement.

## License

Forge MCP is open-source software licensed under the [MIT license](LICENSE). The license covers this project's code only, not Forge, its API or Laravel's trademarks.
