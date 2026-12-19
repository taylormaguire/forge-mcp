---
name: use-the-full-api
description: reaching Forge features that have no dedicated tool, with filtering, sorting, includes and pagination
---
# Use the full Forge API

The dedicated tools cover everyday work. Everything else in the Forge API is reachable in three steps.

## 1. Find the operation
`search_api` with keywords (`"redirect rule"`, `"php opcache"`, `"team invite"`) or an `area`. Each result has an `operation_id`, its method and path, and the access level it needs. If a result names a `dedicated_tool`, use that tool instead.

Areas without dedicated tools include: recipes, PHP configuration (FPM, CLI, pool, OPcache, upload and execution limits) and removing PHP versions, removing SSH keys, monitors and heartbeats, redirect rules, security rules (HTTP basic auth), Nginx templates, deployment webhooks and deploy keys, Composer and npm credentials, load balancing, server networks, teams, roles and permissions, storage providers, and archived servers.

## 2. Read its parameters
`describe_api_operation` returns the path parameters, query parameters and the request body schema with required fields and allowed values. Do not guess field names.

## 3. Call it
`call_api_read` for GET operations, `call_api_write` for anything that creates, changes or deletes. Only `call_api_write` takes a `body`:

```json
{
  "operation_id": "organizations.servers.sites.redirect-rules.store",
  "path_params": { "server": 123, "site": 456 },
  "body": { "from": "/old", "to": "/new", "type": "permanent" }
}
```

`organization` is filled in when a default is known. When a path has both `server` and `site`, `server` can be left out and is looked up.

## Query conventions
List operations share these, passed in `query` by their API names:
- `page[size]`: results per page (default 30). `page[cursor]`: pass the `next_cursor` from the previous result to continue. A `next_cursor` of null means the end.
- `filter[field]`: exact filters, for example `"filter[name]": "example.com"` or `"filter[status]": "failed"`. Only the filters the operation lists are accepted.
- `sort`: a field name, with `-` in front for descending: `"-created_at"`.
- `include`: related resources to return alongside, for example `"include": "server"` on sites.

The dedicated list tools take the same things as `page_size`, `cursor`, `filter_<field>`, `sort` and `include`.

## Things to know
- Rate limit: 60 requests a minute per user. `get_context` shows what is left. Prefer one filtered list call to many single reads.
- Background processing: many writes return straight away and finish in the background. Read the resource again until its `status` settles before building on it.
- Access: the same levels apply here as everywhere. Irreversible operations need `confirm: true` after the user agrees. A refusal for access is final for this connection: tell the user rather than trying another operation that has the same effect.
- Permissions: a 403 means the Forge token or the user's role lacks a permission. `describe_api_operation` lists the `forge_permissions` an operation needs, so you can tell the user which scope to add to the token.
- Secrets in responses are masked. File uploads (the redirect-rule CSV import) are not supported; use the dashboard.
