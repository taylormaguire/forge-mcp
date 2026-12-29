// Builds an MCP tool from one Forge API operation, taking its parameters straight from the spec.
import { COMMAND_EXECUTION_OPERATIONS, hasConditionalFullAccess, requiredAccess, type JsonSchema, type Operation, type Registry } from '../registry.js';
import { CONFIRM_ARG, LINES_ARG, ORGANIZATION_ARG, type ToolDef } from './types.js';

export interface OperationToolSpec {
  name: string;
  op: string;
  title: string;
  description: string;
  /** Query values sent unless the caller overrides them. */
  defaultQuery?: Record<string, string>;
  /** The response carries log or file text, so offer a "lines" argument. */
  text?: boolean;
  /** Body fields left out of the tool; they stay reachable through call_api_write. */
  omit?: string[];
  /** Override destructiveHint for high-impact POST/PUT operations. */
  destructive?: boolean;
  /** The operation reaches past Forge and the user's servers; see ToolDef.openWorld. */
  openWorld?: boolean;
}

const PATH_ARG_NAMES: Record<string, string> = {
  organization: 'organization',
  domainRecord: 'domain_id',
  providerRegion: 'region_id',
  providerSize: 'size_id',
  vpcId: 'vpc_id',
};

// Where an agent finds each ID, so a tool's arguments say which tool to call first.
const ID_SOURCES: Record<string, string> = {
  server: 'Find it with list_servers.',
  site: 'Find it with search_sites.',
  deployment: 'Find it with list_deployments.',
  domainRecord: 'Find it with list_domains.',
  certificate: 'Find it with list_domain_certificates.',
  command: 'run_command returns it.',
  database: 'Find it with list_databases.',
  databaseUser: 'Find it with list_database_users.',
  backupConfiguration: 'Find it with list_backup_configurations.',
  backup: 'Find it with list_backups.',
  backgroundProcess: 'Find it with list_background_processes.',
  event: 'Find it with list_server_events.',
  provider: 'Find it with list_providers.',
  providerRegion: 'Find it with list_provider_regions.',
};

function snake(name: string): string {
  return name.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase();
}

/** The argument name a path parameter gets in curated tools: {server} becomes server_id. */
export function pathArgName(param: { name: string; type: string }): string {
  const fixed = PATH_ARG_NAMES[param.name];
  if (fixed) return fixed;
  return param.type === 'integer' ? `${snake(param.name)}_id` : snake(param.name);
}

/** The argument name a query parameter gets: page[size] becomes page_size, filter[name] becomes filter_name. */
export function queryArgName(name: string): string {
  if (name === 'page[cursor]') return 'cursor';
  return name.replace(/\[([^\]]+)\]/g, '_$1').replace(/[^A-Za-z0-9_]/g, '_');
}

export interface ArgMap {
  path: Map<string, string>;
  query: Map<string, string>;
  /** Tool argument name to body field name. */
  body: Map<string, string>;
}

export function buildInput(
  op: Operation,
  omit: string[] = [],
): { schema: ToolDef['inputSchema']; map: ArgMap } {
  const properties: Record<string, JsonSchema> = {};
  const required: string[] = [];
  const map: ArgMap = { path: new Map(), query: new Map(), body: new Map() };
  const hasSite = op.pathParams.some((p) => p.name === 'site');

  const add = (arg: string, schema: JsonSchema, source: string) => {
    if (arg in properties) throw new Error(`${op.id}: argument "${arg}" from ${source} collides with another parameter.`);
    properties[arg] = schema;
  };

  for (const param of op.pathParams) {
    const arg = pathArgName(param);
    map.path.set(arg, param.name);
    if (param.name === 'organization') {
      add(arg, ORGANIZATION_ARG, 'path');
      continue;
    }
    if (param.name === 'server' && hasSite) {
      add(arg, { type: 'integer', description: 'The server ID. Optional: it is looked up from the site when left out.' }, 'path');
      continue;
    }
    const description = param.description ?? `The ${snake(param.name).replace(/_/g, ' ')}${param.type === 'integer' ? ' ID' : ''}`;
    const source = ID_SOURCES[param.name];
    add(arg, { type: param.type, description: `${description.replace(/\.$/, '')}.${source ? ` ${source}` : ''}` }, 'path');
    required.push(arg);
  }

  for (const param of op.query) {
    const arg = queryArgName(param.name);
    map.query.set(arg, param.name);
    const schema: JsonSchema = { ...param.schema };
    if (param.description) schema.description = param.description;
    if (param.name === 'page[size]') schema.description = 'Results per page. Defaults to 30.';
    if (param.name === 'page[cursor]') schema.description = 'Pass next_cursor from the previous page to continue.';
    if (param.name === 'sort') schema.description = 'Fields to sort by. Prefix a field with "-" for descending.';
    if (param.name === 'include') schema.description = 'Related resources to include in the response.';
    add(arg, schema, 'query');
  }

  const bodySchema = op.body?.schema;
  if (bodySchema?.properties) {
    for (const [name, schema] of Object.entries(bodySchema.properties)) {
      if (omit.includes(name)) continue;
      // An update can name the current value in its path and the new one in its body, such as a Composer repository.
      const arg = name in properties ? `new_${name}` : name;
      add(arg, schema, 'body');
      map.body.set(arg, name);
    }
    for (const name of bodySchema.required ?? []) {
      if (omit.includes(name)) continue;
      required.push([...map.body].find(([, field]) => field === name)?.[0] ?? name);
    }
  }

  return { schema: { type: 'object', properties, required, additionalProperties: false }, map };
}

export function operationTool(registry: Registry, spec: OperationToolSpec): ToolDef & { operationId: string } {
  const op = registry.get(spec.op);
  const { schema, map } = buildInput(op, spec.omit);
  const access = requiredAccess(op);
  const conditionalFull = access !== 'full' && hasConditionalFullAccess(op);

  if (access === 'full' || conditionalFull) {
    schema.properties.confirm = CONFIRM_ARG;
  }
  if (spec.text) schema.properties.lines = LINES_ARG;

  const suffix: string[] = [];
  if (op.method !== 'GET' && op.mode === 'async') suffix.push('Forge applies this in the background.');
  if (access === 'full') suffix.push('Irreversible: needs full access and confirm: true after the user agrees.');
  if (conditionalFull) {
    suffix.push(
      'High-impact variants (targeting root, clearing logs, running a recipe, opening non-web ports to all IPs, or changing site root directory) need full access and confirm: true after the user agrees.',
    );
  }

  return {
    operationId: op.id,
    name: spec.name,
    title: spec.title,
    description: [spec.description, ...suffix].join(' '),
    inputSchema: schema,
    access,
    requiresCommands: COMMAND_EXECUTION_OPERATIONS.has(op.id),
    destructive: spec.destructive ?? (op.method === 'DELETE' || access === 'full' || conditionalFull),
    idempotent: op.method === 'GET' || op.method === 'PUT',
    openWorld: spec.openWorld === true,
    handler: async (args, { forge }) => {
      const path: Record<string, unknown> = {};
      for (const [arg, name] of map.path) if (args[arg] !== undefined) path[name] = args[arg];
      const query: Record<string, unknown> = { ...(spec.defaultQuery ?? {}) };
      for (const [arg, name] of map.query) if (args[arg] !== undefined) query[name] = args[arg];
      const body: Record<string, unknown> = {};
      for (const [arg, name] of map.body) if (args[arg] !== undefined) body[name] = args[arg];
      return forge.execute(op.id, {
        path,
        query,
        body,
        confirm: args.confirm === true,
        maxLines: typeof args.lines === 'number' ? args.lines : undefined,
      });
    },
  };
}
