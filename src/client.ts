import type { Config } from './config.js';
import { sanitizeUntrustedText } from './format.js';
import { TokenError, TokenProvider, type ResolvedToken, type TokenSource } from './token.js';

export interface RateLimit {
  limit: number | undefined;
  remaining: number | undefined;
  resetAt: number | undefined;
}

export interface ForgeResponse {
  status: number;
  data: unknown;
}

export interface RequestOptions {
  query?: Record<string, string>;
  body?: unknown;
}

export class ForgeApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly fieldErrors?: Record<string, string[]>,
  ) {
    super(message);
    this.name = 'ForgeApiError';
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const MAX_RATE_LIMIT_WAIT_MS = 20_000;
export const MAX_RESPONSE_BYTES = 10 * 1024 * 1024;

function redactToken(text: string, token: string): string {
  if (!token) return text;
  return text.split(token).join('[redacted]');
}

async function readResponseText(response: Response, maxBytes: number): Promise<string> {
  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) {
    await response.body?.cancel();
    throw new ForgeApiError(0, `Forge returned a response larger than ${Math.round(maxBytes / (1024 * 1024))} MB.`);
  }
  if (!response.body) {
    const text = await response.text();
    if (Buffer.byteLength(text, 'utf8') > maxBytes) {
      throw new ForgeApiError(0, `Forge returned a response larger than ${Math.round(maxBytes / (1024 * 1024))} MB.`);
    }
    return text;
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new ForgeApiError(0, `Forge returned a response larger than ${Math.round(maxBytes / (1024 * 1024))} MB.`);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, total).toString('utf8');
}

export class ForgeClient {
  readonly rateLimit: RateLimit = { limit: undefined, remaining: undefined, resetAt: undefined };
  onTokenInvalidated: (() => void) | undefined;

  constructor(
    private readonly config: Config,
    private readonly tokens: TokenProvider = new TokenProvider(config),
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly maxResponseBytes: number = MAX_RESPONSE_BYTES,
  ) {}

  async request(method: string, path: string, options: RequestOptions = {}): Promise<ForgeResponse> {
    if (!path.startsWith('/')) {
      throw new ForgeApiError(0, `Refused to request non-relative path "${path}".`);
    }
    const baseUrl = new URL(this.config.apiUrl);
    const url = new URL(this.config.apiUrl + path);
    const basePath = baseUrl.pathname.replace(/\/+$/, '');
    if (url.origin !== baseUrl.origin || (basePath !== '' && url.pathname !== basePath && !url.pathname.startsWith(`${basePath}/`))) {
      throw new ForgeApiError(0, 'Refused to send the Forge API token outside the configured Forge API base URL.');
    }
    if (url.search !== '' || url.hash !== '') {
      throw new ForgeApiError(0, 'Refused to request a path containing a query string or fragment.');
    }
    for (const [key, value] of Object.entries(options.query ?? {})) url.searchParams.set(key, value);

    let auth = await this.authorize();
    let rereadToken = false;

    let attempt = 0;
    for (;;) {
      attempt += 1;
      await this.waitForBudget();

      let response: Response;
      try {
        response = await this.fetchImpl(url, {
          method,
          redirect: 'error',
          headers: {
            Authorization: `Bearer ${auth.token}`,
            Accept: 'application/json',
            ...(options.body === undefined ? {} : { 'Content-Type': 'application/json' }),
            'User-Agent': this.config.userAgent,
          },
          body: options.body === undefined ? undefined : JSON.stringify(options.body),
          signal: AbortSignal.timeout(this.config.requestTimeoutMs),
        });
      } catch (error) {
        // Only reads are safe to repeat: a write may have reached Forge before the connection failed.
        if (method === 'GET' && attempt < 2) continue;
        const reason = redactToken(error instanceof Error ? error.message : String(error), auth.token);
        throw new ForgeApiError(0, `Could not reach the Forge API (${reason}).`);
      }

      this.recordRateLimit(response);

      if (response.status === 401) {
        // The token may have been replaced since it was read: a new `login`, a rotated secret.
        // Forge turned this request away before acting on it, so sending it again is safe.
        this.tokens.forget();
        this.onTokenInvalidated?.();
        if (!rereadToken) {
          rereadToken = true;
          const current = await this.authorize();
          if (current.token !== auth.token) {
            auth = current;
            attempt -= 1;
            continue;
          }
        }
      }

      if (response.status === 429) {
        const waitMs = this.retryDelay(response);
        if (attempt < 3 && waitMs <= MAX_RATE_LIMIT_WAIT_MS) {
          await sleep(waitMs);
          continue;
        }
        throw new ForgeApiError(
          429,
          `Forge rate limit reached (60 requests per minute by default). It resets in about ${Math.ceil(waitMs / 1000)} seconds.`,
        );
      }

      const text = await readResponseText(response, this.maxResponseBytes);
      let data: unknown = null;
      if (text !== '') {
        try {
          data = JSON.parse(text);
        } catch {
          data = text;
        }
      }

      if (!response.ok) throw this.toError(response.status, data, auth.source, auth.token);
      return { status: response.status, data };
    }
  }

  private async authorize(): Promise<ResolvedToken> {
    let found: ResolvedToken | undefined;
    try {
      found = await this.tokens.get();
    } catch (error) {
      if (error instanceof TokenError) throw new ForgeApiError(401, error.message);
      throw error;
    }
    if (!found) throw new ForgeApiError(401, this.tokens.missingMessage());
    return found;
  }

  private async waitForBudget(): Promise<void> {
    const { remaining, resetAt } = this.rateLimit;
    if (remaining === undefined || remaining > 0 || resetAt === undefined) return;
    const waitMs = resetAt * 1000 - Date.now();
    if (waitMs > 0 && waitMs <= MAX_RATE_LIMIT_WAIT_MS) await sleep(waitMs + 250);
  }

  private recordRateLimit(response: Response): void {
    const read = (name: string) => {
      const value = response.headers.get(name);
      const parsed = value === null ? NaN : Number(value);
      return Number.isFinite(parsed) ? parsed : undefined;
    };
    const limit = read('x-ratelimit-limit');
    const remaining = read('x-ratelimit-remaining');
    const reset = read('x-ratelimit-reset');
    if (limit !== undefined) this.rateLimit.limit = limit;
    if (remaining !== undefined) this.rateLimit.remaining = remaining;
    if (reset !== undefined) this.rateLimit.resetAt = reset;
  }

  private retryDelay(response: Response): number {
    const retryAfter = Number(response.headers.get('retry-after'));
    if (Number.isFinite(retryAfter) && retryAfter > 0) return retryAfter * 1000;
    if (this.rateLimit.resetAt !== undefined) {
      const untilReset = this.rateLimit.resetAt * 1000 - Date.now();
      if (untilReset > 0) return untilReset + 250;
    }
    return 5000;
  }

  private toError(status: number, data: unknown, source: TokenSource, token: string): ForgeApiError {
    const body = (typeof data === 'object' && data !== null ? data : {}) as {
      message?: unknown;
      errors?: unknown;
    };
    const detail = typeof body.message === 'string' ? body.message : typeof data === 'string' ? data.slice(0, 500) : '';
    const fieldErrors =
      typeof body.errors === 'object' && body.errors !== null ? (body.errors as Record<string, string[]>) : undefined;

    const explanations: Record<number, string> = {
      401: this.tokens.rejectedMessage(source),
      403: 'Forge refused this action. The API token or your role in the organization lacks the permission it needs.',
      404: 'Forge could not find that resource. Check the organization slug and the IDs.',
      422: 'Forge rejected the input.',
    };
    const lead = explanations[status] ?? `Forge returned HTTP ${status}.`;
    const fields = fieldErrors
      ? Object.entries(fieldErrors)
          .map(([field, messages]) => `${field}: ${[messages].flat().join(' ')}`)
          .join(' | ')
      : '';
    const parts = [lead];
    // Laravel's 422 message only restates the first field error, so the field list replaces it.
    if (detail && !(status === 422 && fields)) parts.push(detail);
    if (fields) parts.push(fields);
    const cleaned = sanitizeUntrustedText(redactToken(parts.join(' '), token)).text.slice(0, 2000);
    return new ForgeApiError(status, cleaned, fieldErrors);
  }
}
