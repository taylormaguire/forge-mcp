export type AccessLevel = 'none' | 'read-only' | 'read-write' | 'full';
export type GrantLevel = Exclude<AccessLevel, 'none'>;

export const ACCESS_RANK: Record<AccessLevel, number> = {
  none: 0,
  'read-only': 1,
  'read-write': 2,
  full: 3,
};

export interface Config {
  /** From FORGE_API_TOKEN. When it is absent the token comes from elsewhere; see token.ts. */
  token: string | undefined;
  /** From FORGE_API_TOKEN_COMMAND: a shell command that prints the token. */
  tokenCommand: string | undefined;
  apiUrl: string;
  defaultOrg: string | undefined;
  accessLevel: GrantLevel;
  orgAccess: Map<string, AccessLevel>;
  revealSecrets: boolean;
  /** From FORGE_ALLOW_COMMANDS: allows arbitrary shell command, deploy script, cron, and daemon tools. */
  allowCommands: boolean;
  /** From FORGE_ALLOWED_SERVERS: optional allowlist of server IDs this connection may access. */
  allowedServers: Set<number> | undefined;
  /** From FORGE_ALLOWED_SITES: optional allowlist of site IDs this connection may access. */
  allowedSites: Set<number> | undefined;
  /** From FORGE_AUDIT_LOG: "stderr" or a file path for secret-free JSONL audit logging. */
  auditLog: string | undefined;
  /** From FORGE_TAINT_GUARD: when true, blocks all writes in a session after untrusted server output is read. */
  taintGuard: boolean;
  /** From FORGE_TOOLS: "curated" offers the hand-picked tools; "all" adds one tool per remaining API operation. */
  toolset: 'curated' | 'all';
  /** Maximum mutating API calls per rolling 60-second window (0 disables). */
  maxWritesPerMinute: number;
  pollIntervalMs: number | undefined;
  requestTimeoutMs: number;
  userAgent: string;
}

export class ConfigError extends Error {}

const LEVELS: AccessLevel[] = ['none', 'read-only', 'read-write', 'full'];

function parseLevel(value: string, source: string): AccessLevel {
  const normalized = value.trim().toLowerCase().replace(/_/g, '-');
  const aliases: Record<string, AccessLevel> = {
    readonly: 'read-only',
    read: 'read-only',
    readwrite: 'read-write',
    write: 'read-write',
    'no-access': 'none',
  };
  const level = (aliases[normalized] ?? normalized) as AccessLevel;
  if (!LEVELS.includes(level)) {
    throw new ConfigError(`${source} has the value "${value}". Use one of: read-only, read-write, full, none.`);
  }
  return level;
}

function parseBool(value: string | undefined): boolean {
  return value !== undefined && ['1', 'true', 'yes', 'on'].includes(value.trim().toLowerCase());
}

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);
const ALLOWED_REMOTE_HOSTS = new Set(['forge.laravel.com']);

function parseApiUrl(raw: string | undefined, allowCustom: boolean): string {
  const value = (raw ?? 'https://forge.laravel.com/api').trim();
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new ConfigError(`FORGE_API_URL "${value}" is not a valid URL.`);
  }
  if (url.username !== '' || url.password !== '') {
    throw new ConfigError('FORGE_API_URL must not contain credentials.');
  }
  if (url.search !== '' || url.hash !== '') {
    throw new ConfigError('FORGE_API_URL must not contain a query string or fragment.');
  }
  const host = url.hostname.toLowerCase();
  const isLoopback = LOOPBACK_HOSTS.has(host);
  const isHttps = url.protocol === 'https:';
  const isLocalHttp = url.protocol === 'http:' && isLoopback;
  if (!isHttps && !isLocalHttp) {
    throw new ConfigError(`FORGE_API_URL must use https:// (got "${value}").`);
  }
  if (!isLoopback && (!ALLOWED_REMOTE_HOSTS.has(host) || url.port !== '') && !allowCustom) {
    throw new ConfigError(
      `FORGE_API_URL host "${url.host}" is not forge.laravel.com. Set FORGE_ALLOW_CUSTOM_API_URL=true only if you intentionally use a custom Forge API proxy.`,
    );
  }
  return `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
}

function parseMaxWritesPerMinute(raw: string | undefined): number {
  if (raw === undefined || raw.trim() === '') return 30;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 0) {
    throw new ConfigError(`FORGE_MAX_WRITES_PER_MINUTE has the value "${raw}". Use a non-negative whole number (0 disables).`);
  }
  return parsed;
}

function parseIdAllowlist(raw: string | undefined, name: string): Set<number> | undefined {
  if (raw === undefined || raw.trim() === '') return undefined;
  const ids = new Set<number>();
  for (const part of raw.split(',')) {
    const trimmed = part.trim();
    if (trimmed === '') continue;
    if (!/^\d+$/.test(trimmed) || Number(trimmed) <= 0) {
      throw new ConfigError(`${name} entry "${trimmed}" must be a positive whole number ID.`);
    }
    ids.add(Number(trimmed));
  }
  return ids.size > 0 ? ids : undefined;
}

export function loadConfig(env: NodeJS.ProcessEnv, version: string): Config {
  const toolset = (env.FORGE_TOOLS ?? 'curated').trim().toLowerCase();
  if (toolset !== 'curated' && toolset !== 'all') {
    throw new ConfigError(`FORGE_TOOLS has the value "${env.FORGE_TOOLS}". Use curated or all.`);
  }
  const accessLevel = parseLevel(env.FORGE_ACCESS_LEVEL ?? 'read-only', 'FORGE_ACCESS_LEVEL');
  if (accessLevel === 'none') {
    throw new ConfigError('FORGE_ACCESS_LEVEL cannot be "none". Use FORGE_ORG_ACCESS to hide individual organizations.');
  }

  const orgAccess = new Map<string, AccessLevel>();
  for (const entry of (env.FORGE_ORG_ACCESS ?? '').split(',')) {
    if (entry.trim() === '') continue;
    const separator = entry.indexOf('=');
    const slug = separator > 0 ? entry.slice(0, separator).trim().toLowerCase() : '';
    if (separator < 1 || slug === '') {
      throw new ConfigError(`FORGE_ORG_ACCESS entry "${entry.trim()}" is not in the form slug=level.`);
    }
    orgAccess.set(slug, parseLevel(entry.slice(separator + 1), `FORGE_ORG_ACCESS for "${slug}"`));
  }

  const apiUrl = parseApiUrl(env.FORGE_API_URL, parseBool(env.FORGE_ALLOW_CUSTOM_API_URL));
  const maxWritesPerMinute = parseMaxWritesPerMinute(env.FORGE_MAX_WRITES_PER_MINUTE);
  const allowedServers = parseIdAllowlist(env.FORGE_ALLOWED_SERVERS, 'FORGE_ALLOWED_SERVERS');
  const allowedSites = parseIdAllowlist(env.FORGE_ALLOWED_SITES, 'FORGE_ALLOWED_SITES');
  const auditLog = env.FORGE_AUDIT_LOG?.trim() || undefined;
  let highest: AccessLevel = accessLevel;
  for (const level of orgAccess.values()) {
    if (ACCESS_RANK[level] > ACCESS_RANK[highest]) highest = level;
  }
  const allowCommandsRaw = env.FORGE_ALLOW_COMMANDS?.trim();
  const allowCommands = allowCommandsRaw !== undefined && allowCommandsRaw !== '' ? parseBool(allowCommandsRaw) : highest === 'full';
  const poll = Number(env.FORGE_POLL_INTERVAL_MS);
  const timeout = Number(env.FORGE_REQUEST_TIMEOUT_MS);

  return {
    token: env.FORGE_API_TOKEN?.trim() || undefined,
    tokenCommand: env.FORGE_API_TOKEN_COMMAND?.trim() || undefined,
    apiUrl,
    defaultOrg: env.FORGE_ORG?.trim() || undefined,
    accessLevel,
    orgAccess,
    revealSecrets: parseBool(env.FORGE_REVEAL_SECRETS),
    allowCommands,
    allowedServers,
    allowedSites,
    auditLog,
    taintGuard: parseBool(env.FORGE_TAINT_GUARD),
    toolset,
    maxWritesPerMinute,
    pollIntervalMs: Number.isFinite(poll) && poll > 0 ? poll : undefined,
    requestTimeoutMs: Number.isFinite(timeout) && timeout > 0 ? timeout : 30_000,
    userAgent: `forge-mcp/${version}`,
  };
}

export function accessForOrg(config: Config, org: string | undefined): AccessLevel {
  if (org !== undefined) {
    const override = config.orgAccess.get(org.toLowerCase());
    if (override !== undefined) return override;
  }
  return config.accessLevel;
}

/** The highest level any organization can reach; tools above it are never offered. */
export function maxAccess(config: Config): AccessLevel {
  let highest: AccessLevel = config.accessLevel;
  for (const level of config.orgAccess.values()) {
    if (ACCESS_RANK[level] > ACCESS_RANK[highest]) highest = level;
  }
  return highest;
}

export function hasHiddenOrgs(config: Config): boolean {
  return [...config.orgAccess.values()].includes('none');
}
