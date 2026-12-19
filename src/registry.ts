import { readFileSync } from 'node:fs';
import type { GrantLevel } from './config.js';

export type JsonSchema = {
  type?: string | string[];
  description?: string;
  enum?: unknown[];
  items?: JsonSchema;
  properties?: Record<string, JsonSchema>;
  required?: string[];
  default?: unknown;
  [key: string]: unknown;
};

export interface Operation {
  id: string;
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  path: string;
  tag: string;
  summary: string;
  description?: string;
  permissions: string[];
  mode: 'sync' | 'async';
  pathParams: { name: string; type: string; description?: string }[];
  query: { name: string; description?: string; schema: JsonSchema }[];
  body: { contentType: string; schema: JsonSchema } | null;
  returns: { status: number; description?: string; resource?: string; list?: boolean };
}

interface RegistryFile {
  source: string;
  apiVersion?: string;
  specSha256: string;
  baseUrl: string;
  operations: Operation[];
}

// Deleting these loses data or infrastructure that Forge cannot bring back.
const FULL_ACCESS_DELETE_PERMISSIONS = new Set([
  'server:delete',
  'server:archive',
  'site:delete',
  'server:delete-databases',
  'server:delete-backups',
  'team:delete',
  'organization:manage',
  'storage:manage',
]);

// Non-DELETE operations with the same blast radius.
const FULL_ACCESS_OPERATIONS = new Set([
  // Detaches the server from Forge management.
  'organizations.servers.archives.store',
  // Overwrites a live database with backup contents.
  'organizations.servers.database.backups.instances.restores.store',
  // Runs an arbitrary script on servers, as root if the recipe says so.
  'organizations.recipes.runs.store',
  'forge-recipes.runs.store',
  // Replaces the key pair Forge uses to reach the server.
  'organizations.servers.key.update',
  // Deletions whose permissions also cover everyday writes, so they are listed one by one.
  // A deleted domain or certificate takes the site off that address; removing a PHP version
  // breaks the sites that use it; removing an SSH key can lock people out; clearing a log
  // destroys the evidence for whatever went wrong.
  'organizations.servers.sites.domains.destroy',
  'organizations.servers.sites.domains.certificates.destroy',
  'organizations.servers.php.versions.destroy',
  'organizations.servers.ssh-keys.destroy',
  'organizations.servers.logs.destroy',
  'organizations.servers.sites.logs.application.destroy',
  'organizations.servers.sites.logs.nginx-access.destroy',
  'organizations.servers.sites.logs.nginx-error.destroy',
]);

export function requiredAccess(op: Operation): GrantLevel {
  if (op.method === 'GET') return 'read-only';
  if (FULL_ACCESS_OPERATIONS.has(op.id)) return 'full';
  if (op.method === 'DELETE' && op.permissions.some((p) => FULL_ACCESS_DELETE_PERMISSIONS.has(p))) return 'full';
  return 'read-write';
}

export class Registry {
  readonly operations: Operation[];
  readonly specSha256: string;
  private readonly byId = new Map<string, Operation>();

  constructor(file: RegistryFile) {
    this.operations = file.operations;
    this.specSha256 = file.specSha256;
    for (const op of file.operations) this.byId.set(op.id, op);
  }

  static load(): Registry {
    const url = new URL('./generated/operations.json', import.meta.url);
    return new Registry(JSON.parse(readFileSync(url, 'utf8')) as RegistryFile);
  }

  get(id: string): Operation {
    const op = this.byId.get(id);
    if (!op) throw new Error(`Unknown Forge operation "${id}".`);
    return op;
  }

  find(id: string): Operation | undefined {
    return this.byId.get(id);
  }

  tags(): string[] {
    return [...new Set(this.operations.map((op) => op.tag))].sort();
  }

  search(options: { query?: string; tag?: string; method?: string; limit: number }): Operation[] {
    const terms = (options.query ?? '')
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((term) => term.length > 1);
    const tag = options.tag?.toLowerCase();
    const method = options.method?.toUpperCase();

    const scored: { op: Operation; score: number }[] = [];
    for (const op of this.operations) {
      if (tag && op.tag.toLowerCase() !== tag) continue;
      if (method && op.method !== method) continue;
      if (terms.length === 0) {
        scored.push({ op, score: 0 });
        continue;
      }
      const summary = op.summary.toLowerCase();
      const id = op.id.toLowerCase();
      const path = op.path.toLowerCase();
      const rest = `${op.tag} ${op.description ?? ''} ${op.permissions.join(' ')}`.toLowerCase();
      let score = 0;
      let matched = 0;
      for (const term of terms) {
        // "deployments" should still find "deployment" and the other way round.
        const stem = term.length > 3 && term.endsWith('s') ? term.slice(0, -1) : term;
        let termScore = 0;
        if (summary.includes(stem)) termScore += 5;
        if (id.includes(stem)) termScore += 3;
        if (path.includes(stem)) termScore += 2;
        if (rest.includes(stem)) termScore += 1;
        if (termScore > 0) matched += 1;
        score += termScore;
      }
      if (matched === 0) continue;
      // Operations matching every term rank above partial matches.
      if (matched === terms.length) score += 20;
      scored.push({ op, score });
    }

    scored.sort((a, b) => b.score - a.score || a.op.path.length - b.op.path.length);
    return scored.slice(0, options.limit).map((entry) => entry.op);
  }
}
