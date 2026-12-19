#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { ConfigError, loadConfig } from './config.js';
import { createServer } from './server.js';

const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string };

const HELP = `forge-mcp ${version}
MCP server for Laravel Forge. It speaks MCP over stdio, so it is started by an MCP client rather than by hand.

Environment:
  FORGE_API_TOKEN       Forge API token (required). Create one at https://forge.laravel.com/profile/api
  FORGE_ORG             Default organization slug
  FORGE_ACCESS_LEVEL    read-only | read-write | full   (default: read-write)
  FORGE_ORG_ACCESS      Per-organization levels, e.g. "acme=full,client-x=read-only,old-co=none"
  FORGE_REVEAL_SECRETS  true to let the agent ask for unmasked .env values (default: false)

Options:
  --version   Print the version
  --help      Print this help
`;

const args = process.argv.slice(2);
if (args.includes('--version') || args.includes('-v')) {
  console.log(version);
  process.exit(0);
}
if (args.includes('--help') || args.includes('-h')) {
  console.log(HELP);
  process.exit(0);
}

try {
  const config = loadConfig(process.env, version);
  const server = createServer(config, version);
  await server.connect(new StdioServerTransport());
  // stdout carries the protocol, so anything for a human goes to stderr.
  if (!config.token) console.error('forge-mcp: FORGE_API_TOKEN is not set; tools will return a setup error until it is.');
} catch (error) {
  if (error instanceof ConfigError) {
    console.error(`forge-mcp: ${error.message}`);
    process.exit(2);
  }
  throw error;
}
