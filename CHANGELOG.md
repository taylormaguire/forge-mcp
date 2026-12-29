# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.2.0] - 2026-12-29

### Breaking Changes

- Changed default `FORGE_ACCESS_LEVEL` from `read-write` to `read-only` (least privilege by default). Set `FORGE_ACCESS_LEVEL=read-write` or `FORGE_ORG_ACCESS` to grant write access.
- Separated arbitrary shell/script/repo execution (`run_command`, `update_deployment_script`, `update_site_repository`, `create_background_process`, `create_scheduled_job`, and `create_site` with `frontend_build_command` or `custom` Git) behind `FORGE_ALLOW_COMMANDS=true` at `read-write` (defaults to `false` at `read-write`, `true` at `full`).
- Restricted `FORGE_API_URL` to `https://forge.laravel.com` (default HTTPS port) and loopback addresses unless `FORGE_ALLOW_CUSTOM_API_URL=true` is explicitly set.

### Security

- Closed root-escalation, config-tampering, and `.env`-exfiltration loopholes by promoting raw Supervisor/Nginx/PHP config edits, recipe create/update/delete/share, backup config create/update, security rule edits, DB user updates, server IP updates, network bridging, load-balancer node updates, deploy-hook/key/webhook/package-credential mutations, command-history deletion, and monitor/heartbeat deletion to `full` + `confirm: true`.
- Added conditional `full` + `confirm: true` escalation for `create_server` (`recipe_id` / `provider: "custom"`), world-open / broad-CIDR non-web firewall rules, site root/web-directory changes, external/root redirect rules, external maintenance redirects, disabling domains or TLS certificates, stopping `nginx`/`mysql`/`postgres`, private-key submissions, and enabling `APP_DEBUG`, downgrading `APP_ENV`, or unsetting `APP_KEY` on production sites.
- Added `FORGE_ALLOWED_SERVERS` and `FORGE_ALLOWED_SITES` blast-radius allowlists across paths, resolved site servers, request bodies, listings, `included`, and resource creation.
- Added `FORGE_TAINT_GUARD=true` one-way session isolation locking all writes and secret reveals after reading untrusted server output.
- Added universal secret scrubbing across all string attributes, logs, command output, configs, and scripts (PEM private keys, password/token-only credential URLs, `Authorization`/`Cookie` headers, sensitive query params, JWTs, provider tokens, inline env secrets, and commented-out `.env` secrets) plus stealth Unicode Tag/BiDi/zero-width and ANSI escape stripping.
- Added `FORGE_MAX_WRITES_PER_MINUTE` rolling write velocity circuit breaker (default `30`), 10-call concurrency cap, strict OpenAPI query/body validation, `_method` spoofing & recursive prototype-key checks, 512 KB body cap, `failed_jobs` flag-injection protection, `.env` write locking & reserved-key blocking, `process.env.FORGE_API_TOKEN` cleanup, token redaction in HTTP errors, and `FORGE_AUDIT_LOG` secret-free JSONL audit logging (`0600`, no symlinks).
- Updated MCP `destructiveHint` and `openWorldHint` annotations across high-impact curated and `FORGE_TOOLS=all` tools.

## [0.1.1] - 2026-12-23

### Changed

- Switched release workflow to tokenless npm Trusted Publishing (OIDC) with provenance attestation

## [0.1.0] - 2026-12-23

### Added

- Local stdio MCP server for Laravel Forge (`@taylormaguire/forge-mcp`)
- Curated tools for servers, sites, domains, SSL certificates, deployments, commands, `.env` management, databases, backups, background processes, scheduled jobs, Laravel integrations, monitors, heartbeats, and firewall rules
- Full Forge API fallback (`search_api`, `describe_api_operation`, `call_api_read`, `call_api_write`) plus `FORGE_TOOLS=all` mode generated from Forge's OpenAPI specification
- Multi-step workflow tools (`get_context`, `get_server_overview`, `diagnose_site`, `deploy_site`, `run_command`, `failed_jobs`, `get_site_log`, `set_environment_variables`)
- Nine Forge agent skills exposed via `get_skill` and MCP resources
- Token management via `login`, `logout`, and `status` using macOS Keychain, Linux Secret Service (`secret-tool`), `FORGE_API_TOKEN_COMMAND`, or `FORGE_API_TOKEN`
- Per-connection and per-organization access controls (`read-only`, `read-write`, `full`, `none`), `confirm: true` guards for irreversible actions, and automatic secret masking
- MIT license, CI test matrix (Node 20 & 22 on Ubuntu & macOS), npm provenance publish workflow, Dependabot, and open-source community documentation
