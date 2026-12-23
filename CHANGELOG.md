# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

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
