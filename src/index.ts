#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { COMMANDS, runCli, type Command } from './cli.js';
import { ConfigError, loadConfig } from './config.js';
import { createServer } from './server.js';

const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string };

const HELP = `forge-mcp ${version}
MCP server for Laravel Forge. It speaks MCP over stdio, so it is started by an MCP client rather than by hand.

Commands, run in a terminal:
  login    Save a Forge API token in the system keychain (macOS Keychain, Linux Secret Service)
  logout   Remove the saved token
  status   Show where the server will get its token, without showing the token

Create a token at https://forge.laravel.com/profile/api. The server uses the first of:
FORGE_API_TOKEN, the output of FORGE_API_TOKEN_COMMAND, the token saved by login.

Environment:
  FORGE_API_TOKEN          Forge API token, as plain text. Prefer login or FORGE_API_TOKEN_COMMAND
  FORGE_API_TOKEN_COMMAND  Command that prints the token, e.g. op read "op://Private/Forge/credential"
  FORGE_ORG                Default organization slug
  FORGE_ACCESS_LEVEL       read-only | read-write | full   (default: read-write)
  FORGE_ORG_ACCESS         Per-organization levels, e.g. "acme=full,client-x=read-only,old-co=none"
  FORGE_REVEAL_SECRETS     true to reveal returned credentials and allow unmasked .env reads (default: false)
  FORGE_TOOLS              curated | all: all adds a tool for every other API operation (default: curated)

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

const [command] = args.filter((arg) => !arg.startsWith('-'));
if (command !== undefined && !(COMMANDS as readonly string[]).includes(command)) {
  console.error(`forge-mcp: "${command}" is not a command. Run forge-mcp --help to see what is.`);
  process.exit(2);
}

try {
  const config = loadConfig(process.env, version);
  if (command !== undefined) process.exit(await runCli(command as Command, config));
  // The token is looked up when the first tool is called, not here: a locked keychain or a
  // password manager may ask the user to approve, which should not happen every time a client starts.
  const server = createServer(config, version);
  await server.connect(new StdioServerTransport());
} catch (error) {
  if (error instanceof ConfigError) {
    console.error(`forge-mcp: ${error.message}`);
    process.exit(2);
  }
  throw error;
}
