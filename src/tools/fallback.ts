// Reach for the whole Forge API: find an operation, read its parameters, call it.
import { ACCESS_RANK, type GrantLevel } from '../config.js';
import { ToolError, type Forge } from '../forge.js';
import { requiredAccess, type Operation } from '../registry.js';
import { CONFIRM_ARG, LINES_ARG, type ToolDef } from './types.js';

type Dict = Record<string, unknown>;

function summarize(op: Operation): Dict {
  return {
    operation_id: op.id,
    method: op.method,
    path: op.path,
    summary: op.summary,
    area: op.tag,
    access: requiredAccess(op),
  };
}

export function fallbackTools(forge: Forge, curatedByOperation: Map<string, string>, grantCeiling: GrantLevel): ToolDef[] {
  const { registry } = forge;
  const tags = registry.tags();

  const searchApi: ToolDef = {
    name: 'search_api',
    title: 'Search the Forge API',
    description:
      `Find Forge API operations that have no dedicated tool, such as SSH keys, monitors, recipes, PHP installs and configuration, redirect rules, security rules, heartbeats, Nginx templates, webhooks, teams, roles, storage providers, Composer and npm credentials and load balancing. Returns operation IDs for describe_api_operation and call_api. Search by keyword, or list an area: ${tags.join(', ')}.`,
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Keywords, for example "redirect rule" or "php opcache".' },
        area: { type: 'string', enum: tags, description: 'Only show operations in this area.' },
        method: { type: 'string', enum: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] },
        limit: { type: 'integer', minimum: 1, maximum: 60, description: 'Maximum results. Defaults to 15.' },
      },
      additionalProperties: false,
    },
    access: 'read-only',
    idempotent: true,
    handler: async (args) => {
      if (args.query === undefined && args.area === undefined) throw new ToolError('Pass "query", "area" or both.');
      const limit = typeof args.limit === 'number' ? args.limit : args.query === undefined ? 60 : 15;
      const found = registry.search({
        query: args.query as string | undefined,
        tag: args.area as string | undefined,
        method: args.method as string | undefined,
        limit,
      });
      return {
        operations: found.map((op) => {
          const tool = curatedByOperation.get(op.id);
          return tool ? { ...summarize(op), dedicated_tool: tool } : summarize(op);
        }),
        ...(found.length === 0 ? { note: 'No operations matched. Try fewer or different keywords, or list an area.' } : {}),
      };
    },
  };

  const describeApiOperation: ToolDef = {
    name: 'describe_api_operation',
    title: 'Describe a Forge API operation',
    description: 'Get the full details of one Forge API operation before calling it: path parameters, query parameters, request body schema, required permission and access level.',
    inputSchema: {
      type: 'object',
      properties: { operation_id: { type: 'string', description: 'An operation ID from search_api.' } },
      required: ['operation_id'],
      additionalProperties: false,
    },
    access: 'read-only',
    idempotent: true,
    handler: async (args) => {
      const op = registry.find(String(args.operation_id));
      if (!op) throw new ToolError(`No operation called "${String(args.operation_id)}". Find the right ID with search_api.`);
      const tool = curatedByOperation.get(op.id);
      return {
        ...summarize(op),
        description: op.description,
        forge_permissions: op.permissions,
        processing: op.mode === 'async' ? 'async: Forge accepts the request and applies it in the background' : 'sync',
        path_params: op.pathParams.map((p) =>
          p.name === 'organization'
            ? { ...p, required: false, description: 'Organization slug. Filled in automatically when a default is known.' }
            : { ...p, required: true },
        ),
        query: op.query,
        body: op.body ? { content_type: op.body.contentType, schema: op.body.schema } : null,
        returns: op.returns,
        ...(tool ? { dedicated_tool: `${tool} does this with simpler arguments.` } : {}),
        ...(requiredAccess(op) === 'full' ? { confirm: 'Irreversible. call_api needs confirm: true after the user agrees.' } : {}),
      };
    },
  };

  const callApi: ToolDef = {
    name: 'call_api',
    title: 'Call a Forge API operation',
    description:
      'Call any Forge API operation by ID. Use a dedicated tool when one exists; use this for everything else. Read the parameters with describe_api_operation first. The same access levels, confirmation rule and secret masking apply as for every other tool.',
    inputSchema: {
      type: 'object',
      properties: {
        operation_id: { type: 'string', description: 'An operation ID from search_api.' },
        path_params: {
          type: 'object',
          description: 'Path parameters by the names in the operation\'s path, for example {"server": 123, "site": 456}. "organization" is optional.',
          additionalProperties: true,
        },
        query: {
          type: 'object',
          description: 'Query parameters by their API names, for example {"filter[name]": "example.com", "page[size]": 50, "sort": "-created_at", "include": "server"}.',
          additionalProperties: true,
        },
        body: { type: 'object', description: 'The JSON request body.', additionalProperties: true },
        confirm: CONFIRM_ARG,
        lines: LINES_ARG,
      },
      required: ['operation_id'],
      additionalProperties: false,
    },
    access: 'read-only',
    readOnly: grantCeiling === 'read-only',
    destructive: ACCESS_RANK[grantCeiling] > ACCESS_RANK['read-only'],
    // Some operations reach providers, Git hosts or storage, and this tool can run any of them.
    openWorld: true,
    handler: async (args) => {
      const op = registry.find(String(args.operation_id));
      if (!op) throw new ToolError(`No operation called "${String(args.operation_id)}". Find the right ID with search_api.`);
      const pathParams = (args.path_params ?? {}) as Dict;
      const known = new Set(op.pathParams.map((p) => p.name));
      const stray = Object.keys(pathParams).filter((name) => !known.has(name));
      if (stray.length > 0) {
        throw new ToolError(`${op.id} has no path parameter ${stray.map((n) => `"${n}"`).join(', ')}. Its path is ${op.path}.`);
      }
      const body = args.body as Dict | undefined;
      if (op.method === 'GET' && body && Object.keys(body).length > 0) {
        throw new ToolError(`${op.id} is a GET and takes no body. Use "query" for filters.`);
      }
      return forge.execute(op.id, {
        path: pathParams,
        query: args.query as Dict | undefined,
        body,
        confirm: args.confirm === true,
        maxLines: typeof args.lines === 'number' ? args.lines : undefined,
      });
    },
  };

  return [searchApi, describeApiOperation, callApi];
}
