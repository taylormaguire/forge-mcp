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
  /** From FORGE_TOOLS: "curated" offers the hand-picked tools; "all" adds one tool per remaining API operation. */
  toolset: 'curated' | 'all';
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

function parseApiUrl(raw: string | undefined): string {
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
  const isHttps = url.protocol === 'https:';
  const isLocalHttp = url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname.toLowerCase());
  if (!isHttps && !isLocalHttp) {
    throw new ConfigError(`FORGE_API_URL must use https:// (got "${value}").`);
  }
  return `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
}

export function loadConfig(env: NodeJS.ProcessEnv, version: string): Config {
  const toolset = (env.FORGE_TOOLS ?? 'curated').trim().toLowerCase();
  if (toolset !== 'curated' && toolset !== 'all') {
    throw new ConfigError(`FORGE_TOOLS has the value "${env.FORGE_TOOLS}". Use curated or all.`);
  }
  const accessLevel = parseLevel(env.FORGE_ACCESS_LEVEL ?? 'read-write', 'FORGE_ACCESS_LEVEL');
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

  const apiUrl = parseApiUrl(env.FORGE_API_URL);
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
    toolset,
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
