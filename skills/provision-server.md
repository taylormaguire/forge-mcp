---
name: provision-server
description: creating a new server, including Laravel VPS, and choosing provider, region, size and type
---
# Provision a server

Creating a server starts billing. Before calling `create_server`, state the provider, region, size and server type and get the user's agreement.

## Choose
- Provider. `list_providers` shows what Forge supports.
  - Laravel VPS (provider `laravel`) provisions in seconds, needs no provider account, and is billed through Forge by the hour. It is the simplest choice.
  - DigitalOcean (`ocean2`), AWS (`aws`), Hetzner (`hetzner`), Vultr (`vultr`) and Akamai (`akamai`) need a connected provider account: get its ID from `list_server_credentials`. These can take over 10 minutes to provision.
  - `custom` attaches a server the user already has, by IP address.
- Region and size. `list_provider_regions` for the provider, then `list_provider_sizes` for the region. Offer the user two or three sizes with CPU, memory and disk rather than picking silently.
- Type. `app` is a full application server with Nginx, PHP, a database and a cache. `web` has Nginx and PHP only. `database`, `cache`, `worker`, `loadbalancer` and `meilisearch` are single-purpose.
- PHP version, database type and Ubuntu version (`ubuntu_version` is required).

## Create
Call `create_server` with `name`, `provider`, `type`, `ubuntu_version`, the options above, and the provider's own block:

```json
{
  "name": "prod-app-1",
  "provider": "laravel",
  "type": "app",
  "ubuntu_version": "24.04",
  "php_version": "php84",
  "database_type": "postgres17",
  "laravel": { "region_id": "<from list_provider_regions>", "size_id": "<from list_provider_sizes>" }
}
```

Use the region and size values exactly as the list tools return them. If Forge rejects a value, its validation message names the field: correct it and try again rather than guessing.

Provisioning runs in the background. Check `get_server` until `is_ready` is true, and `list_server_events` if it seems stuck.

## After it is ready
- If Forge returns credentials for the new server, this connection hides them unless the user has set `FORGE_REVEAL_SECRETS=true`, and the tool result says so. Tell the user; they can reset the sudo and database passwords in the Forge dashboard.
- Add sites with the create-site skill.
- Set up `create_firewall_rule` only for ports the user asks for. Opening a port to all addresses exposes that service to the internet.
- Add SSH keys with `add_ssh_key`, other PHP versions with `install_php_version`, and disk, CPU and memory alerts with `create_monitor`. PHP settings such as OPcache and upload limits are available through `search_api`.

## Laravel VPS specifics
- Outbound mail ports 25, 465 and 587 are blocked. Send mail through an HTTP API service, or the user can ask Forge support to unblock them.
- When connecting Laravel VPS servers to each other, such as an app server to a separate database server, use the public IP address.
- Usage is billed in whole hours, so a server that exists for five minutes costs one hour.

## Removing a server
`delete_server` destroys the server at the provider along with everything on it, unless `preserve_at_provider` is true. It needs full access and the user's explicit agreement. Take backups first (databases-and-backups skill).
