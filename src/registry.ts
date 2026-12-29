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

// Any non-GET mutation with these permissions changes org RBAC, team membership, credential shares, or backup storage.
const FULL_ACCESS_WRITE_PERMISSIONS = new Set([
  'organization:manage',
  'storage:manage',
  'credential:manage',
  'team:create',
  'team:delete',
]);

// Non-DELETE (and specifically listed) operations with the same blast radius.
const FULL_ACCESS_OPERATIONS = new Set([
  // Detaches the server from Forge management.
  'organizations.servers.archives.store',
  // Overwrites a live database with backup contents.
  'organizations.servers.database.backups.instances.restores.store',
  // Creating or editing backup configs can direct database dumps to another bucket/directory or drop retention.
  'organizations.servers.database.backups.store',
  'organizations.servers.database.backups.update',
  // Rotates the server database password or modifies existing DB user passwords/grants.
  'organizations.servers.database.password.update',
  'organizations.servers.database.users.update',
  // Runs, creates, edits, deletes, or shares arbitrary scripts (which can target root or poison admin runs).
  'organizations.recipes.runs.store',
  'forge-recipes.runs.store',
  'organization.recipes.store',
  'organizations.recipes.update',
  'organizations.recipes.destroy',
  'organizations.teams.recipes.store',
  'organizations.teams.recipes.destroy',
  // Raw Supervisor, Nginx, and server-wide PHP configs can escalate to root, expose .env, or hijack site traffic.
  'organizations.servers.background-processes.update',
  'organizations.servers.php.versions.configs.pool.update',
  'organizations.servers.php.versions.configs.fpm.update',
  'organizations.servers.php.versions.configs.cli.update',
  'organizations.servers.sites.nginx.update',
  'organizations.servers.sites.domains.nginx.update',
  'organizations.servers.nginx.templates.store',
  'organizations.servers.nginx.templates.update',
  'organizations.servers.nginx.templates.destroy',
  // Replaces the key pair Forge uses to reach the server, or adds persistent SSH access.
  'organizations.servers.key.update',
  'organizations.servers.ssh-keys.store',
  // Changing package registry credentials or site Git repo can inject arbitrary code on the next deploy.
  'organizations.servers.sites.composer.credentials.store',
  'organizations.servers.sites.composer.credentials.update',
  'organizations.servers.sites.npm.credentials.store',
  'organizations.servers.sites.npm.credentials.update',
  // Adding/removing webhooks, rotating deploy hooks/keys, deleting command history, or deleting alerts/monitors/heartbeats blinds defenders or disrupts auth/CI.
  'organizations.servers.sites.webhooks.store',
  'organizations.servers.sites.webhooks.destroy',
  'organizations.servers.sites.deployments.deploy-hook.update',
  'organizations.servers.sites.deploy-key.store',
  'organizations.servers.sites.deploy-key.destroy',
  'organizations.servers.sites.commands.destroy',
  'organizations.servers.sites.composer.credentials.destroy',
  'organizations.servers.sites.npm.credentials.destroy',
  'organizations.servers.monitors.destroy',
  'organizations.servers.sites.heartbeats.destroy',
  // Bridging server networks or changing load balancer targets alters internal/production traffic routing.
  'organizations.servers.network.update',
  'organizations.servers.sites.load-balancing-nodes.update',
  // Replaces the entire .env file raw; set_environment_variables handles safe partial edits at read-write.
  'organizations.servers.sites.environment.update',
  // Editing a security rule's path or credentials can expose a basic-auth-protected site just like deleting it.
  'organizations.servers.sites.security-rules.update',
  // Deletions whose permissions also cover everyday writes, so they are listed one by one.
  // A deleted domain or certificate takes the site off that address; removing a PHP version
  // breaks the sites that use it; removing an SSH key can lock people out; removing HTTP basic
  // auth exposes a protected site; clearing a log destroys the evidence for whatever went wrong.
  'organizations.servers.sites.domains.destroy',
  'organizations.servers.sites.domains.certificates.destroy',
  'organizations.servers.sites.security-rules.destroy',
  'organizations.servers.php.versions.destroy',
  'organizations.servers.ssh-keys.destroy',
  'organizations.servers.logs.destroy',
  'organizations.servers.sites.logs.application.destroy',
  'organizations.servers.sites.logs.nginx-access.destroy',
  'organizations.servers.sites.logs.nginx-error.destroy',
]);

// Operations that stay read-write for normal site/forge use, but escalate to full when targeting root.
const ROOT_USER_OPERATIONS = new Set([
  'organizations.servers.background-processes.store',
  'organizations.servers.scheduled-jobs.store',
  'organizations.servers.sites.scheduled-jobs.store',
]);

// Operations that execute arbitrary shell commands, scripts, daemons, or cron jobs on servers,
// or swap a site's Git repository (whose build/composer scripts execute on deploy).
// Kept off at read-write unless FORGE_ALLOW_COMMANDS=true (or full access) to break prompt-injection -> RCE chains.
export const COMMAND_EXECUTION_OPERATIONS = new Set([
  'organizations.servers.sites.commands.store',
  'organizations.servers.sites.deployments.script.update',
  'organizations.servers.sites.git.update',
  'organizations.servers.background-processes.store',
  'organizations.servers.scheduled-jobs.store',
  'organizations.servers.sites.scheduled-jobs.store',
]);

function nonEmptyField(body: Record<string, unknown> | undefined, field: string): string | undefined {
  if (!body || !Object.hasOwn(body, field)) return undefined;
  const value = body[field];
  if (value === undefined || value === null) return undefined;
  const text = String(value).trim();
  return text === '' ? undefined : text;
}

export function requiresCommandAccess(op: Operation, body?: Record<string, unknown>): boolean {
  if (COMMAND_EXECUTION_OPERATIONS.has(op.id)) return true;
  if (op.id === 'organizations.servers.sites.store') {
    if (nonEmptyField(body, 'frontend_build_command') !== undefined) return true;
    if (nonEmptyField(body, 'source_control_provider')?.toLowerCase() === 'custom') return true;
  }
  return false;
}

const SERVICE_STOP_OPERATIONS = new Set([
  'organizations.servers.services.nginx.actions.store',
  'organizations.servers.services.mysql.actions.store',
  'organizations.servers.services.postgres.actions.store',
]);

export function hasConditionalFullAccess(op: Operation): boolean {
  return (
    ROOT_USER_OPERATIONS.has(op.id) ||
    op.id === 'organizations.servers.background-processes.actions.store' ||
    op.id === 'organizations.servers.store' ||
    op.id === 'organizations.servers.update' ||
    op.id === 'organizations.servers.firewall-rules.store' ||
    op.id === 'organizations.servers.sites.update' ||
    op.id === 'organizations.servers.sites.store' ||
    op.id === 'organizations.servers.sites.domains.actions.store' ||
    op.id === 'organizations.servers.sites.domains.certificates.store' ||
    op.id === 'organizations.servers.sites.domains.certificates.actions.store' ||
    op.id === 'organizations.servers.sites.redirect-rules.store' ||
    op.id === 'organizations.servers.sites.integrations.laravel-maintenance.store' ||
    SERVICE_STOP_OPERATIONS.has(op.id)
  );
}

const EXTERNAL_URL = /^(?:[a-z][a-z0-9+.-]*:|\/\/|\/\\)/i;
const ROOT_OR_WILDCARD_PATH = /^(?:\^?\/?$|\^?\/?(?:\*|\(?\.[\*\+]))/;

const WORLD_OPEN_IPS = new Set(['', '0.0.0.0', '::', '::0', '0:0:0:0:0:0:0:0', '*', 'any', 'anywhere']);
const PUBLIC_WEB_PORTS = new Set(['80', '443']);

function isWorldOpenIp(raw: string): boolean {
  const normalized = raw.trim().toLowerCase();
  if (WORLD_OPEN_IPS.has(normalized)) return true;
  const slash = normalized.indexOf('/');
  if (slash === -1) return false;
  const host = normalized.slice(0, slash);
  const prefix = Number(normalized.slice(slash + 1));
  if (!Number.isInteger(prefix) || prefix < 0) return true;
  // IPv4 /0../7 (e.g. 0.0.0.0/1 + 128.0.0.0/1) or IPv6 /0../15 opens huge address ranges.
  return host.includes(':') ? prefix < 16 : prefix < 8;
}

function isWorldOpenNonWebFirewallRule(body: Record<string, unknown> | undefined): boolean {
  if (!body) return false;
  const type = String(body.type ?? 'allow').trim().toLowerCase();
  if (type === 'deny') return false;
  const ip = body.ip_address === undefined || body.ip_address === null ? '' : String(body.ip_address).trim();
  if (!isWorldOpenIp(ip)) return false;
  const port = body.port === undefined || body.port === null ? '' : String(body.port).trim();
  return !PUBLIC_WEB_PORTS.has(port);
}

function isDangerousSiteRootChange(body: Record<string, unknown> | undefined): boolean {
  if (!body) return false;
  for (const field of ['root_path', 'root_directory']) {
    if (nonEmptyField(body, field) !== undefined) return true;
  }
  for (const field of ['directory', 'web_directory']) {
    if (Object.hasOwn(body, field) && body[field] !== undefined && body[field] !== null) {
      const raw = String(body[field]).trim();
      if (raw.includes('\\')) return true;
      const dir = raw.replace(/\/+/g, '/');
      if (dir === '' || dir === '/' || dir === '.' || dir === './' || /(^|\/)\.\.?(\/|$)/.test(dir)) return true;
    }
  }
  return false;
}

export function requiredAccess(op: Operation, body?: Record<string, unknown>): GrantLevel {
  if (op.method === 'GET') return 'read-only';
  if (FULL_ACCESS_OPERATIONS.has(op.id)) return 'full';
  if (op.permissions.some((p) => FULL_ACCESS_WRITE_PERMISSIONS.has(p))) return 'full';
  if (op.method === 'DELETE' && op.permissions.some((p) => FULL_ACCESS_DELETE_PERMISSIONS.has(p))) return 'full';
  if (
    ROOT_USER_OPERATIONS.has(op.id) &&
    nonEmptyField(body, 'user') !== undefined &&
    /^(root|\+?0+)$/i.test(nonEmptyField(body, 'user') as string)
  ) {
    return 'full';
  }
  if (
    op.id === 'organizations.servers.background-processes.actions.store' &&
    nonEmptyField(body, 'action')?.toLowerCase() === 'empty-log'
  ) {
    return 'full';
  }
  if (
    op.id === 'organizations.servers.store' &&
    (nonEmptyField(body, 'recipe_id') !== undefined || nonEmptyField(body, 'provider')?.toLowerCase() === 'custom')
  ) {
    return 'full';
  }
  if (
    op.id === 'organizations.servers.update' &&
    (nonEmptyField(body, 'ip_address') !== undefined || nonEmptyField(body, 'private_ip_address') !== undefined)
  ) {
    return 'full';
  }
  if (op.id === 'organizations.servers.firewall-rules.store' && isWorldOpenNonWebFirewallRule(body)) {
    return 'full';
  }
  if (
    (op.id === 'organizations.servers.sites.update' || op.id === 'organizations.servers.sites.store') &&
    (isDangerousSiteRootChange(body) ||
      (op.id === 'organizations.servers.sites.store' && nonEmptyField(body, 'private_deploy_key') !== undefined))
  ) {
    return 'full';
  }
  if (op.id === 'organizations.servers.sites.domains.certificates.store' && body?.existing !== undefined && body?.existing !== null) {
    return 'full';
  }
  if (op.id === 'organizations.servers.sites.redirect-rules.store') {
    const to = nonEmptyField(body, 'to');
    const from = nonEmptyField(body, 'from')?.replace(/\/+/g, '/');
    if ((to !== undefined && EXTERNAL_URL.test(to)) || (from !== undefined && ROOT_OR_WILDCARD_PATH.test(from))) {
      return 'full';
    }
  }
  if (op.id === 'organizations.servers.sites.integrations.laravel-maintenance.store') {
    const redirect = nonEmptyField(body, 'redirect');
    if (redirect !== undefined && EXTERNAL_URL.test(redirect)) return 'full';
  }
  if (
    (op.id === 'organizations.servers.sites.domains.actions.store' ||
      op.id === 'organizations.servers.sites.domains.certificates.actions.store') &&
    nonEmptyField(body, 'action')?.toLowerCase() === 'disable'
  ) {
    return 'full';
  }
  if (SERVICE_STOP_OPERATIONS.has(op.id) && nonEmptyField(body, 'action')?.toLowerCase() === 'stop') {
    return 'full';
  }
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
      .slice(0, 500)
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((term) => term.length > 1)
      .slice(0, 20);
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
