// Forge-specific guides the agent reads before starting a task, served from the skills/ folder.
import { readdirSync, readFileSync } from 'node:fs';
import { ToolError } from '../forge.js';
import type { ToolDef } from './types.js';

export interface Skill {
  name: string;
  description: string;
  body: string;
}

export function loadSkills(directory: URL = new URL('../../skills/', import.meta.url)): Skill[] {
  const skills: Skill[] = [];
  for (const file of readdirSync(directory).sort()) {
    if (!file.endsWith('.md')) continue;
    const raw = readFileSync(new URL(file, directory), 'utf8');
    const match = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(raw);
    if (!match) throw new Error(`skills/${file} has no frontmatter.`);
    const meta: Record<string, string> = {};
    for (const line of (match[1] ?? '').split('\n')) {
      const separator = line.indexOf(':');
      if (separator > 0) meta[line.slice(0, separator).trim()] = line.slice(separator + 1).trim();
    }
    if (!meta.name || !meta.description) throw new Error(`skills/${file} needs a name and a description.`);
    skills.push({ name: meta.name, description: meta.description, body: (match[2] ?? '').trim() });
  }
  return skills;
}

export function skillTool(skills: Skill[]): ToolDef {
  const catalogue = skills.map((skill) => `${skill.name} (${skill.description})`).join('; ');
  return {
    name: 'get_skill',
    title: 'Get a Forge skill',
    description: `Read a step-by-step Forge guide before starting a task it covers. Call with no name to list them. Skills: ${catalogue}.`,
    inputSchema: {
      type: 'object',
      properties: { name: { type: 'string', enum: skills.map((skill) => skill.name), description: 'The skill to read.' } },
      additionalProperties: false,
    },
    access: 'read-only',
    idempotent: true,
    handler: async (args) => {
      if (args.name === undefined) return { skills: skills.map(({ name, description }) => ({ name, description })) };
      const skill = skills.find((candidate) => candidate.name === args.name);
      if (!skill) throw new ToolError(`No skill called "${String(args.name)}".`);
      return skill.body;
    },
  };
}
