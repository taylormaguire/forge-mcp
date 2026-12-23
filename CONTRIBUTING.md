# Contributing to Forge MCP

Issues and pull requests are welcome. Forge MCP is an unofficial, community-built project and is not affiliated with Laravel.

## Getting Started

Requires Node.js 20 or newer.

```bash
git clone https://github.com/taylormaguire/forge-mcp.git
cd forge-mcp
npm install
npm test
```

`npm test` builds the TypeScript sources, runs the unit and end-to-end tests against a local mock Forge API (`test/mock-forge.mjs`), and verifies that the tool reference in `README.md` is up to date.

## Common Tasks

- **Build:** `npm run build`
- **Run tests & README check:** `npm test`
- **Regenerate the README tool reference:** `npm run readme` (run this whenever you add, remove, or rename tools or change their opening descriptions)
- **Inspect tools by access level:** `npm run tools`
- **Sync Laravel Forge's OpenAPI spec:** `npm run sync-spec && npm test`

## Guidelines

- **Keep access controls and secret masking intact.** Any new tool or operation must enforce `FORGE_ACCESS_LEVEL`, `FORGE_ORG_ACCESS`, `confirm: true` for irreversible/high-impact actions, and response secret masking. Add tests covering both allowed and refused paths.
- **Never commit secrets or real infrastructure data.** Use synthetic values (`example.com`, `forge.test`, RFC 5737 IPs like `203.0.113.x`, fake tokens) in tests and documentation.
- **Match the existing style.** Keep TypeScript strict (compatible with Node 20+ via `@types/node` `^20`), keep error messages clear and actionable, and keep dependencies minimal.
- **Add or update tests.** End-to-end tests in `test/server.test.mjs`, formatting/masking tests in `test/format.test.mjs`, and credential/keychain tests in `test/credentials.test.mjs` should cover new behavior.

## Pull Requests

1. Keep PRs focused on a single fix or feature.
2. Run `npm test` before opening a pull request.
3. Explain what changed, why, and how you tested it.

## Code of Conduct

Participation in this project is governed by the [Code of Conduct](CODE_OF_CONDUCT.md).

## Security

Do not open a public issue or PR for security vulnerabilities. See [SECURITY.md](SECURITY.md) for private reporting instructions.
