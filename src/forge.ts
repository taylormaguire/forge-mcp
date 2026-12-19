import { ForgeApiError, ForgeClient } from './client.js';
import { ACCESS_RANK, accessForOrg, hasHiddenOrgs, type AccessLevel, type Config } from './config.js';
import { MASK, shapeResponse } from './format.js';
import { requiredAccess, type Operation, type Registry } from './registry.js';

export class ToolError extends Error {}

export interface ExecuteInput {
  path?: Record<string, unknown>;
  query?: Record<string, unknown>;
  body?: Record<string, unknown>;
  confirm?: boolean;
  reveal?: boolean;
  maxLines?: number;
}

export interface Organization {
  slug: string;
  name: string;
}

export const DEFAULT_MAX_LINES = 200;

export class Forge {
  // Promises, so calls made at the same time share one lookup. A failed lookup is dropped and tried again.
  private organizations: Promise<Organization[]> | undefined;
  private readonly siteServers = new Map<string, Promise<number>>();

  constructor(
    readonly config: Config,
    readonly registry: Registry,
    readonly client: ForgeClient,
  ) {}

  /** Lists the organizations the token can reach, minus any hidden with FORGE_ORG_ACCESS. */
  async listOrganizations(): Promise<Organization[]> {
    return (await this.allOrganizations()).filter((org) => accessForOrg(this.config, org.slug) !== 'none');
  }

  private allOrganizations(): Promise<Organization[]> {
    if (!this.organizations) {
      this.organizations = this.fetchOrganizations();
      this.organizations.catch(() => (this.organizations = undefined));
    }
    return this.organizations;
  }

  private async fetchOrganizations(): Promise<Organization[]> {
    const found: Organization[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 10; page += 1) {
      const query: Record<string, string> = { 'page[size]': '100' };
      if (cursor) query['page[cursor]'] = cursor;
      const { data } = await this.client.request('GET', '/orgs', { query });
      const body = data as { data?: { attributes?: { slug?: string; name?: string } }[]; meta?: { next_cursor?: string | null } };
      for (const item of body.data ?? []) {
        const slug = item.attributes?.slug;
        if (slug) found.push({ slug, name: item.attributes?.name ?? slug });
      }
      cursor = body.meta?.next_cursor ?? undefined;
      if (!cursor) break;
    }
    return found;
  }

  async resolveOrganization(requested: unknown): Promise<string> {
    const named = typeof requested === 'string' && requested.trim() !== '' ? requested.trim() : this.config.defaultOrg;
    if (named !== undefined) {
      // Only a slug the token lists is used, spelled as Forge spells it. Forge may match slugs loosely,
      // for example ignoring case, so "ACME" must not slip past FORGE_ORG_ACCESS=acme=none.
      const all = await this.allOrganizations();
      const org = all.find((o) => o.slug === named) ?? all.find((o) => o.slug.toLowerCase() === named.toLowerCase());
      if (!org || accessForOrg(this.config, org.slug) === 'none') {
        if (org) throw new ToolError(`The organization "${org.slug}" is hidden from this connection by FORGE_ORG_ACCESS.`);
        const visible = (await this.listOrganizations()).map((o) => o.slug);
        throw new ToolError(`This token cannot reach an organization called "${named}". It can reach: ${visible.join(', ') || 'none'}.`);
      }
      return org.slug;
    }
    const orgs = await this.listOrganizations();
    if (orgs.length === 1 && orgs[0]) return orgs[0].slug;
    if (orgs.length === 0) throw new ToolError('This Forge token has no organizations it can use.');
    throw new ToolError(
      `This token can reach several organizations (${orgs.map((o) => o.slug).join(', ')}). Pass "organization", or set FORGE_ORG to choose a default.`,
    );
  }

  /** Finds the server a site lives on, so site tools only need the site ID. */
  resolveServerForSite(org: string, siteId: number): Promise<number> {
    const cacheKey = `${org}/${siteId}`;
    let server = this.siteServers.get(cacheKey);
    if (!server) {
      server = this.lookUpServerForSite(org, siteId);
      this.siteServers.set(cacheKey, server);
      server.catch(() => this.siteServers.delete(cacheKey));
    }
    return server;
  }

  private async lookUpServerForSite(org: string, siteId: number): Promise<number> {
    const remember = (serverId: unknown): number | undefined => {
      const id = Number(serverId);
      return Number.isInteger(id) && id > 0 ? id : undefined;
    };
    const fromResource = (resource: unknown): number | undefined => {
      const site = resource as {
        attributes?: { server_id?: unknown };
        relationships?: { server?: { data?: { id?: unknown } } };
        links?: { self?: { href?: string } | string };
      };
      const self = typeof site?.links?.self === 'string' ? site.links.self : site?.links?.self?.href;
      const fromLink = self ? /\/servers\/(\d+)\//.exec(self)?.[1] : undefined;
      return remember(site?.relationships?.server?.data?.id ?? site?.attributes?.server_id ?? fromLink);
    };

    const shown = await this.client.request('GET', `/orgs/${encodeURIComponent(org)}/sites/${siteId}`);
    const shownBody = shown.data as { data?: unknown; included?: { type?: unknown; id?: unknown }[] };
    const direct =
      fromResource(shownBody?.data) ?? remember(shownBody?.included?.find((item) => item.type === 'servers')?.id);
    if (direct !== undefined) return direct;

    // The single-site response did not name its server, so look the site up in the organization-wide list.
    let cursor: string | undefined;
    for (let page = 0; page < 5; page += 1) {
      const query: Record<string, string> = { 'page[size]': '100', include: 'server' };
      if (cursor) query['page[cursor]'] = cursor;
      const { data } = await this.client.request('GET', `/orgs/${encodeURIComponent(org)}/sites`, { query });
      const body = data as { data?: { id?: unknown }[]; meta?: { next_cursor?: string | null } };
      const match = (body.data ?? []).find((item) => Number(item.id) === siteId);
      if (match) {
        const found = fromResource(match);
        if (found !== undefined) return found;
        break;
      }
      cursor = body.meta?.next_cursor ?? undefined;
      if (!cursor) break;
    }
    throw new ToolError(`Could not work out which server site ${siteId} is on. Pass "server_id" as well.`);
  }

  /** Throws unless the access level configured for the organization allows the operation. */
  assertAllowed(op: Operation, org: string | undefined, confirm: boolean | undefined): void {
    let granted: AccessLevel = accessForOrg(this.config, org);
    const needed = requiredAccess(op);
    if (org === undefined && op.method !== 'GET') {
      // A write that names no organization could land in any of them, so the strictest level applies.
      for (const level of this.config.orgAccess.values()) {
        if (level !== 'none' && ACCESS_RANK[level] < ACCESS_RANK[granted]) granted = level;
      }
    }
    if (granted === 'none') {
      throw new ToolError(`The organization "${org}" is hidden from this connection by FORGE_ORG_ACCESS.`);
    }
    if (ACCESS_RANK[granted] < ACCESS_RANK[needed]) {
      const scope = org && this.config.orgAccess.has(org.toLowerCase()) ? `FORGE_ORG_ACCESS for "${org}"` : 'FORGE_ACCESS_LEVEL';
      throw new ToolError(
        `"${op.summary}" needs ${needed} access, but this connection has ${granted} access${org ? ` to "${org}"` : ''}. ` +
          `Do not try another route to the same change. If the user wants it, they can raise ${scope} to ${needed} in the MCP server configuration.`,
      );
    }
    if (needed === 'full' && confirm !== true) {
      throw new ToolError(
        `"${op.summary}" cannot be undone. Tell the user exactly what will be removed or overwritten, and call again with confirm: true only after they agree.`,
      );
    }
    if (!org && op.id === 'sites.index' && hasHiddenOrgs(this.config)) {
      throw new ToolError('Listing sites across all organizations is off because FORGE_ORG_ACCESS hides at least one of them. List sites per organization.');
    }
  }

  /** Runs one Forge API operation and returns the raw response body. */
  async executeRaw(op: Operation, input: ExecuteInput): Promise<{ status: number; data: unknown; org: string | undefined }> {
    const pathValues: Record<string, unknown> = { ...(input.path ?? {}) };
    const names = op.pathParams.map((p) => p.name);

    let org: string | undefined;
    if (names.includes('organization')) {
      org = await this.resolveOrganization(pathValues.organization);
      pathValues.organization = org;
    }
    this.assertAllowed(op, org, input.confirm);

    if (org && names.includes('server') && names.includes('site') && pathValues.server === undefined && pathValues.site !== undefined) {
      pathValues.server = await this.resolveServerForSite(org, Number(pathValues.site));
    }

    const path = op.path.replace(/\{(\w+)\}/g, (_, name: string) => {
      const value = pathValues[name];
      if (value === undefined || value === null || value === '') {
        throw new ToolError(`Missing "${name}" for ${op.method} ${op.path}.`);
      }
      const text = String(value);
      // A "." or ".." segment would be resolved away, turning the request into one on a different
      // resource, such as a firewall rule deletion into a server deletion.
      const integer = op.pathParams.find((p) => p.name === name)?.type === 'integer';
      if (integer ? !/^\d+$/.test(text) : text === '.' || text === '..') {
        throw new ToolError(`"${name}" must be ${integer ? 'a whole number ID' : 'a name or ID'}, not "${text}".`);
      }
      return encodeURIComponent(text);
    });

    const query: Record<string, string> = {};
    for (const [key, value] of Object.entries(input.query ?? {})) {
      if (value === undefined || value === null || value === '') continue;
      query[key] = Array.isArray(value) ? value.join(',') : String(value);
    }

    let body: Record<string, unknown> | undefined;
    if (op.method !== 'GET' && input.body && Object.keys(input.body).length > 0) {
      body = input.body;
      if (op.body?.contentType !== undefined && op.body.contentType !== 'application/json') {
        throw new ToolError(`"${op.summary}" takes a ${op.body.contentType} upload, which this server does not send. Use the Forge dashboard for it.`);
      }
      if (JSON.stringify(body).includes(MASK)) {
        throw new ToolError(
          `The input contains the placeholder ${MASK}, which stands in for a hidden secret. Sending it would overwrite the real value. ` +
            'To change .env values without reading secrets, use set_environment_variables.',
        );
      }
    }

    const response = await this.client.request(op.method, path, { query, body });
    return { ...response, org };
  }

  /** Runs one operation and returns a compact, secret-masked result. */
  async execute(opId: string, input: ExecuteInput = {}): Promise<unknown> {
    const op = this.registry.get(opId);
    const { data, status } = await this.executeRaw(op, input);
    const masked = { count: 0 };
    const shaped = shapeResponse(data, {
      revealFields: this.config.revealSecrets,
      revealEnv: input.reveal === true && this.config.revealSecrets,
      maxLines: input.maxLines ?? DEFAULT_MAX_LINES,
      masked,
    });
    if (typeof shaped !== 'object' || shaped === null || Array.isArray(shaped)) return shaped;

    const result = { ...(shaped as Record<string, unknown>) };
    if (op.mode === 'async' && op.method !== 'GET') {
      result.accepted = `Forge accepted this (HTTP ${status}) and applies it in the background. Read the resource again to see when it settles.`;
    }
    // A write may return credentials only once, so say plainly when one was hidden.
    if (masked.count > 0 && op.method !== 'GET') {
      result.hidden = `Forge returned ${masked.count} credential value(s) that this connection hides. If the user needs them, they can find or reset them in the Forge dashboard, or set FORGE_REVEAL_SECRETS=true before repeating this kind of action.`;
    }
    return result;
  }

  /** Like execute, but returns an error note instead of throwing. For gathering several things at once. */
  async tryExecute(opId: string, input: ExecuteInput = {}): Promise<unknown> {
    try {
      return await this.execute(opId, input);
    } catch (error) {
      if (error instanceof ForgeApiError || error instanceof ToolError) return { unavailable: error.message };
      throw error;
    }
  }

  assertRevealAllowed(reveal: unknown): void {
    if (reveal === true && !this.config.revealSecrets) {
      throw new ToolError(
        'Secret values are hidden on this connection. The user can set FORGE_REVEAL_SECRETS=true in the MCP server configuration to allow reveal. ' +
          'To change .env values without reading them, use set_environment_variables.',
      );
    }
  }
}
