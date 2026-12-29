import type { GrantLevel } from '../config.js';
import type { Forge } from '../forge.js';
import { ToolError } from '../forge.js';
import type { JsonSchema } from '../registry.js';

export interface ToolContext {
  forge: Forge;
  /** Reports progress on long waits to clients that asked for it. */
  progress: (message: string) => Promise<void>;
}

export interface ToolDef {
  name: string;
  title: string;
  description: string;
  inputSchema: JsonSchema & { type: 'object'; properties: Record<string, JsonSchema> };
  /** The lowest access level at which the tool can do anything. */
  access: GrantLevel;
  /** True when the tool runs arbitrary commands/scripts and requires FORGE_ALLOW_COMMANDS=true (or full access). */
  requiresCommands?: boolean;
  /** Whether the tool only reads. Defaults to true for tools available at read-only access. */
  readOnly?: boolean;
  destructive?: boolean;
  idempotent?: boolean;
  /**
   * Whether the tool reaches past Forge and the user's servers: a cloud provider, a Git host,
   * a certificate authority or backup storage, or code that can call anything.
   */
  openWorld?: boolean;
  handler: (args: Record<string, unknown>, context: ToolContext) => Promise<unknown>;
}

export const ORGANIZATION_ARG: JsonSchema = {
  type: 'string',
  description: 'Organization slug. Optional when FORGE_ORG is set or the token reaches a single organization.',
};

export const CONFIRM_ARG: JsonSchema = {
  type: 'boolean',
  description: 'Set to true only after the user has explicitly agreed to this exact irreversible action.',
};

export const LINES_ARG: JsonSchema = {
  type: 'integer',
  description: 'How many lines to return from the end of the text. Defaults to 200.',
  minimum: 1,
  maximum: 2000,
};

function typesOf(schema: JsonSchema): string[] {
  if (Array.isArray(schema.type)) return schema.type;
  return schema.type ? [schema.type] : [];
}

function matchesType(value: unknown, type: string): boolean {
  if (type === 'null') return value === null;
  if (type === 'array') return Array.isArray(value);
  if (type === 'object') return typeof value === 'object' && value !== null && !Array.isArray(value);
  if (type === 'integer') return typeof value === 'number' && Number.isInteger(value);
  if (type === 'number') return typeof value === 'number' && Number.isFinite(value);
  return typeof value === type;
}

/**
 * Checks arguments against a tool's schema and converts obvious near-misses,
 * such as a numeric ID sent as a string. Forge validates the details.
 */
export function checkArgs(tool: ToolDef, raw: unknown): Record<string, unknown> {
  const args = (typeof raw === 'object' && raw !== null && !Array.isArray(raw) ? { ...raw } : {}) as Record<string, unknown>;
  const properties = tool.inputSchema.properties;

  const unknown = Object.keys(args).filter((key) => !Object.hasOwn(properties, key));
  if (unknown.length > 0) {
    throw new ToolError(
      `${tool.name} does not take ${unknown.map((k) => `"${k}"`).join(', ')}. It takes: ${Object.keys(properties).join(', ')}.`,
    );
  }

  for (const [key, schema] of Object.entries(properties)) {
    let value = args[key];
    if (value === undefined) continue;
    const types = typesOf(schema);

    if (value === null) {
      if (types.length > 0 && !types.includes('null')) delete args[key];
      continue;
    }
    if (typeof value === 'string' && (types.includes('integer') || types.includes('number')) && !types.includes('string')) {
      const parsed = Number(value);
      if (value.trim() === '' || !Number.isFinite(parsed)) throw new ToolError(`"${key}" must be a number.`);
      value = parsed;
    }
    if (typeof value === 'string' && types.includes('boolean') && !types.includes('string')) {
      if (value === 'true') value = true;
      else if (value === 'false') value = false;
      else throw new ToolError(`"${key}" must be true or false.`);
    }
    if (types.includes('integer') && typeof value === 'number' && !Number.isInteger(value)) {
      throw new ToolError(`"${key}" must be a whole number.`);
    }
    if (types.includes('array') && !Array.isArray(value) && !types.includes(typeof value)) value = [value];

    if (types.length > 0 && !types.some((type) => matchesType(value, type))) {
      throw new ToolError(`"${key}" must be of type ${types.join(' or ')}.`);
    }
    if (typeof value === 'number') {
      if (typeof schema.minimum === 'number' && value < schema.minimum) {
        throw new ToolError(`"${key}" must be at least ${schema.minimum}.`);
      }
      if (typeof schema.maximum === 'number' && value > schema.maximum) {
        throw new ToolError(`"${key}" must be at most ${schema.maximum}.`);
      }
    }
    if (schema.enum) {
      if (Array.isArray(value) || !schema.enum.includes(value)) {
        throw new ToolError(`"${key}" must be one of: ${schema.enum.filter((v) => v !== null).join(', ')}.`);
      }
    }
    if (Array.isArray(value) && schema.items?.enum) {
      const allowed = schema.items.enum;
      const bad = value.find((item) => !allowed.includes(item));
      if (bad !== undefined) {
        throw new ToolError(`"${key}" entries must be one of: ${allowed.filter((v) => v !== null).join(', ')}.`);
      }
    }
    args[key] = value;
  }

  const missing = (tool.inputSchema.required ?? []).filter((key) => args[key] === undefined);
  if (missing.length > 0) {
    throw new ToolError(`${tool.name} needs ${missing.map((k) => `"${k}"`).join(', ')}.`);
  }
  return args;
}
