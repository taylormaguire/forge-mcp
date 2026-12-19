// Where the Forge API token is kept and how it is found: the keychain stores, the lookup order
// and the login, logout and status commands. Nothing here touches the user's own keychain.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { runCli } from '../dist/cli.js';
import { loadConfig } from '../dist/config.js';
import { SecretStoreError, linuxSecretService, macKeychain, systemSecretStore } from '../dist/secret-store.js';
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

    assert.equal(calls[0].file, 'secret-tool');
    assert.deepEqual(calls[0].args.slice(-4), ['service', 'forge-mcp', 'account', FORGE]);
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
