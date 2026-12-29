// The commands a person runs in a terminal: login, logout and status. Everything else in this
// package is the MCP server, which is started by a client and never sees a terminal.
import { ForgeApiError, ForgeClient } from './client.js';
import type { Config } from './config.js';
import { sanitizeUntrustedText } from './format.js';
import { SecretStoreError, systemSecretStore, type SecretStore } from './secret-store.js';
import { TokenError, TokenProvider, loginCommand, tokenProblem } from './token.js';

export const COMMANDS = ['login', 'logout', 'status'] as const;
export type Command = (typeof COMMANDS)[number];

export interface CliOptions {
  /** `null` stands for a machine with no supported secret store. */
  store?: SecretStore | null;
  readToken?: () => Promise<string>;
  out?: (line: string) => void;
  err?: (line: string) => void;
}

const UNSUPPORTED =
  'Saving the token in the system keychain is supported on macOS and Linux. On this system, set FORGE_API_TOKEN_COMMAND to a command that prints the token, such as your password manager\'s command-line tool.';

/** Reads a line from the terminal without showing it. */
function readHidden(prompt: string): Promise<string> {
  return new Promise((resolve) => {
    const { stdin } = process;
    let value = '';
    const done = (finish: () => void) => {
      stdin.off('data', onData);
      stdin.setRawMode(false);
      stdin.pause();
      process.stderr.write('\n');
      finish();
    };
    const onData = (chunk: string) => {
      // Some terminals wrap pasted text in these markers.
      for (const char of chunk.replace(/\x1b\[20[01]~/g, '')) {
        if (char === '\r' || char === '\n' || char === '\x04') return done(() => resolve(value));
        if (char === '\x03') return done(() => process.exit(130));
        if (char === '\x7f' || char === '\b') value = value.slice(0, -1);
        else if (char >= ' ') value += char;
      }
    };
    process.stderr.write(prompt);
    stdin.setRawMode(true);
    stdin.setEncoding('utf8');
    stdin.resume();
    stdin.on('data', onData);
  });
}

const MAX_STDIN_TOKEN_BYTES = 16 * 1024;

// The token is never taken as a command-line argument: that would leave it in the shell history
// and show it in the process list.
async function readTokenFromStdin(): Promise<string> {
  if (process.stdin.isTTY) return readHidden('Paste your Forge API token and press Enter (it will not be shown): ');
  let text = '';
  let bytes = 0;
  for await (const chunk of process.stdin.setEncoding('utf8')) {
    bytes += Buffer.byteLength(chunk, 'utf8');
    if (bytes > MAX_STDIN_TOKEN_BYTES) {
      throw new TokenError('Input is too large to be a Forge API token.');
    }
    text += chunk;
  }
  return text;
}

async function login(config: Config, store: SecretStore | null, options: Required<Pick<CliOptions, 'readToken' | 'out' | 'err'>>): Promise<number> {
  const { out, err } = options;
  if (!store) {
    err(UNSUPPORTED);
    return 1;
  }

  const token = (await options.readToken()).trim();
  const problem = tokenProblem(token);
  if (problem) {
    err(`${problem} Nothing was saved.`);
    return 1;
  }

  // Ask Forge about the token before keeping it, so a bad paste is caught here and not later by an agent.
  // Someone is waiting at a prompt, so this gives up sooner than a tool call would.
  const client = new ForgeClient(
    { ...config, requestTimeoutMs: Math.min(config.requestTimeoutMs, 10_000) },
    new TokenProvider({ token, tokenCommand: undefined, apiUrl: config.apiUrl }, undefined),
  );
  out('Checking the token with Forge...');
  try {
    const { data } = await client.request('GET', '/me');
    const rawName = (data as { data?: { attributes?: { name?: unknown } } } | null)?.data?.attributes?.name;
    const name = typeof rawName === 'string' ? sanitizeUntrustedText(rawName).text.replace(/[\x00-\x1f\x7f]/g, '').trim() : '';
    out(name !== '' ? `Forge accepted the token. It belongs to ${name}.` : 'Forge accepted the token.');
  } catch (error) {
    if (!(error instanceof ForgeApiError)) throw error;
    if (error.status === 401) {
      err('Forge rejected this token, so it was not saved. Check that all of it was copied and that it has not expired.');
      return 1;
    }
    out(`The token could not be checked with Forge and is being saved as it is. ${error.message}`);
  }

  await store.set(config.apiUrl, token);
  out(`Saved in ${store.name} for ${config.apiUrl}.`);
  if (config.token) {
    out('FORGE_API_TOKEN is also set in this shell. Where it is set, it is used instead of the saved token.');
  }
  out('The server uses the saved token whenever FORGE_API_TOKEN is not set. If your MCP client configuration sets that variable, remove it.');
  return 0;
}

async function logout(config: Config, store: SecretStore | null, { out, err }: Required<Pick<CliOptions, 'out' | 'err'>>): Promise<number> {
  if (!store) {
    err(UNSUPPORTED);
    return 1;
  }
  const removed = await store.delete(config.apiUrl);
  out(removed ? `Removed the token for ${config.apiUrl} from ${store.name}.` : `There was no token for ${config.apiUrl} in ${store.name}.`);
  if (removed) out('The token itself still works. Delete it at https://forge.laravel.com/profile/api if it should not.');
  return 0;
}

async function status(config: Config, store: SecretStore | null, { out, err }: Required<Pick<CliOptions, 'out' | 'err'>>): Promise<number> {
  const tokens = new TokenProvider(config, store ?? undefined);
  out(`Forge API: ${config.apiUrl}`);
  const found = await tokens.get();
  if (!found) {
    err(store ? `Token: none found. Run \`${loginCommand()}\` to save one in ${store.name}.` : `Token: none found. ${UNSUPPORTED}`);
    return 1;
  }
  out(`Token: from ${tokens.describe(found.source)}.`);
  if (found.source === 'environment' && store) {
    out(`That variable is usually kept as plain text in a configuration file. \`${loginCommand()}\` keeps the token in ${store.name} instead.`);
  }
  return 0;
}

export async function runCli(command: Command, config: Config, options: CliOptions = {}): Promise<number> {
  const store = options.store === undefined ? (systemSecretStore() ?? null) : options.store;
  const io = {
    readToken: options.readToken ?? readTokenFromStdin,
    out: options.out ?? ((line: string) => console.log(line)),
    err: options.err ?? ((line: string) => console.error(line)),
  };
  try {
    if (command === 'login') return await login(config, store, io);
    if (command === 'logout') return await logout(config, store, io);
    return await status(config, store, io);
  } catch (error) {
    if (error instanceof SecretStoreError || error instanceof TokenError) {
      io.err(error.message);
      return 1;
    }
    throw error;
  }
}
