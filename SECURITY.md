# Security Policy

## Reporting a Vulnerability

Please **do not** report security vulnerabilities through public GitHub issues or pull requests.

Use [GitHub's private vulnerability reporting](https://github.com/taylormaguire/forge-mcp/security/advisories/new) to report a security issue privately.

Include as much of the following as you can:

- A description of the issue and the security impact
- Steps to reproduce (tool name, configuration such as `FORGE_ACCESS_LEVEL` / `FORGE_ORG_ACCESS`, and redacted input/output)
- Affected version or commit SHA

Remove all real Forge API tokens, passwords, private keys, deploy hook URLs, and `.env` values from any report.

## Scope

### In scope

- Bypassing `FORGE_ACCESS_LEVEL`, `FORGE_ORG_ACCESS`, `FORGE_ALLOW_COMMANDS`, `FORGE_ALLOWED_SERVERS`, `FORGE_ALLOWED_SITES`, `FORGE_TAINT_GUARD`, `FORGE_MAX_WRITES_PER_MINUTE`, or `confirm: true` requirements
- Secret-masking or credential-scrubbing bypasses in `.env` reads/writes, logs, configs, scripts, or structured API responses
- Token leakage through CLI commands, keychain/keyring handling, audit logs, error messages, child process environments, or HTTP requests (e.g., sending tokens to unintended hosts)
- Path traversal, argument injection, HTTP method spoofing, prototype pollution, or command injection in MCP tool handlers or secret-store wrappers
- Supply-chain, OpenAPI spec sanitization, or workflow security issues in this repository

### Out of scope

- Vulnerabilities in **Laravel Forge**, its dashboard, or its API itself — Forge MCP is unofficial and not affiliated with Laravel; report Forge issues directly to Laravel.
- Actions that are explicitly permitted by the configured access level and token scopes (for example, `run_command` executing shell commands on a server when `read-write` or `full` access is granted, or secrets printed directly into application logs). See the [Security section in the README](README.md#security) for the trust model.

## Supported Versions

Security fixes are applied to the latest release on the `main` branch.

| Version | Supported |
| --- | --- |
| Latest release / `main` | Yes |
| Older versions | No |
