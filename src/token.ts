// Finds the Forge API token. In order: the FORGE_API_TOKEN environment variable, the output of
// FORGE_API_TOKEN_COMMAND, then the token saved in the system keychain by `forge-mcp login`.
import { resolve } from 'node:path';
import type { Config } from './config.js';
import { sanitizeUntrustedText } from './format.js';
import { runProcess, SecretStoreError, systemSecretStore, type Runner, type SecretStore } from './secret-store.js';

export type TokenSource = 'environment' | 'command' | 'keychain';

export interface ResolvedToken {
  token: string;
  source: TokenSource;
}

/** A token source is configured but could not produce a usable token. */
export class TokenError extends Error {}

const PACKAGE = '@taylormaguire/forge-mcp';
const TOKEN_PAGE = 'https://forge.laravel.com/profile/api';

const MAX_TOKEN_LENGTH = 4096;

/** Says what is wrong with a value offered as a token, or undefined when it looks usable. */
export function tokenProblem(value: string): string | undefined {
  if (value === '') return 'No token was given.';
  if (value.length > MAX_TOKEN_LENGTH) {
    return 'That value is too long to be a Forge API token.';
  }
  // The token travels in an HTTP header, so anything else means a bad paste.
  if (!/^[\x21-\x7e]+$/.test(value)) {
    return 'That does not look like a Forge API token: it contains spaces, line breaks or other characters a token cannot have.';
  }
  return undefined;
}

function shellQuote(value: string): string {
  if (/^[A-Za-z0-9_./:@+,-]+$/.test(value)) return value;
  return `'${value.replace(/'/g, "'\\''")}'`;
}

/** The command that runs `login` for however this copy of the server was started. */
export function loginCommand(): string {
  const script = process.argv[1] ?? '';
  if (script === '' || /[\\/](_npx|node_modules)[\\/]/.test(script)) return `npx -y ${PACKAGE} login`;
  const path = resolve(script);
  return `node ${shellQuote(path)} login`;
}

export class TokenProvider {
  private cached: ResolvedToken | undefined;
  private pending: Promise<ResolvedToken | undefined> | undefined;

  constructor(
    private readonly config: Pick<Config, 'token' | 'tokenCommand' | 'apiUrl'>,
    private readonly store: SecretStore | undefined = systemSecretStore(),
    private readonly run: Runner = runProcess,
  ) {}

  /**
   * The token to use, or undefined when none is set up anywhere. A found token is remembered;
   * a missing one is looked for again on the next call, so `login` takes effect without a restart.
   */
  async get(): Promise<ResolvedToken | undefined> {
    if (this.cached) return this.cached;
    // Calls that arrive together share one lookup, so a password manager asks for approval once.
    this.pending ??= this.find().then(
      (found) => {
        this.cached = found;
        this.pending = undefined;
        return found;
      },
      (error) => {
        this.pending = undefined;
        throw error;
      },
    );
    return this.pending;
  }

  /** Drops the remembered token so the next call reads it again, for when Forge has rejected it. */
  forget(): void {
    this.cached = undefined;
  }

  describe(source: TokenSource): string {
    if (source === 'environment') return 'the FORGE_API_TOKEN environment variable';
    if (source === 'command') return 'FORGE_API_TOKEN_COMMAND';
    return this.store?.name ?? 'the system keychain';
  }

  missingMessage(): string {
    const elsewhere =
      'FORGE_API_TOKEN_COMMAND (a command that prints the token, such as a password manager CLI) or FORGE_API_TOKEN can be set in this MCP server\'s environment';
    if (!this.store) return `No Forge API token is set up. Tokens are created at ${TOKEN_PAGE}. ${elsewhere}.`;
    return [
      `No Forge API token is set up. The user needs to create one at ${TOKEN_PAGE} and run \`${loginCommand()}\` in their own terminal, which saves it in ${this.store.name}.`,
      'This server picks it up on the next call, without a restart. Do not ask the user to paste the token into the conversation.',
      `Alternatively, ${elsewhere}.`,
    ].join(' ');
  }

  rejectedMessage(source: TokenSource): string {
    const lead = `Forge rejected the API token from ${this.describe(source)}. Check that it is current and has not expired.`;
    return source === 'keychain' ? `${lead} The user can replace it by running \`${loginCommand()}\` in their own terminal.` : lead;
  }

  private async find(): Promise<ResolvedToken | undefined> {
    const found = await this.read();
    if (found) {
      const problem = tokenProblem(found.token);
      if (problem) {
        throw new TokenError(`The value from ${this.describe(found.source)} cannot be used. ${problem}`);
      }
    }
    return found;
  }

  private async read(): Promise<ResolvedToken | undefined> {
    if (this.config.token) return { token: this.config.token, source: 'environment' };
    if (this.config.tokenCommand) return { token: await this.fromCommand(this.config.tokenCommand), source: 'command' };
    if (!this.store) return undefined;
    try {
      // Saved tokens are filed under the API address they were saved for, so a configuration that
      // points FORGE_API_URL somewhere else cannot be handed the token for the real Forge.
      const token = await this.store.get(this.config.apiUrl);
      return token === undefined ? undefined : { token, source: 'keychain' };
    } catch (error) {
      if (error instanceof SecretStoreError) throw new TokenError(error.message);
      throw error;
    }
  }

  private async fromCommand(command: string): Promise<string> {
    const result = await this.run(command, [], { shell: true });
    if (result.code !== 0) {
      const reason = result.code === null ? result.stderr.trim() || 'it could not be run' : `exit code ${result.code}`;
      // Only stderr is quoted. stdout is where the token would be.
      const rawSaid = result.code === null ? '' : (result.stderr.trim().split('\n')[0] ?? '').slice(0, 200);
      const said = sanitizeUntrustedText(rawSaid).text;
      throw new TokenError(`FORGE_API_TOKEN_COMMAND failed (${reason})${said ? `: ${said}` : '.'}`);
    }
    const token = result.stdout.split('\n').map((line) => line.trim()).find((line) => line !== '');
    if (!token) throw new TokenError('FORGE_API_TOKEN_COMMAND ran but printed nothing. It must print the Forge API token.');
    return token;
  }
}
