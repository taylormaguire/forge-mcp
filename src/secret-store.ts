// Keeps the Forge API token in the operating system's own secret store, using the tools the
// system ships with: the macOS Keychain through `security`, the Linux Secret Service through
// `secret-tool`. No native module is involved, so nothing is compiled or downloaded for it.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';

export class SecretStoreError extends Error {}

export interface SecretStore {
  /** What to call this store when talking to a person, such as "the macOS Keychain". */
  readonly name: string;
  get(account: string): Promise<string | undefined>;
  set(account: string, secret: string): Promise<void>;
  /** Resolves to false when there was nothing to remove. */
  delete(account: string): Promise<boolean>;
}

export interface RunResult {
  /** Null when the program was killed, for example by the timeout. */
  code: number | null;
  stdout: string;
  stderr: string;
  /** The program is not installed. */
  missing: boolean;
}

export interface RunOptions {
  input?: string;
  shell?: boolean;
  timeoutMs?: number;
}

export type Runner = (file: string, args: string[], options?: RunOptions) => Promise<RunResult>;

export const SERVICE = 'forge-mcp';
const LABEL = 'Forge API token (forge-mcp)';
// A locked keychain or a password manager may be waiting for the user to approve.
const PROMPT_TIMEOUT_MS = 60_000;
const MAX_PROCESS_OUTPUT_BYTES = 64 * 1024;

function terminateChild(child: ReturnType<typeof spawn>, detached: boolean): void {
  const killGroup = (signal: NodeJS.Signals) => {
    try {
      if (detached && child.pid !== undefined) process.kill(-child.pid, signal);
      else child.kill(signal);
    } catch {
      // Process may already have exited.
    }
  };
  killGroup('SIGTERM');
  setTimeout(() => killGroup('SIGKILL'), 2000).unref();
}

export const runProcess: Runner = (file, args, options = {}) =>
  new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let settled = false;
    const finish = (result: RunResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };

    const detached = options.shell === true && process.platform !== 'win32';
    const childEnv = { ...process.env };
    delete childEnv.FORGE_API_TOKEN;
    if (options.shell !== true) delete childEnv.NODE_OPTIONS;
    const child = spawn(file, args, {
      shell: options.shell === true,
      detached,
      env: childEnv,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    const timer = setTimeout(() => {
      terminateChild(child, detached);
      finish({ code: null, stdout, stderr: 'timed out', missing: false });
    }, options.timeoutMs ?? PROMPT_TIMEOUT_MS);

    child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
      stdoutBytes += Buffer.byteLength(chunk);
      if (stdoutBytes > MAX_PROCESS_OUTPUT_BYTES) {
        terminateChild(child, detached);
        finish({ code: null, stdout: '', stderr: 'output exceeded 64 KB limit', missing: false });
        return;
      }
      stdout += chunk;
    });
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
      stderrBytes += Buffer.byteLength(chunk);
      if (stderrBytes > MAX_PROCESS_OUTPUT_BYTES) {
        terminateChild(child, detached);
        finish({ code: null, stdout: '', stderr: 'error output exceeded 64 KB limit', missing: false });
        return;
      }
      stderr += chunk;
    });
    child.on('error', (error: NodeJS.ErrnoException) => {
      finish({ code: null, stdout, stderr: error.message, missing: error.code === 'ENOENT' });
    });
    child.on('close', (code) => finish({ code, stdout, stderr, missing: false }));
    // A program that exits without reading its input must not take this process down with EPIPE.
    child.stdin.on('error', () => {});
    child.stdin.end(options.input ?? '');
  });

const firstLine = (text: string) => text.trim().split('\n')[0] ?? '';
const withoutFinalNewline = (text: string) => text.replace(/\r?\n$/, '');

// `security -i` reads commands from stdin, which keeps the token out of the process list, where
// command-line arguments are visible to every user on the machine. It reads at most 4095 bytes
// of a line and runs whatever is left as a second command, so longer lines are refused outright.
const SECURITY_LINE_LIMIT = 4000;
const SECURITY = '/usr/bin/security';
const SECURITY_NOT_FOUND = 44;

function securityQuote(value: string): string {
  if (!/^[\x20-\x7e]*$/.test(value)) {
    throw new SecretStoreError('Only printable ASCII characters can be stored in the macOS Keychain.');
  }
  return `"${value.replace(/[\\"]/g, '\\$&')}"`;
}

/** `keychain` names a keychain file to use instead of the user's default ones; the tests use it. */
export function macKeychain(run: Runner = runProcess, keychain?: string): SecretStore {
  const target = keychain ? [keychain] : [];
  const name = 'the macOS Keychain';

  const get = async (account: string): Promise<string | undefined> => {
    const result = await run(SECURITY, ['find-generic-password', '-s', SERVICE, '-a', account, '-w', ...target]);
    if (result.code === 0) return withoutFinalNewline(result.stdout) || undefined;
    if (result.code === SECURITY_NOT_FOUND) return undefined;
    throw new SecretStoreError(`Could not read ${name}: ${firstLine(result.stderr) || `exit code ${result.code}`}.`);
  };

  return {
    name,
    get,
    async set(account, secret) {
      const line = `${[
        'add-generic-password',
        '-U',
        '-s',
        securityQuote(SERVICE),
        '-a',
        securityQuote(account),
        '-l',
        securityQuote(LABEL),
        '-w',
        securityQuote(secret),
        ...target.map(securityQuote),
      ].join(' ')}\n`;
      if (Buffer.byteLength(line) > SECURITY_LINE_LIMIT) {
        throw new SecretStoreError(`This token is too long to store in ${name}.`);
      }
      const result = await run(SECURITY, ['-i'], { input: line });
      // The tool's own output is left out of these messages: on a failure it can repeat its input.
      if (result.code !== 0) {
        throw new SecretStoreError(`Could not write to ${name}${result.code === null ? '' : ` (exit code ${result.code})`}.`);
      }
      if ((await get(account)) !== secret) {
        throw new SecretStoreError(`${name} did not return the token that was just saved, so it cannot be relied on.`);
      }
    },
    async delete(account) {
      const result = await run(SECURITY, ['delete-generic-password', '-s', SERVICE, '-a', account, ...target]);
      if (result.code === 0) return true;
      if (result.code === SECURITY_NOT_FOUND) return false;
      throw new SecretStoreError(`Could not remove the token from ${name}: ${firstLine(result.stderr) || `exit code ${result.code}`}.`);
    },
  };
}

const SECRET_TOOL_MISSING =
  'secret-tool is not installed. Install it (the package is libsecret-tools on Debian and Ubuntu, libsecret on Fedora and Arch), or set FORGE_API_TOKEN_COMMAND to read the token from your password manager.';

// Use a fixed system path so a writable directory earlier in PATH cannot intercept the token on stdin.
const SECRET_TOOL_PATHS = ['/usr/bin/secret-tool', '/bin/secret-tool'];
const resolveSecretTool = () => SECRET_TOOL_PATHS.find((candidate) => existsSync(candidate)) ?? SECRET_TOOL_PATHS[0]!;

export function linuxSecretService(run: Runner = runProcess, binary: string = resolveSecretTool()): SecretStore {
  const name = 'the system keyring';
  const attributes = (account: string) => ['--', 'service', SERVICE, 'account', account];

  const get = async (account: string): Promise<string | undefined> => {
    const result = await run(binary, ['lookup', ...attributes(account)]);
    // A machine without secret-tool simply has no saved token; `set` is where that is reported.
    if (result.missing) return undefined;
    if (result.code === 0) return withoutFinalNewline(result.stdout) || undefined;
    // secret-tool exits with 1 and says nothing when there is no matching entry.
    if (result.stderr.trim() === '') return undefined;
    throw new SecretStoreError(`Could not read ${name}: ${firstLine(result.stderr)}.`);
  };

  return {
    name,
    get,
    async set(account, secret) {
      const result = await run(binary, ['store', `--label=${LABEL}`, ...attributes(account)], { input: secret });
      if (result.missing) throw new SecretStoreError(SECRET_TOOL_MISSING);
      if (result.code !== 0) {
        throw new SecretStoreError(`Could not write to ${name}: ${firstLine(result.stderr) || `exit code ${result.code}`}.`);
      }
      if ((await get(account)) !== secret) {
        throw new SecretStoreError(`${name} did not return the token that was just saved, so it cannot be relied on.`);
      }
    },
    async delete(account) {
      if ((await get(account)) === undefined) return false;
      const result = await run(binary, ['clear', ...attributes(account)]);
      if (result.code !== 0) {
        throw new SecretStoreError(`Could not remove the token from ${name}: ${firstLine(result.stderr) || `exit code ${result.code}`}.`);
      }
      return true;
    },
  };
}

/** The secret store for this machine, or undefined where none is supported yet (Windows). */
export function systemSecretStore(platform: NodeJS.Platform = process.platform, run: Runner = runProcess): SecretStore | undefined {
  if (platform === 'darwin') return macKeychain(run);
  if (platform === 'linux') return linuxSecretService(run);
  return undefined;
}
