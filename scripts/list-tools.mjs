#!/usr/bin/env node
// Prints the tools the server offers at each access level. Run after `npm run build`.
import { loadConfig } from '../dist/config.js';
import { ForgeClient } from '../dist/client.js';
import { Forge } from '../dist/forge.js';
import { Registry } from '../dist/registry.js';
import { buildTools } from '../dist/server.js';
import { loadSkills } from '../dist/tools/skills.js';

const verbose = process.argv.includes('--verbose');
for (const level of ['read-only', 'read-write', 'full']) {
  const config = loadConfig({ FORGE_ACCESS_LEVEL: level }, 'dev');
  const tools = buildTools(new Forge(config, Registry.load(), new ForgeClient(config)), loadSkills());
  const size = JSON.stringify(tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema }))).length;
  console.log(`${level}: ${tools.length} tools, about ${Math.round(size / 4)} tokens of definitions`);
  if (level === 'full') {
    for (const tool of tools) {
      console.log(`  ${tool.name.padEnd(30)} ${tool.access.padEnd(10)} ${verbose ? Object.keys(tool.inputSchema.properties).join(', ') : tool.title}`);
    }
  }
}
