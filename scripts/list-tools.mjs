#!/usr/bin/env node
// Prints the tools the server offers at each access level. Run after `npm run build`.
import { loadConfig } from '../dist/config.js';
import { ForgeClient } from '../dist/client.js';
import { Forge } from '../dist/forge.js';
import { Registry } from '../dist/registry.js';
import { buildTools } from '../dist/server.js';
import { loadSkills } from '../dist/tools/skills.js';

const verbose = process.argv.includes('--verbose');
const toolsFor = (env) => {
  const config = loadConfig(env, 'dev');
  return buildTools(new Forge(config, Registry.load(), new ForgeClient(config)), loadSkills());
};
const tokens = (tools) => Math.round(JSON.stringify(tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema }))).length / 4);

for (const level of ['read-only', 'read-write', 'full']) {
  const all = toolsFor({ FORGE_ACCESS_LEVEL: level, FORGE_TOOLS: 'all' });
  console.log(`FORGE_TOOLS=all, ${level}: ${all.length} tools, about ${tokens(all)} tokens of definitions`);
}
for (const level of ['read-only', 'read-write', 'full']) {
  const tools = toolsFor({ FORGE_ACCESS_LEVEL: level });
  console.log(`${level}: ${tools.length} tools, about ${tokens(tools)} tokens of definitions`);
  if (level === 'full') {
    for (const tool of tools) {
      console.log(`  ${tool.name.padEnd(30)} ${tool.access.padEnd(10)} ${verbose ? Object.keys(tool.inputSchema.properties).join(', ') : tool.title}`);
    }
  }
}
