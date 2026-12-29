// Where the Forge API token is kept and how it is found: the keychain stores, the lookup order
// and the login, logout and status commands. Nothing here touches the user's own keychain.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { runCli } from '../dist/cli.js';
import { ForgeApiError, ForgeClient } from '../dist/client.js';
import { ConfigError, loadConfig } from '../dist/config.js';
import { Forge } from '../dist/forge.js';
import { Registry } from '../dist/registry.js';
import { SecretStoreError, linuxSecretService, macKeychain, runProcess, systemSecretStore } from '../dist/secret-store.js';
import { TokenError, TokenProvider } from '../dist/token.js';
import { startMockForge } from './mock-forge.mjs';

const FORGE = 'https://forge.laravel.com/api';
const ok = (stdout = '') => ({ code: 0, stdout, stderr: '', missing: false });
const failed = (code, stderr = '') => ({ code, stdout: '', stderr, missing: false });
const notInstalled = { code: null, stdout: '', stderr: 'spawn ENOENT', missing: true };

/** A stand-in for running programs: records each call and answers from `respond`. */
function fakeRunner(respond) {
  const calls = [];
  const run = async (file, args, options = {}) => {
    const call = { file, args, input: options.input, shell: options.shell };
    calls.push(call);
    return respond(call);
  };
  return { run, calls };
}

function memoryStore(initial = {}) {
  const items = new Map(Object.entries(initial));
  let reads = 0;
  return {
    name: 'the test keychain',
    items,
    get reads() {
      return reads;
    },
    get: async (account) => {
      reads += 1;
      return items.get(account);
    },
    set: async (account, secret) => void items.set(account, secret),
    delete: async (account) => items.delete(account),
  };
}

describe('macOS Keychain', () => {
  test('the token is sent on stdin and never as a command-line argument', async () => {
    const { run, calls } = fakeRunner((call) => (call.args[0] === '-i' ? ok() : ok('tok_123\n')));
    await macKeychain(run).set(FORGE, 'tok_123');

    assert.equal(calls[0].file, '/usr/bin/security');
    assert.deepEqual(calls[0].args, ['-i']);
    assert.match(calls[0].input, /^add-generic-password -U -s "forge-mcp" -a "https:\/\/forge\.laravel\.com\/api" .* -w "tok_123"\n$/);
    for (const call of calls) assert.ok(!call.args.join(' ').includes('tok_123'), 'token in arguments');
  });

  test('quotes and backslashes cannot break out of the command', async () => {
    const secret = 'a"b\\c';
    const { run, calls } = fakeRunner((call) => (call.args[0] === '-i' ? ok() : ok(`${secret}\n`)));
    await macKeychain(run).set(FORGE, secret);
    assert.ok(calls[0].input.includes('-w "a\\"b\\\\c"'));
    assert.equal(calls[0].input.split('\n').length, 2, 'one command line');
  });

  test('values that would not survive the trip are refused before anything runs', async () => {
    const { run, calls } = fakeRunner(() => ok());
    const store = macKeychain(run);
    // `security -i` runs whatever does not fit on its input line as a second command.
    await assert.rejects(store.set(FORGE, 'x'.repeat(4000)), /too long/);
    await assert.rejects(store.set(FORGE, 'line\nbreak'), SecretStoreError);
    assert.equal(calls.length, 0);
  });

  test('a write that the keychain does not hand back is an error', async () => {
    const { run } = fakeRunner((call) => (call.args[0] === '-i' ? ok() : ok('something-else\n')));
    await assert.rejects(macKeychain(run).set(FORGE, 'tok_123'), /did not return the token/);
  });

  test('errors from a failed write do not repeat the tool output', async () => {
    const { run } = fakeRunner(() => failed(1, 'security: unknown command "tok_123"'));
    await assert.rejects(macKeychain(run).set(FORGE, 'tok_123'), (error) => !error.message.includes('tok_123'));
  });

  test('a missing item is undefined; any other failure is reported', async () => {
    const missing = fakeRunner(() => failed(44, 'The specified item could not be found in the keychain.'));
    assert.equal(await macKeychain(missing.run).get(FORGE), undefined);
    assert.equal(await macKeychain(missing.run).delete(FORGE), false);

    const locked = fakeRunner(() => failed(36, 'security: User interaction is not allowed.'));
    await assert.rejects(macKeychain(locked.run).get(FORGE), /User interaction is not allowed/);
  });

  describe('against a real keychain file', { skip: process.platform !== 'darwin' }, () => {
    let dir;
    let keychain;
    before(() => {
      dir = mkdtempSync(join(tmpdir(), 'forge-mcp-test-'));
      keychain = join(dir, 'test.keychain-db');
      // A keychain file of its own: it is not added to the user's search list.
      execFileSync('/usr/bin/security', ['create-keychain', '-p', 'test', keychain]);
    });
    after(() => {
      execFileSync('/usr/bin/security', ['delete-keychain', keychain]);
      rmSync(dir, { recursive: true, force: true });
    });

    test('saves, replaces, reads and removes a token', async () => {
      const store = macKeychain(undefined, keychain);
      assert.equal(await store.get(FORGE), undefined);

      await store.set(FORGE, '12345|AbCdEf-_.~+/=');
      assert.equal(await store.get(FORGE), '12345|AbCdEf-_.~+/=');

      const long = 'eyJ0eXAiOiJKV1Qi.'.repeat(200);
      await store.set(FORGE, long);
      assert.equal(await store.get(FORGE), long);
      assert.equal(await store.get('https://elsewhere.example/api'), undefined);

      assert.equal(await store.delete(FORGE), true);
      assert.equal(await store.delete(FORGE), false);
      assert.equal(await store.get(FORGE), undefined);
    });

    test('punctuation in a token comes back unchanged', async () => {
      const store = macKeychain(undefined, keychain);
      const awkward = `a"b\\c'd$e\`f;g#h&i|j`;
      await store.set('awkward', awkward);
      assert.equal(await store.get('awkward'), awkward);
    });
  });
});

describe('Linux Secret Service', () => {
  test('the token is sent on stdin and filed under the API address', async () => {
    const { run, calls } = fakeRunner((call) => (call.args[0] === 'lookup' ? ok('tok_123') : ok()));
    await linuxSecretService(run).set(FORGE, 'tok_123');

    assert.match(calls[0].file, /^\/(?:usr\/)?bin\/secret-tool$/);
    assert.deepEqual(calls[0].args.slice(-5), ['--', 'service', 'forge-mcp', 'account', FORGE]);
    assert.equal(calls[0].args[0], 'store');
    assert.equal(calls[0].input, 'tok_123');
    for (const call of calls) assert.ok(!call.args.includes('tok_123'), 'token in arguments');
  });

  test('no entry and no secret-tool both mean no saved token; saving says what to install', async () => {
    assert.equal(await linuxSecretService(fakeRunner(() => failed(1)).run).get(FORGE), undefined);
    assert.equal(await linuxSecretService(fakeRunner(() => notInstalled).run).get(FORGE), undefined);
    await assert.rejects(linuxSecretService(fakeRunner(() => notInstalled).run).set(FORGE, 'tok'), /libsecret-tools/);
    await assert.rejects(
      linuxSecretService(fakeRunner(() => failed(1, 'secret-tool: Cannot autolaunch D-Bus')).run).get(FORGE),
      /Cannot autolaunch D-Bus/,
    );
  });

  test('platforms without a supported store have none', () => {
    assert.equal(systemSecretStore('win32'), undefined);
    assert.equal(systemSecretStore('darwin').name, 'the macOS Keychain');
    assert.equal(systemSecretStore('linux').name, 'the system keyring');
  });
});

describe('finding the token', () => {
  const config = (overrides = {}) => ({ token: undefined, tokenCommand: undefined, apiUrl: FORGE, ...overrides });

  test('the environment comes first, then the command, then the keychain', async () => {
    const store = memoryStore({ [FORGE]: 'from-keychain' });
    const { run, calls } = fakeRunner(() => ok('from-command\n'));

    assert.deepEqual(await new TokenProvider(config({ token: 'from-env', tokenCommand: 'x' }), store, run).get(), {
      token: 'from-env',
      source: 'environment',
    });
    assert.equal(calls.length, 0);
    assert.equal(store.reads, 0);

    assert.deepEqual(await new TokenProvider(config({ tokenCommand: 'x' }), store, run).get(), {
      token: 'from-command',
      source: 'command',
    });
    assert.equal(store.reads, 0);

    assert.deepEqual(await new TokenProvider(config(), store, run).get(), { token: 'from-keychain', source: 'keychain' });
  });

  test('a saved token is only given to the API address it was saved for', async () => {
    const store = memoryStore({ [FORGE]: 'real-token' });
    assert.equal(await new TokenProvider(config({ apiUrl: 'https://attacker.example/api' }), store).get(), undefined);
  });

  test('a found token is remembered; a missing one is looked for again', async () => {
    const store = memoryStore();
    const tokens = new TokenProvider(config(), store);
    assert.equal(await tokens.get(), undefined);
    assert.equal(await tokens.get(), undefined);
    assert.equal(store.reads, 2);

    store.items.set(FORGE, 'saved-later');
    assert.equal((await tokens.get()).token, 'saved-later');
    await tokens.get();
    assert.equal(store.reads, 3);

    tokens.forget();
    await tokens.get();
    assert.equal(store.reads, 4);
  });

  test('calls that arrive together run the command once', async () => {
    const { run, calls } = fakeRunner(() => ok('tok\n'));
    const tokens = new TokenProvider(config({ tokenCommand: 'op read op://Private/Forge/credential' }), undefined, run);
    const found = await Promise.all([tokens.get(), tokens.get(), tokens.get()]);
    assert.deepEqual(found.map((item) => item.token), ['tok', 'tok', 'tok']);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].shell, true);
  });

  test('the command gives the first line it prints, and its failures never quote stdout', async () => {
    const lines = new TokenProvider(config({ tokenCommand: 'x' }), undefined, fakeRunner(() => ok('\n  tok_abc  \nnotes: for the agent\n')).run);
    assert.equal((await lines.get()).token, 'tok_abc');

    const broken = fakeRunner(() => ({ code: 3, stdout: 'tok_partial', stderr: 'vault is locked\nmore', missing: false }));
    await assert.rejects(new TokenProvider(config({ tokenCommand: 'x' }), undefined, broken.run).get(), (error) => {
      assert.ok(error instanceof TokenError);
      assert.match(error.message, /FORGE_API_TOKEN_COMMAND failed \(exit code 3\): vault is locked$/);
      assert.ok(!error.message.includes('tok_partial'));
      return true;
    });

    const silent = new TokenProvider(config({ tokenCommand: 'x' }), undefined, fakeRunner(() => ok('\n')).run);
    await assert.rejects(silent.get(), /printed nothing/);
  });

  test('a value that cannot be a token is refused whatever it came from', async () => {
    const store = memoryStore({ [FORGE]: 'two words' });
    await assert.rejects(new TokenProvider(config(), store).get(), /the test keychain cannot be used/);

    const hugeStore = memoryStore({ [FORGE]: 'x'.repeat(5000) });
    await assert.rejects(new TokenProvider(config(), hugeStore).get(), /too long/);
  });
});

describe('login, logout and status', () => {
  let mock;
  before(async () => (mock = await startMockForge()));
  after(() => mock.close());

  async function cli(command, { env = {}, store = memoryStore(), input } = {}) {
    const lines = [];
    const code = await runCli(command, loadConfig({ FORGE_API_URL: mock.url, ...env }, 'test'), {
      store,
      readToken: async () => input,
      out: (line) => lines.push(line),
      err: (line) => lines.push(line),
    });
    return { code, output: lines.join('\n'), store };
  }

  test('login checks the token with Forge, saves it and does not print it', async () => {
    const { code, output, store } = await cli('login', { input: '  test-token\n' });
    assert.equal(code, 0);
    assert.equal(store.items.get(mock.url), 'test-token');
    assert.match(output, /Forge accepted the token\. It belongs to Test User\./);
    assert.match(output, /Saved in the test keychain/);
    assert.ok(!output.includes('test-token'));
  });

  test('a token Forge rejects is not saved', async () => {
    const { code, output, store } = await cli('login', { input: 'wrong-token' });
    assert.equal(code, 1);
    assert.equal(store.items.size, 0);
    assert.match(output, /Forge rejected this token, so it was not saved/);
    assert.ok(!output.includes('wrong-token'));
  });

  test('a token is saved when Forge cannot be reached to check it', async () => {
    const { code, output, store } = await cli('login', { env: { FORGE_API_URL: 'http://127.0.0.1:9' }, input: 'unchecked-token' });
    assert.equal(code, 0);
    assert.equal(store.items.get('http://127.0.0.1:9'), 'unchecked-token');
    assert.match(output, /could not be checked with Forge/);
  });

  test('login refuses input that is not a token, and platforms with no store', async () => {
    const pasted = await cli('login', { input: 'Bearer abc def' });
    assert.equal(pasted.code, 1);
    assert.equal(pasted.store.items.size, 0);

    const unsupported = await cli('login', { store: null, input: 'test-token' });
    assert.equal(unsupported.code, 1);
    assert.match(unsupported.output, /FORGE_API_TOKEN_COMMAND/);
  });

  test('logout removes the saved token and says when there was none', async () => {
    const store = memoryStore({ [mock.url]: 'test-token' });
    const removed = await cli('logout', { store });
    assert.equal(removed.code, 0);
    assert.equal(store.items.size, 0);
    assert.match(removed.output, /Removed the token/);
    assert.match((await cli('logout', { store })).output, /There was no token/);
  });

  test('status names the source without showing the token', async () => {
    const saved = await cli('status', { store: memoryStore({ [mock.url]: 'test-token' }) });
    assert.equal(saved.code, 0);
    assert.match(saved.output, /Token: from the test keychain\./);
    assert.ok(!saved.output.includes('test-token'));

    const plain = await cli('status', { env: { FORGE_API_TOKEN: 'test-token' } });
    assert.match(plain.output, /Token: from the FORGE_API_TOKEN environment variable\./);
    assert.ok(!plain.output.includes('test-token'));

    const none = await cli('status');
    assert.equal(none.code, 1);
    assert.match(none.output, /Token: none found/);
  });
});

describe('transport and process hardening', () => {
  test('FORGE_API_URL enforces https and host allowlist (except loopback), rejects credentials/query/fragment, and normalizes origin', () => {
    assert.equal(loadConfig({ FORGE_API_URL: 'HTTPS://FORGE.LARAVEL.COM/api///' }, 'test').apiUrl, 'https://forge.laravel.com/api');
    assert.equal(loadConfig({ FORGE_API_URL: 'http://127.0.0.1:8080/' }, 'test').apiUrl, 'http://127.0.0.1:8080');
    assert.equal(
      loadConfig({ FORGE_API_URL: 'https://proxy.example/api', FORGE_ALLOW_CUSTOM_API_URL: 'true' }, 'test').apiUrl,
      'https://proxy.example/api',
    );
    assert.equal(loadConfig({}, 'test').accessLevel, 'read-only');
    assert.equal(loadConfig({}, 'test').allowCommands, false);
    assert.equal(loadConfig({ FORGE_ACCESS_LEVEL: 'read-write' }, 'test').allowCommands, false);
    assert.equal(loadConfig({ FORGE_ACCESS_LEVEL: 'read-write', FORGE_ALLOW_COMMANDS: 'true' }, 'test').allowCommands, true);
    assert.equal(loadConfig({ FORGE_ACCESS_LEVEL: 'full' }, 'test').allowCommands, true);
    assert.equal(loadConfig({ FORGE_ACCESS_LEVEL: 'full', FORGE_ALLOW_COMMANDS: 'false' }, 'test').allowCommands, false);
    assert.deepEqual([...loadConfig({ FORGE_ALLOWED_SERVERS: '1, 2' }, 'test').allowedServers], [1, 2]);
    assert.deepEqual([...loadConfig({ FORGE_ALLOWED_SITES: '10,20' }, 'test').allowedSites], [10, 20]);
    assert.throws(() => loadConfig({ FORGE_ALLOWED_SERVERS: 'abc' }, 'test'), ConfigError);
    assert.throws(() => loadConfig({ FORGE_ALLOWED_SITES: '0' }, 'test'), ConfigError);
    assert.equal(loadConfig({}, 'test').maxWritesPerMinute, 30);
    assert.equal(loadConfig({ FORGE_MAX_WRITES_PER_MINUTE: '0' }, 'test').maxWritesPerMinute, 0);
    assert.throws(() => loadConfig({ FORGE_MAX_WRITES_PER_MINUTE: '-1' }, 'test'), ConfigError);
    for (const bad of [
      'http://forge.laravel.com/api',
      'https://forge.laravel.com:8443/api',
      'https://attacker.example/api',
      'https://user:pass@forge.laravel.com/api',
      'https://forge.laravel.com/api?foo=bar',
      'https://forge.laravel.com/api#frag',
      'not-a-url',
    ]) {
      assert.throws(() => loadConfig({ FORGE_API_URL: bad }, 'test'), ConfigError, bad);
    }
  });

  test('ForgeClient disables redirects, checks origin/base-path/query, redacts tokens in errors, and caps oversized responses', async () => {
    const cfg = loadConfig({ FORGE_API_TOKEN: 'super-secret-tok', FORGE_API_URL: 'https://forge.laravel.com/api' }, 'test');
    let seenInit;
    const okClient = new ForgeClient(
      cfg,
      undefined,
      async (_url, init) => {
        seenInit = init;
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      },
      128,
    );
    await okClient.request('GET', '/me');
    assert.equal(seenInit.redirect, 'error');

    await assert.rejects(okClient.request('GET', 'https://evil.example/steal'), /non-relative path/);
    await assert.rejects(okClient.request('GET', '/../profile/api'), /outside the configured Forge API base URL/);
    await assert.rejects(okClient.request('GET', '/me?injected=1'), /query string or fragment/);

    const echoingError = new ForgeClient(
      cfg,
      undefined,
      async () => new Response(JSON.stringify({ message: 'Bad header Bearer super-secret-tok \u{E0041}\u202Ehidden' }), { status: 500 }),
      1024,
    );
    await assert.rejects(
      echoingError.request('GET', '/me'),
      (err) =>
        err instanceof ForgeApiError &&
        !err.message.includes('super-secret-tok') &&
        err.message.includes('[redacted]') &&
        !err.message.includes('\u{E0041}') &&
        !err.message.includes('\u202E'),
    );

    const hugeHeader = new ForgeClient(
      cfg,
      undefined,
      async () => new Response('x', { status: 200, headers: { 'content-length': '9999' } }),
      128,
    );
    await assert.rejects(hugeHeader.request('GET', '/me'), (err) => err instanceof ForgeApiError && /larger than/.test(err.message));

    const hugeStream = new ForgeClient(
      cfg,
      undefined,
      async () => new Response('x'.repeat(512), { status: 200 }),
      128,
    );
    await assert.rejects(hugeStream.request('GET', '/me'), (err) => err instanceof ForgeApiError && /larger than/.test(err.message));
  });

  test('runProcess caps oversized stdout and strips FORGE_API_TOKEN from child environment', async () => {
    const result = await runProcess(process.execPath, ['-e', "process.stdout.write('x'.repeat(100_000))"]);
    assert.equal(result.code, null);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /64 KB/);

    const previous = process.env.FORGE_API_TOKEN;
    process.env.FORGE_API_TOKEN = 'should-not-leak-to-child';
    try {
      const envCheck = await runProcess(process.execPath, ['-e', 'process.stdout.write(String(process.env.FORGE_API_TOKEN ?? "unset"))']);
      assert.equal(envCheck.code, 0);
      assert.equal(envCheck.stdout, 'unset');
    } finally {
      if (previous === undefined) delete process.env.FORGE_API_TOKEN;
      else process.env.FORGE_API_TOKEN = previous;
    }
  });

  test('Forge clears cached organizations when a 401 rotates the token', async () => {
    const cfg = loadConfig({ FORGE_API_URL: 'https://forge.laravel.com/api' }, 'test');
    const store = memoryStore({ [cfg.apiUrl]: 'tok-1' });
    let activeToken = 'tok-1';
    const client = new ForgeClient(cfg, new TokenProvider(cfg, store), async (url, init) => {
      const auth = init.headers.Authorization;
      if (auth !== `Bearer ${activeToken}`) return new Response(JSON.stringify({ message: 'Unauthenticated.' }), { status: 401 });
      if (String(url).includes('/orgs')) {
        const slug = activeToken === 'tok-1' ? 'org-a' : 'org-b';
        return new Response(JSON.stringify({ data: [{ id: '1', type: 'organizations', attributes: { slug, name: slug } }] }), { status: 200 });
      }
      return new Response(JSON.stringify({ data: { id: '1', type: 'users', attributes: { name: 'U' } } }), { status: 200 });
    });
    const forge = new Forge(cfg, Registry.load(), client);
    assert.deepEqual((await forge.listOrganizations()).map((o) => o.slug), ['org-a']);

    // Rotate the token so the next request triggers a 401 and reloads from the store.
    activeToken = 'tok-2';
    store.items.set(cfg.apiUrl, 'tok-2');
    await forge.execute('me');
    assert.deepEqual((await forge.listOrganizations()).map((o) => o.slug), ['org-b']);
  });
});
