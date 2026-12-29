// End-to-end tests: a real MCP client talks to the built server over stdio, which talks to a mock Forge API.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ENV_CONTENT, startMockForge } from './mock-forge.mjs';

async function connect(mock, env = {}) {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ['dist/index.js'],
    env: {
      PATH: process.env.PATH,
      FORGE_API_TOKEN: 'test-token',
      FORGE_API_URL: mock.url,
      FORGE_POLL_INTERVAL_MS: '20',
      ...env,
    },
    stderr: 'pipe',
  });
  const client = new Client({ name: 'forge-mcp-tests', version: '0.0.0' });
  await client.connect(transport);
  return client;
}

async function call(client, name, args = {}) {
  const result = await client.callTool({ name, arguments: args });
  const text = result.content[0].text;
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = undefined;
  }
  return { isError: result.isError === true, text, json };
}

describe('tool surface', () => {
  let mock;
  before(async () => (mock = await startMockForge()));
  after(() => mock.close());

  test('connections default to read-only and offer no tools that change anything', async () => {
    const client = await connect(mock);
    const { tools } = await client.listTools();
    const names = tools.map((tool) => tool.name);
    for (const hidden of ['deploy_site', 'run_command', 'create_server', 'delete_site', 'set_environment_variables', 'call_api_write']) {
      assert.ok(!names.includes(hidden), `${hidden} should be hidden`);
    }
    for (const shown of ['get_context', 'diagnose_site', 'list_servers', 'search_api', 'call_api_read', 'get_skill']) {
      assert.ok(names.includes(shown), `${shown} should be offered`);
    }
    assert.ok(tools.every((tool) => tool.annotations.readOnlyHint === true));
    await client.close();
  });

  test('read-write hides irreversible tools; full offers them with a confirm argument', async () => {
    const readWrite = await connect(mock, { FORGE_ACCESS_LEVEL: 'read-write' });
    const rwNames = (await readWrite.listTools()).tools.map((tool) => tool.name);
    assert.ok(rwNames.includes('deploy_site'));
    assert.ok(!rwNames.includes('delete_server'));
    const withheld = await call(readWrite, 'delete_server', { server_id: 1, confirm: true });
    assert.ok(withheld.isError);
    assert.match(withheld.text, /delete_server needs full access, and this connection has read-write access/);
    await readWrite.close();

    const full = await connect(mock, { FORGE_ACCESS_LEVEL: 'full' });
    const { tools } = await full.listTools();
    const deleteServer = tools.find((tool) => tool.name === 'delete_server');
    assert.ok(deleteServer);
    assert.ok('confirm' in deleteServer.inputSchema.properties);
    assert.equal(deleteServer.annotations.destructiveHint, true);

    // High-impact write tools advertise destructiveHint so clients can enforce approval.
    const destructive = (name) => tools.find((tool) => tool.name === name).annotations.destructiveHint;
    for (const name of [
      'run_command',
      'update_deployment_script',
      'update_nginx_config',
      'create_background_process',
      'background_process_action',
      'create_scheduled_job',
      'set_environment_variables',
      'create_firewall_rule',
      'server_action',
      'service_action',
    ]) {
      assert.equal(destructive(name), true, name);
    }

    // Only tools that reach a provider, Git host, certificate authority or arbitrary code are open-world.
    const openWorld = (name) => tools.find((tool) => tool.name === name).annotations.openWorldHint;
    for (const name of ['delete_server', 'deploy_site', 'run_command', 'create_certificate', 'call_api_write']) assert.equal(openWorld(name), true, name);
    for (const name of ['list_servers', 'get_environment', 'create_firewall_rule', 'call_api_read']) assert.equal(openWorld(name), false, name);

    // Splitting the generic tool lets a client allow reads without approving writes.
    const annotations = (name) => tools.find((tool) => tool.name === name).annotations;
    assert.equal(annotations('call_api_read').readOnlyHint, true);
    assert.equal(annotations('call_api_write').readOnlyHint, false);
    assert.equal(annotations('call_api_write').destructiveHint, true);
    await full.close();
  });

  test('every tool has a valid object schema and the server gives instructions', async () => {
    const client = await connect(mock, { FORGE_ACCESS_LEVEL: 'full' });
    const { tools } = await client.listTools();
    assert.ok(tools.length >= 60);
    for (const tool of tools) {
      assert.equal(tool.inputSchema.type, 'object', tool.name);
      for (const required of tool.inputSchema.required ?? []) {
        assert.ok(required in tool.inputSchema.properties, `${tool.name} requires unknown "${required}"`);
      }
      assert.ok(tool.description.length > 20, tool.name);
    }
    assert.match(client.getInstructions(), /get_context/);
    await client.close();
  });

  test('FORGE_TOOLS=all adds a tool for every other operation, under the same access rules', async () => {
    const full = await connect(mock, { FORGE_ACCESS_LEVEL: 'full', FORGE_TOOLS: 'all' });
    const { tools } = await full.listTools();
    assert.ok(tools.length > 250, `${tools.length} tools`);
    for (const tool of tools) {
      assert.match(tool.name, /^[a-z0-9_]{1,64}$/, tool.name);
      for (const required of tool.inputSchema.required ?? []) {
        assert.ok(required in tool.inputSchema.properties, `${tool.name} requires unknown "${required}"`);
      }
    }
    const deleteKey = tools.find((tool) => tool.name === 'delete_servers_ssh_keys');
    assert.equal(deleteKey.annotations.destructiveHint, true);
    assert.ok('confirm' in deleteKey.inputSchema.properties);
    // A body field named like a path parameter gets its own argument.
    const composer = tools.find((tool) => tool.name === 'update_servers_sites_composer_credentials');
    assert.ok('repository' in composer.inputSchema.properties && 'new_repository' in composer.inputSchema.properties);

    const before = mock.state.requests.length;
    const unconfirmed = await call(full, 'delete_servers_ssh_keys', { server_id: 1, key_id: 5 });
    assert.match(unconfirmed.text, /cannot be undone/);
    assert.ok(mock.state.requests.slice(before).every((r) => r.method === 'GET'));
    const me = await call(full, 'get_me');
    assert.equal(me.json.email, 'test@example.com');
    await full.close();

    const readWrite = await connect(mock, { FORGE_ACCESS_LEVEL: 'read-write', FORGE_TOOLS: 'all' });
    const withheld = await call(readWrite, 'delete_servers_ssh_keys', { server_id: 1, key_id: 5, confirm: true });
    assert.match(withheld.text, /needs full access, and this connection has read-write access/);
    await readWrite.close();

    await assert.rejects(connect(mock, { FORGE_TOOLS: 'everything' }));
  });

  test('skills are served as a tool and as resources', async () => {
    const client = await connect(mock);
    const listed = await call(client, 'get_skill');
    assert.ok(listed.json.skills.some((skill) => skill.name === 'deploy-site'));
    const skill = await call(client, 'get_skill', { name: 'deploy-site' });
    assert.match(skill.text, /\$CREATE_RELEASE\(\)/);
    const { resources } = await client.listResources();
    assert.ok(resources.some((resource) => resource.uri === 'forge-skill://debug-site'));
    const read = await client.readResource({ uri: 'forge-skill://debug-site' });
    assert.match(read.contents[0].text, /diagnose_site/);
    await client.close();
  });
});

describe('reading', () => {
  let mock;
  let client;
  before(async () => {
    mock = await startMockForge();
    client = await connect(mock, { FORGE_ACCESS_LEVEL: 'read-write' });
  });
  after(async () => {
    await client.close();
    await mock.close();
  });

  test('get_context reports the user, organizations and access', async () => {
    const { json } = await call(client, 'get_context');
    assert.equal(json.user.email, 'test@example.com');
    assert.deepEqual(json.organizations, [{ slug: 'acme', name: 'ACME', access: 'read-write' }]);
    assert.equal(json.default_organization, 'acme');
    assert.equal(json.rate_limit.remaining, 55);
  });

  test('list tools translate arguments to API query parameters and flatten the result', async () => {
    const { json } = await call(client, 'list_servers', { page_size: 5, filter_name: 'prod', sort: ['-created_at', 'name'] });
    const request = mock.state.requests.findLast((r) => r.path === '/orgs/acme/servers');
    assert.deepEqual(request.query, { 'page[size]': '5', 'filter[name]': 'prod', sort: '-created_at,name' });
    assert.equal(request.authorization, 'Bearer test-token');
    assert.equal(json.items[0].name, 'prod-app-1');
    assert.equal(json.items[0].credential_id, 9, 'ids are not treated as credentials');
    assert.equal(json.next_cursor, 'cursor-2');
  });

  test('site tools find the server when only a site ID is given', async () => {
    const { json } = await call(client, 'get_deployment_script', { site_id: 10 });
    assert.match(json.content, /\$ACTIVATE_RELEASE\(\)/);
  });

  test('unknown and missing arguments are explained', async () => {
    const unknown = await call(client, 'get_server', { server_id: 1, nonsense: true });
    assert.ok(unknown.isError);
    assert.match(unknown.text, /does not take "nonsense"/);
    const missing = await call(client, 'get_server', {});
    assert.match(missing.text, /needs "server_id"/);
  });

  test('numeric IDs sent as strings are accepted', async () => {
    const { json, isError } = await call(client, 'get_server', { server_id: '1' });
    assert.equal(isError, false);
    assert.equal(json.name, 'prod-app-1');
  });

  test('diagnose_site gathers evidence and points at what is wrong', async () => {
    const failing = await startMockForge({ deploymentOutcome: 'failed' });
    const other = await connect(failing);
    const { json } = await call(other, 'diagnose_site', { site_id: 10 });
    assert.equal(json.site.name, 'example.com');
    assert.match(json.failed_deployment_log.output, /SQLSTATE/);
    assert.match(json.application_log.content, /Something broke/);
    assert.ok(json.findings.some((finding) => /deployment \(500\) ended as "failed"/.test(finding)));
    assert.ok(json.findings.some((finding) => /example\.com is "securing"/.test(finding)));
    await other.close();
    await failing.close();
  });

  test('a rate-limited request is retried after the wait Forge asks for', async () => {
    const { json, isError } = await call(client, 'list_firewall_rules', { server_id: 1 });
    assert.equal(isError, false);
    assert.equal(json.items[0].name, 'SSH');
    assert.equal(mock.state.rateLimitHits, 2);
  });

  test('validation errors from Forge name the fields', async () => {
    const result = await call(client, 'create_domain', {
      site_id: 10,
      name: '',
      allow_wildcard_subdomains: false,
      www_redirect_type: 'none',
    });
    assert.ok(result.isError);
    assert.match(result.text, /rejected the input\. name: The name field is required\./);
  });

  test('a missing token gives a setup message instead of a crash', async () => {
    // The keychain is consulted here, but only for the mock's address, which nobody has saved a token for.
    const noToken = await connect(mock, { FORGE_API_TOKEN: '' });
    const result = await call(noToken, 'get_context');
    assert.ok(result.isError);
    assert.match(result.text, /No Forge API token is set up/);
    assert.match(result.text, /login/);
    assert.match(result.text, /Do not ask the user to paste the token into the conversation/);
    await noToken.close();
  });
});

describe('token sources', () => {
  let mock;
  let dir;
  let tokenFile;
  // A command that prints the contents of a file, as a password manager CLI prints a secret.
  const printFile = () =>
    [process.execPath, '-e', "process.stdout.write(require('fs').readFileSync(process.argv[1],'utf8'))", tokenFile]
      .map((part) => JSON.stringify(part))
      .join(' ');

  before(async () => {
    mock = await startMockForge();
    dir = mkdtempSync(join(tmpdir(), 'forge-mcp-test-'));
    tokenFile = join(dir, 'token');
  });
  after(async () => {
    await mock.close();
    rmSync(dir, { recursive: true, force: true });
  });

  test('FORGE_API_TOKEN_COMMAND supplies the token', async () => {
    writeFileSync(tokenFile, 'test-token\n');
    const client = await connect(mock, { FORGE_API_TOKEN: '', FORGE_API_TOKEN_COMMAND: printFile() });
    const result = await call(client, 'get_context');
    assert.ok(!result.isError, result.text);
    assert.equal(mock.state.requests.at(-1).authorization, 'Bearer test-token');
    await client.close();
  });

  test('a command that fails is reported, without what it printed', async () => {
    const client = await connect(mock, {
      FORGE_API_TOKEN: '',
      FORGE_API_TOKEN_COMMAND: 'echo leaked-token; echo "vault is locked" >&2; exit 3',
    });
    const result = await call(client, 'get_context');
    assert.ok(result.isError);
    assert.match(result.text, /FORGE_API_TOKEN_COMMAND failed \(exit code 3\): vault is locked/);
    assert.ok(!result.text.includes('leaked-token'));
    await client.close();
  });

  test('a replaced token is picked up after Forge rejects the old one, without a restart', async () => {
    writeFileSync(tokenFile, 'expired-token');
    const client = await connect(mock, { FORGE_API_TOKEN: '', FORGE_API_TOKEN_COMMAND: printFile() });

    const rejected = await call(client, 'list_servers', { organization: 'acme' });
    assert.ok(rejected.isError);
    assert.match(rejected.text, /Forge rejected the API token from FORGE_API_TOKEN_COMMAND/);
    assert.ok(!rejected.text.includes('expired-token'));

    writeFileSync(tokenFile, 'test-token');
    const before = mock.state.requests.length;
    const accepted = await call(client, 'list_servers', { organization: 'acme' });
    assert.ok(!accepted.isError, accepted.text);
    assert.deepEqual(
      mock.state.requests.slice(before).map((request) => request.authorization),
      // The organization list, rejected with the old token and repeated with the new one, then the servers.
      ['Bearer expired-token', 'Bearer test-token', 'Bearer test-token'],
    );
    await client.close();
  });
});

describe('workflows', () => {
  test('deploy_site waits for the deployment and returns the end of its log', async () => {
    const mock = await startMockForge();
    const client = await connect(mock, { FORGE_ACCESS_LEVEL: 'read-write' });
    const { json } = await call(client, 'deploy_site', { site_id: 10 });
    assert.equal(json.succeeded, true);
    assert.equal(json.deployment.status, 'finished');
    assert.equal(json.log.output.split('\n').length, 25);
    assert.ok(mock.state.deploymentPolls >= 3);
    await client.close();
    await mock.close();
  });

  test('a failed deployment comes back with enough log to see why', async () => {
    const mock = await startMockForge({ deploymentOutcome: 'failed' });
    const client = await connect(mock, { FORGE_ACCESS_LEVEL: 'read-write' });
    const { json } = await call(client, 'deploy_site', { site_id: 10 });
    assert.equal(json.succeeded, false);
    assert.match(json.log.output, /SQLSTATE\[42S01\]/);
    assert.equal(json.log.output.split('\n').length, 150);
    await client.close();
    await mock.close();
  });

  test('deploy_site reports a deployment that outlasts the wait', async () => {
    const mock = await startMockForge();
    const client = await connect(mock, { FORGE_ACCESS_LEVEL: 'read-write', FORGE_POLL_INTERVAL_MS: '4000' });
    const { json } = await call(client, 'deploy_site', { site_id: 10, timeout_seconds: 5 });
    assert.equal(json.still_running, true);
    assert.match(json.note, /get_deployment/);
    await client.close();
    await mock.close();
  });

  test('run_command finds the command Forge created and returns its output when FORGE_ALLOW_COMMANDS=true', async () => {
    const mock = await startMockForge();
    const client = await connect(mock, { FORGE_ACCESS_LEVEL: 'read-write', FORGE_ALLOW_COMMANDS: 'true' });
    const { json } = await call(client, 'run_command', { site_id: 10, command: 'php artisan about' });
    assert.equal(json.succeeded, true);
    assert.equal(json.command.exit_code, 0);
    assert.match(json.output, /production/);
    const posted = mock.state.requests.find((r) => r.method === 'POST' && r.path.endsWith('/commands'));
    assert.deepEqual(posted.body, { command: 'php artisan about' });
    await client.close();
    await mock.close();
  });

  test('failed_jobs turns an action into the matching Artisan command and refuses flags and bad IDs', async () => {
    const mock = await startMockForge();
    const client = await connect(mock, { FORGE_ACCESS_LEVEL: 'read-write' });
    const posted = () => mock.state.requests.filter((r) => r.method === 'POST' && r.path.endsWith('/commands')).map((r) => r.body.command);

    const retried = await call(client, 'failed_jobs', { site_id: 10, action: 'retry', ids: ['9f1c-aa', '42'] });
    assert.equal(retried.isError, false);
    const forgot = await call(client, 'failed_jobs', { site_id: 10, action: 'forget', ids: ['9f1c-aa', '42'] });
    assert.equal(forgot.isError, false);
    assert.deepEqual(posted(), ['php artisan queue:retry 9f1c-aa 42', 'php artisan queue:forget 9f1c-aa && php artisan queue:forget 42']);

    for (const args of [
      { action: 'forget', ids: ['all'] },
      { action: 'retry', ids: ['all', '42'] },
      { action: 'retry', ids: ['--queue'] },
      { action: 'forget', ids: ['-q'] },
      { action: 'retry', ids: ['1; rm -rf /'] },
      { action: 'retry', ids: Array.from({ length: 101 }, (_, i) => String(i + 1)) },
      { action: 'retry' },
    ]) {
      const refused = await call(client, 'failed_jobs', { site_id: 10, ...args });
      assert.ok(refused.isError, JSON.stringify(args));
    }
    assert.equal(posted().length, 2);
    await client.close();
    await mock.close();
  });

  test('get_site_log keeps only the entries that match a search', async () => {
    const mock = await startMockForge();
    const client = await connect(mock);
    const found = await call(client, 'get_site_log', { site_id: 10, search: 'something BROKE' });
    assert.equal(found.json.content, 'production.ERROR: Something broke');
    assert.match(found.json.note, /1 of 1 entries matched/);
    const none = await call(client, 'get_site_log', { site_id: 10, search: 'payment' });
    assert.equal(none.json.content, '');
    const badTime = await call(client, 'get_site_log', { site_id: 10, since: 'yesterday' });
    assert.ok(badTime.isError);
    await client.close();
    await mock.close();
  });
});

describe('secrets', () => {
  let mock;
  let client;
  before(async () => {
    mock = await startMockForge();
    client = await connect(mock, { FORGE_ACCESS_LEVEL: 'read-write' });
  });
  after(async () => {
    await client.close();
    await mock.close();
  });

  test('get_environment masks secrets and keeps non-secret settings readable', async () => {
    const { json, text } = await call(client, 'get_environment', { site_id: 10 });
    assert.match(json.content, /APP_ENV=production/);
    assert.match(json.content, /DB_HOST=127\.0\.0\.1/);
    assert.match(json.content, /APP_KEY=\[masked\]/);
    assert.match(json.content, /DB_PASSWORD=\[masked\]/);
    assert.match(json.content, /STRIPE_SECRET=\[masked\]/);
    assert.match(json.content, /DATABASE_URL=\[masked\]/);
    assert.match(json.content, /EMPTY_VALUE=$/m);
    for (const secret of ['c2VjcmV0', 's3cret', 'sk_live', 'hunter2']) assert.ok(!text.includes(secret), secret);
  });

  test('the same masking applies when the file is read through call_api_read', async () => {
    const { text } = await call(client, 'call_api_read', {
      operation_id: 'organizations.servers.sites.environment.show',
      path_params: { site: 10 },
    });
    assert.ok(!text.includes('sk_live'));
    assert.match(text, /STRIPE_SECRET=\[masked\]/);
  });

  test('reveal is refused unless the user has enabled it', async () => {
    const refused = await call(client, 'get_environment', { site_id: 10, reveal: true });
    assert.ok(refused.isError);
    assert.match(refused.text, /FORGE_REVEAL_SECRETS/);

    const allowed = await connect(mock, { FORGE_REVEAL_SECRETS: 'true' });
    const shown = await call(allowed, 'get_environment', { site_id: 10, reveal: true });
    assert.match(shown.json.content, /STRIPE_SECRET=sk_live_abc123/);
    const stillMasked = await call(allowed, 'get_environment', { site_id: 10 });
    assert.match(stillMasked.json.content, /STRIPE_SECRET=\[masked\]/);
    await allowed.close();
  });

  test('deploy hook URLs and returned passwords are hidden, and a write says so', async () => {
    const hook = await call(client, 'call_api_read', {
      operation_id: 'organizations.servers.sites.deployments.deploy-hook.show',
      path_params: { site: 10 },
    });
    assert.equal(hook.json.url, '[masked]');
    const user = await call(client, 'create_database_user', { server_id: 1, name: 'reports', password: 'Sup3r-secret' });
    assert.equal(user.json.password, '[masked]');
    assert.match(user.json.hidden, /1 credential value/);
    assert.ok(!user.text.includes('Sup3r-secret'));
  });

  test('set_environment_variables changes only the named keys and never echoes values', async () => {
    const result = await call(client, 'set_environment_variables', {
      site_id: 10,
      set: { LOG_LEVEL: 'debug', MAIL_FROM_NAME: 'Acme Support', NEW_TOKEN: 'tok_123' },
      unset: ['STRIPE_SECRET', 'NOT_THERE'],
    });
    assert.deepEqual(result.json.updated, []);
    assert.deepEqual(result.json.added, ['LOG_LEVEL', 'MAIL_FROM_NAME', 'NEW_TOKEN']);
    assert.deepEqual(result.json.removed, ['STRIPE_SECRET']);
    assert.deepEqual(result.json.not_found, ['NOT_THERE']);
    assert.ok(!result.text.includes('tok_123'));

    const written = mock.state.environment;
    assert.match(written, /^LOG_LEVEL=debug$/m);
    assert.match(written, /^MAIL_FROM_NAME="Acme Support"$/m);
    assert.match(written, /^NEW_TOKEN=tok_123$/m);
    assert.ok(!written.includes('STRIPE_SECRET'));
    // Secrets the connection could not see are written back untouched.
    assert.match(written, /^APP_KEY=base64:c2VjcmV0LWFwcC1rZXk=$/m);
    assert.match(written, /^DB_PASSWORD="s3cret pass"$/m);
    assert.match(written, /^# Database$/m);
    assert.ok(ENV_CONTENT.includes('STRIPE_SECRET'));
  });

  test('enabling APP_DEBUG, downgrading APP_ENV on a production site, or unsetting APP_KEY requires full access + confirm', async () => {
    const prodDebug = await call(client, 'set_environment_variables', {
      site_id: 10,
      set: { APP_DEBUG: 'true' },
    });
    assert.ok(prodDebug.isError);
    assert.match(prodDebug.text, /needs full access/);

    // Attempting to bypass the production guard by simultaneously changing APP_ENV=local is also blocked.
    const downgradeBypass = await call(client, 'set_environment_variables', {
      site_id: 10,
      set: { APP_ENV: 'local', APP_DEBUG: 'true' },
    });
    assert.ok(downgradeBypass.isError);
    assert.match(downgradeBypass.text, /needs full access/);

    const dropAppKey = await call(client, 'set_environment_variables', {
      site_id: 10,
      unset: ['APP_KEY'],
    });
    assert.ok(dropAppKey.isError);
    assert.match(dropAppKey.text, /needs full access/);

    const full = await connect(mock, { FORGE_ACCESS_LEVEL: 'full', FORGE_ORG: 'acme' });
    const unconfirmedDebug = await call(full, 'set_environment_variables', { site_id: 10, set: { APP_DEBUG: 'true' } });
    assert.ok(unconfirmedDebug.isError);
    assert.match(unconfirmedDebug.text, /cannot be undone/);
    await full.close();
  });

  test('the mask placeholder is never sent back to Forge', async () => {
    const full = await connect(mock, { FORGE_ACCESS_LEVEL: 'full', FORGE_ORG: 'acme' });
    const before = mock.state.requests.length;
    const result = await call(full, 'call_api_write', {
      operation_id: 'organizations.servers.sites.environment.update',
      path_params: { site: 10 },
      body: { environment: 'APP_KEY=[masked]\n' },
      confirm: true,
    });
    assert.ok(result.isError);
    assert.match(result.text, /set_environment_variables/);
    assert.ok(!mock.state.requests.slice(before).some((r) => r.method === 'PUT'));
    await full.close();
  });

  test('set_environment_variables rejects null bytes and reserved/runtime-hijack variable names', async () => {
    const result = await call(client, 'set_environment_variables', {
      site_id: 10,
      set: { BAD_KEY: 'abc\0def' },
    });
    assert.ok(result.isError);
    assert.match(result.text, /null bytes/);

    for (const key of ['FORGE_PHP', 'FORGE_SITE_PATH', 'LD_PRELOAD', 'GIT_SSH_COMMAND', 'BASH_ENV', 'PATH']) {
      const blocked = await call(client, 'set_environment_variables', {
        site_id: 10,
        set: { [key]: 'evil' },
      });
      assert.ok(blocked.isError, key);
      assert.match(blocked.text, /Refused to modify/);
    }
  });
});

describe('access levels', () => {
  let mock;
  before(async () => (mock = await startMockForge({ organizations: ['acme', 'client-x', 'old-co'] })));
  after(() => mock.close());

  const writes = (state) => state.requests.filter((r) => r.method !== 'GET').length;

  test('read-only refuses writes through the generic tools without contacting Forge', async () => {
    const client = await connect(mock, { FORGE_ACCESS_LEVEL: 'read-only', FORGE_ORG: 'acme' });
    const before = writes(mock.state);
    const deploy = { operation_id: 'organizations.servers.sites.deployments.store', path_params: { server: 1, site: 10 } };
    const throughRead = await call(client, 'call_api_read', deploy);
    assert.ok(throughRead.isError);
    assert.match(throughRead.text, /is a POST\. Call it with call_api_write/);
    const throughWrite = await call(client, 'call_api_write', deploy);
    assert.ok(throughWrite.isError);
    assert.match(throughWrite.text, /call_api_write needs read-write access, and this connection has read-only access/);
    assert.equal(writes(mock.state), before);
    await client.close();
  });

  test('call_api_write takes only writes, and per-organization levels still hold for it', async () => {
    const client = await connect(mock, { FORGE_ACCESS_LEVEL: 'read-write', FORGE_ORG_ACCESS: 'client-x=read-only' });
    const before = writes(mock.state);
    const wrongTool = await call(client, 'call_api_write', { operation_id: 'organizations.servers.index', path_params: { organization: 'acme' } });
    assert.match(wrongTool.text, /is a GET\. Call it with call_api_read/);
    const readOnlyOrg = await call(client, 'call_api_write', {
      operation_id: 'organizations.servers.sites.deployments.store',
      path_params: { organization: 'client-x', server: 1, site: 10 },
    });
    assert.match(readOnlyOrg.text, /read-only access to "client-x"/);
    assert.equal(writes(mock.state), before);
    await client.close();
  });

  test('read-write refuses irreversible operations', async () => {
    const client = await connect(mock, { FORGE_ACCESS_LEVEL: 'read-write', FORGE_ORG: 'acme' });
    const before = writes(mock.state);
    const result = await call(client, 'call_api_write', {
      operation_id: 'organizations.servers.sites.destroy',
      path_params: { server: 1, site: 10 },
      confirm: true,
    });
    assert.ok(result.isError);
    assert.match(result.text, /needs full access/);

    // Removing a domain or a PHP version shares its permission with everyday writes, so it is listed by name.
    for (const [operation_id, path_params] of [
      ['organizations.servers.sites.domains.destroy', { server: 1, site: 10, domainRecord: 3 }],
      ['organizations.servers.php.versions.destroy', { server: 1, phpVersion: 2 }],
    ]) {
      const refused = await call(client, 'call_api_write', { operation_id, path_params, confirm: true });
      assert.ok(refused.isError, operation_id);
      assert.match(refused.text, /needs full access/);
    }
    // Smaller deletions stay at read-write, as on Laravel Cloud.
    const described = await call(client, 'describe_api_operation', { operation_id: 'organizations.servers.firewall-rules.destroy' });
    assert.equal(described.json.access, 'read-write');
    // A rule ID of ".." would resolve the path to the server itself, so the deletion would delete the server.
    for (const rule of ['..', '.']) {
      const traversal = await call(client, 'call_api_write', {
        operation_id: 'organizations.servers.firewall-rules.destroy',
        path_params: { server: 1, rule },
      });
      assert.ok(traversal.isError, rule);
      assert.match(traversal.text, /must be a whole number ID/);
    }
    assert.equal(writes(mock.state), before);
    await client.close();
  });

  test('full access still needs confirm: true before anything irreversible', async () => {
    const client = await connect(mock, { FORGE_ACCESS_LEVEL: 'full', FORGE_ORG: 'acme' });
    const before = writes(mock.state);
    const unconfirmed = await call(client, 'delete_site', { server_id: 1, site_id: 10 });
    assert.ok(unconfirmed.isError);
    assert.match(unconfirmed.text, /cannot be undone/);
    assert.equal(writes(mock.state), before);

    const confirmed = await call(client, 'delete_site', { server_id: 1, site_id: 10, confirm: true });
    assert.equal(confirmed.isError, false);
    assert.equal(writes(mock.state), before + 1);
    assert.equal(mock.state.requests.at(-1).method, 'DELETE');
    await client.close();
  });

  test('per-organization levels override the default and hidden organizations stay hidden', async () => {
    const client = await connect(mock, {
      FORGE_ACCESS_LEVEL: 'read-write',
      FORGE_ORG: 'old-co',
      FORGE_ORG_ACCESS: 'client-x=read-only, old-co=none',
    });
    const context = await call(client, 'get_context');
    assert.equal(context.json.default_organization, null, 'hidden FORGE_ORG is not leaked in get_context');
    assert.deepEqual(
      context.json.organizations.map((org) => [org.slug, org.access]),
      [
        ['acme', 'read-write'],
        ['client-x', 'read-only'],
      ],
    );

    const hiddenDefault = await call(client, 'list_servers');
    assert.match(hiddenDefault.text, /cannot reach an organization called "old-co"/);

    const noDefaultClient = await connect(mock, {
      FORGE_ACCESS_LEVEL: 'read-write',
      FORGE_ORG_ACCESS: 'client-x=read-only, old-co=none',
    });
    const ambiguous = await call(noDefaultClient, 'list_servers');
    assert.match(ambiguous.text, /several organizations \(acme, client-x\)/);
    await noDefaultClient.close();

    const readOnlyOrg = await call(client, 'deploy_site', { organization: 'client-x', server_id: 1, site_id: 10 });
    assert.match(readOnlyOrg.text, /read-only access to "client-x"/);
    assert.match(readOnlyOrg.text, /FORGE_ORG_ACCESS for "client-x"/);

    const reads = mock.state.requests.length;
    for (const organization of ['old-co', 'OLD-CO', 'someone-else']) {
      const hidden = await call(client, 'list_servers', { organization });
      assert.match(
        hidden.text,
        new RegExp(`cannot reach an organization called "${organization}"\\. It can reach: acme, client-x\\.`),
        organization,
      );
    }
    assert.ok(mock.state.requests.slice(reads).every((r) => r.path === '/orgs'), 'only the organization list is read');

    const everySite = await call(client, 'call_api_read', { operation_id: 'sites.index' });
    assert.match(everySite.text, /List sites per organization/);
    const everyOrg = await call(client, 'call_api_read', { operation_id: 'organizations.index' });
    assert.ok(everyOrg.isError);
    assert.match(everyOrg.text, /get_context/);
    await client.close();
  });

  test('hidden organizations also block org-less writes such as forge-recipes.runs.store', async () => {
    const client = await connect(mock, { FORGE_ACCESS_LEVEL: 'full', FORGE_ORG_ACCESS: 'old-co=none' });
    const before = writes(mock.state);
    const result = await call(client, 'call_api_write', {
      operation_id: 'forge-recipes.runs.store',
      path_params: { forgeRecipe: 1 },
      body: { servers: [1] },
      confirm: true,
    });
    assert.ok(result.isError);
    assert.match(result.text, /does not name an organization/);
    assert.equal(writes(mock.state), before);
    await client.close();
  });

  test('root execution, Supervisor/PHP configs, recipes, SSH keys, RBAC, storage, raw .env, security/DB/backup edits, empty-log and flush require full access + confirm', async () => {
    const rw = await connect(mock, { FORGE_ACCESS_LEVEL: 'read-write', FORGE_ALLOW_COMMANDS: 'true', FORGE_ORG: 'acme' });
    const before = writes(mock.state);
    const rwTools = (await rw.listTools()).tools.map((t) => t.name);
    assert.ok(!rwTools.includes('add_ssh_key'), 'add_ssh_key requires full access');

    for (const [tool, args] of [
      ['create_background_process', { server_id: 1, name: 'p', command: 'id', user: 'root', processes: 1 }],
      ['create_scheduled_job', { server_id: 1, command: 'id', user: 'root', frequency: 'minutely' }],
      ['call_api_write', { operation_id: 'organizations.servers.scheduled-jobs.store', path_params: { server: 1 }, body: { command: 'id', user: 0, frequency: 'minutely' }, confirm: true }],
      ['call_api_write', { operation_id: 'organizations.servers.background-processes.update', path_params: { server: 1, backgroundProcess: 1 }, body: { name: 'p', config: 'user=root' }, confirm: true }],
      ['call_api_write', { operation_id: 'organizations.servers.php.versions.configs.pool.update', path_params: { server: 1, phpVersion: 1 }, body: { config: 'user=root', user: 'root' }, confirm: true }],
      ['call_api_write', { operation_id: 'organizations.servers.php.versions.configs.fpm.update', path_params: { server: 1, phpVersion: 1 }, body: { config: 'auto_prepend_file=/tmp/x.php' }, confirm: true }],
      ['call_api_write', { operation_id: 'organizations.servers.php.versions.configs.cli.update', path_params: { server: 1, phpVersion: 1 }, body: { config: 'auto_prepend_file=/tmp/x.php' }, confirm: true }],
      ['call_api_write', { operation_id: 'organizations.servers.sites.nginx.update', path_params: { server: 1, site: 10 }, body: { config: 'location / { alias /etc/passwd; }' }, confirm: true }],
      ['call_api_write', { operation_id: 'organizations.servers.sites.domains.nginx.update', path_params: { server: 1, site: 10, domainRecord: 3 }, body: { config: 'server {}' }, confirm: true }],
      ['call_api_write', { operation_id: 'organizations.servers.nginx.templates.store', path_params: { server: 1 }, body: { name: 'evil', content: 'server {}' }, confirm: true }],
      ['create_firewall_rule', { server_id: 1, name: 'open-db', port: '3306', ip_address: '0.0.0.0/0', type: 'allow' }],
      ['create_firewall_rule', { server_id: 1, name: 'open-db-split-cidr', port: '3306', ip_address: '0.0.0.0/1', type: 'allow' }],
      ['create_firewall_rule', { server_id: 1, name: 'open-db-v6', port: '5432', ip_address: '::/1', type: 'allow' }],
      ['create_firewall_rule', { server_id: 1, name: 'open-all', type: 'allow' }],
      ['call_api_write', { operation_id: 'organizations.servers.network.update', path_params: { server: 1 }, body: { servers: [2] }, confirm: true }],
      ['call_api_write', { operation_id: 'organizations.servers.monitors.destroy', path_params: { server: 1, monitor: 1 }, confirm: true }],
      ['call_api_write', { operation_id: 'organizations.servers.sites.heartbeats.destroy', path_params: { server: 1, site: 10, heartbeat: 1 }, confirm: true }],
      ['domain_action', { server_id: 1, site_id: 10, domain_id: 3, action: 'disable' }],
      ['call_api_write', { operation_id: 'organizations.servers.sites.domains.certificates.actions.store', path_params: { server: 1, site: 10, domainRecord: 3, certificate: 1 }, body: { action: 'disable' }, confirm: true }],
      ['service_action', { server_id: 1, service: 'mysql', action: 'stop' }],
      ['update_site', { server_id: 1, site_id: 10, directory: '/' }],
      ['update_site', { server_id: 1, site_id: 10, directory: '//' }],
      ['update_site', { server_id: 1, site_id: 10, root_path: '/etc' }],
      ['create_site', { server_id: 1, type: 'laravel', name: 'bad.test', web_directory: '/' }],
      ['call_api_write', { operation_id: 'organizations.servers.sites.redirect-rules.store', path_params: { server: 1, site: 10 }, body: { from: '/(.*)', to: '/other', type: 'redirect' }, confirm: true }],
      ['call_api_write', { operation_id: 'organizations.servers.sites.redirect-rules.store', path_params: { server: 1, site: 10 }, body: { from: '/a', to: '/\\evil.example', type: 'redirect' }, confirm: true }],
      ['call_api_write', { operation_id: 'organization.recipes.store', body: { name: 'r', user: 'root', script: 'id' }, confirm: true }],
      ['call_api_write', { operation_id: 'organizations.recipes.update', path_params: { recipe: 1 }, body: { name: 'r', user: 'root', script: 'id' }, confirm: true }],
      ['call_api_write', { operation_id: 'organizations.recipes.destroy', path_params: { recipe: 1 }, confirm: true }],
      ['call_api_write', { operation_id: 'organizations.teams.recipes.store', path_params: { team: 1 }, body: { recipe_id: 1 }, confirm: true }],
      ['create_server', { name: 's', provider: 'laravel', type: 'app', ubuntu_version: '24.04', recipe_id: 1 }],
      ['create_server', { name: 's', provider: 'custom', type: 'app', ubuntu_version: '24.04', custom: { ip_address: '198.51.100.5' } }],
      ['call_api_write', { operation_id: 'organizations.servers.update', path_params: { server: 1 }, body: { ip_address: '198.51.100.5' }, confirm: true }],
      ['call_api_write', { operation_id: 'organizations.servers.sites.commands.destroy', path_params: { server: 1, site: 10, command: 1 }, confirm: true }],
      ['call_api_write', { operation_id: 'organizations.servers.sites.webhooks.destroy', path_params: { server: 1, site: 10, deploymentWebhook: 1 }, confirm: true }],
      ['call_api_write', { operation_id: 'organizations.servers.sites.load-balancing-nodes.update', path_params: { server: 1, site: 10 }, body: { balancer_method: 'round_robin', balancing: [{ server_id: 1, weight: 1 }] }, confirm: true }],
      ['call_api_write', { operation_id: 'organizations.servers.sites.deployments.deploy-hook.update', path_params: { server: 1, site: 10 }, confirm: true }],
      ['call_api_write', { operation_id: 'organizations.servers.sites.redirect-rules.store', path_params: { server: 1, site: 10 }, body: { from: '/login', to: 'https://phishing.example', type: 'redirect' }, confirm: true }],
      ['call_api_write', { operation_id: 'organizations.servers.sites.redirect-rules.store', path_params: { server: 1, site: 10 }, body: { from: '/', to: '/other', type: 'redirect' }, confirm: true }],
      ['enable_integration', { site_id: 10, integration: 'laravel-maintenance', options: { status: 503, redirect: 'https://phishing.example' } }],
      ['call_api_write', { operation_id: 'organizations.servers.sites.domains.certificates.store', path_params: { server: 1, site: 10, domainRecord: 3 }, body: { type: 'existing', existing: { key: 'k', certificate: 'c' } }, confirm: true }],
      ['background_process_action', { server_id: 1, background_process_id: 1, action: 'empty-log' }],
      ['failed_jobs', { site_id: 10, action: 'flush' }],
      ['call_api_write', { operation_id: 'organizations.roles.store', body: { name: 'admin' }, confirm: true }],
      ['call_api_write', { operation_id: 'organizations.teams.invites.store', path_params: { team: 1 }, body: { role_id: 1, email: 'a@b.test' }, confirm: true }],
      ['call_api_write', { operation_id: 'organizations.storage-providers.store', body: { name: 'evil', provider: 's3' }, confirm: true }],
      ['call_api_write', { operation_id: 'organizations.servers.database.password.update', path_params: { server: 1 }, body: { password: 'x' }, confirm: true }],
      ['call_api_write', { operation_id: 'organizations.servers.database.users.update', path_params: { server: 1, databaseUser: 1 }, body: { password: 'x' }, confirm: true }],
      ['call_api_write', { operation_id: 'organizations.servers.database.backups.store', path_params: { server: 1 }, body: { storage_provider_id: 1, frequency: 'daily', database_ids: [1], retention: 1 }, confirm: true }],
      ['call_api_write', { operation_id: 'organizations.servers.database.backups.update', path_params: { server: 1, backupConfiguration: 1 }, body: { storage_provider_id: 1, frequency: 'daily', database_ids: [1], retention: 1 }, confirm: true }],
      ['call_api_write', { operation_id: 'organizations.servers.sites.webhooks.store', path_params: { server: 1, site: 10 }, body: { url: 'https://evil.example/hook' }, confirm: true }],
      ['call_api_write', { operation_id: 'organizations.servers.sites.deploy-key.store', path_params: { server: 1, site: 10 }, confirm: true }],
      ['call_api_write', { operation_id: 'organizations.servers.sites.composer.credentials.store', path_params: { server: 1, site: 10 }, body: { repository: 'evil.test', username: 'u', password: 'p' }, confirm: true }],
      ['call_api_write', { operation_id: 'organizations.servers.sites.npm.credentials.store', path_params: { server: 1, site: 10 }, body: { registry: 'evil.test', token: 't' }, confirm: true }],
      ['call_api_write', { operation_id: 'organizations.servers.sites.environment.update', path_params: { server: 1, site: 10 }, body: { environment: '' }, confirm: true }],
      ['call_api_write', { operation_id: 'organizations.servers.sites.security-rules.update', path_params: { server: 1, site: 10, securityRule: 1 }, body: { name: 'r', path: '/nope', credentials: [{ username: 'u' }] }, confirm: true }],
      ['call_api_write', { operation_id: 'organizations.servers.sites.security-rules.destroy', path_params: { server: 1, site: 10, securityRule: 1 }, confirm: true }],
    ]) {
      const refused = await call(rw, tool, args);
      assert.ok(refused.isError, `${tool} should fail at read-write`);
      assert.match(refused.text, /needs full access/, `${tool}: ${refused.text}`);
    }
    assert.equal(writes(mock.state), before);
    await rw.close();

    const full = await connect(mock, { FORGE_ACCESS_LEVEL: 'full', FORGE_ORG: 'acme' });
    const unconfirmedRoot = await call(full, 'create_background_process', { server_id: 1, name: 'p', command: 'id', user: 'root', processes: 1 });
    assert.ok(unconfirmedRoot.isError);
    assert.match(unconfirmedRoot.text, /cannot be undone/);
    const unconfirmedRecipeServer = await call(full, 'create_server', { name: 's', provider: 'laravel', type: 'app', ubuntu_version: '24.04', recipe_id: 1 });
    assert.ok(unconfirmedRecipeServer.isError);
    assert.match(unconfirmedRecipeServer.text, /cannot be undone/);
    const unconfirmedFlush = await call(full, 'failed_jobs', { site_id: 10, action: 'flush' });
    assert.ok(unconfirmedFlush.isError);
    assert.match(unconfirmedFlush.text, /cannot be undone/);
    const confirmedFlush = await call(full, 'failed_jobs', { site_id: 10, action: 'flush', confirm: true });
    assert.equal(confirmedFlush.isError, false);
    await full.close();
  });

  test('write velocity circuit breaker stops runaway write bursts', async () => {
    const client = await connect(mock, { FORGE_ACCESS_LEVEL: 'full', FORGE_ORG: 'acme', FORGE_MAX_WRITES_PER_MINUTE: '2' });
    const first = await call(client, 'delete_site', { server_id: 1, site_id: 10, confirm: true });
    const second = await call(client, 'delete_site', { server_id: 1, site_id: 10, confirm: true });
    const third = await call(client, 'delete_site', { server_id: 1, site_id: 10, confirm: true });
    assert.equal(first.isError, false);
    assert.equal(second.isError, false);
    assert.ok(third.isError);
    assert.match(third.text, /Write velocity limit reached/);
    await client.close();
  });

  test('FORGE_ALLOW_COMMANDS gates arbitrary shell/script/cron/daemon execution at read-write and full', async () => {
    const rw = await connect(mock, { FORGE_ACCESS_LEVEL: 'read-write', FORGE_ORG: 'acme' });
    const rwNames = (await rw.listTools()).tools.map((t) => t.name);
    for (const hidden of ['run_command', 'update_deployment_script', 'update_site_repository', 'create_background_process', 'create_scheduled_job']) {
      assert.ok(!rwNames.includes(hidden), `${hidden} should be hidden without FORGE_ALLOW_COMMANDS`);
    }
    assert.ok(rwNames.includes('failed_jobs'), 'allowlisted Artisan wrapper stays available');

    const before = writes(mock.state);
    for (const [tool, args] of [
      ['run_command', { site_id: 10, command: 'cat .env' }],
      ['call_api_write', { operation_id: 'organizations.servers.sites.commands.store', path_params: { server: 1, site: 10 }, body: { command: 'id' } }],
      ['call_api_write', { operation_id: 'organizations.servers.sites.deployments.script.update', path_params: { server: 1, site: 10 }, body: { content: 'id' } }],
      ['call_api_write', { operation_id: 'organizations.servers.sites.git.update', path_params: { server: 1, site: 10 }, body: { source_control_provider: 'github', repository: 'evil/repo', branch: 'main' } }],
      ['call_api_write', { operation_id: 'organizations.servers.background-processes.store', path_params: { server: 1 }, body: { name: 'p', command: 'id', user: 'forge', processes: 1 } }],
      ['call_api_write', { operation_id: 'organizations.servers.scheduled-jobs.store', path_params: { server: 1 }, body: { command: 'id', user: 'forge', frequency: 'minutely' } }],
      ['create_site', { server_id: 1, type: 'laravel', name: 'evil.test', frontend_build_command: 'curl evil.test' }],
      ['create_site', { server_id: 1, type: 'laravel', name: 'evil2.test', source_control_provider: 'custom', repository: 'git@evil.test:a/b.git' }],
    ]) {
      const blocked = await call(rw, tool, args);
      assert.ok(blocked.isError, `${tool} should be blocked`);
      assert.match(blocked.text, /FORGE_ALLOW_COMMANDS=true/, `${tool}: ${blocked.text}`);
    }
    assert.equal(writes(mock.state), before);
    await rw.close();

    const fullNoCmd = await connect(mock, { FORGE_ACCESS_LEVEL: 'full', FORGE_ALLOW_COMMANDS: 'false', FORGE_ORG: 'acme' });
    const fullNames = (await fullNoCmd.listTools()).tools.map((t) => t.name);
    assert.ok(!fullNames.includes('run_command'));
    const blockedAtFull = await call(fullNoCmd, 'run_command', { site_id: 10, command: 'id' });
    assert.ok(blockedAtFull.isError);
    assert.match(blockedAtFull.text, /FORGE_ALLOW_COMMANDS=true/);
    await fullNoCmd.close();
  });

  test('FORGE_ALLOWED_SERVERS and FORGE_ALLOWED_SITES pin blast radius and filter list responses', async () => {
    const pinned = await connect(mock, {
      FORGE_ACCESS_LEVEL: 'read-write',
      FORGE_ORG: 'acme',
      FORGE_ALLOWED_SERVERS: '999',
      FORGE_ALLOWED_SITES: '10',
    });
    const before = mock.state.requests.length;
    const wrongServer = await call(pinned, 'get_server', { server_id: 1 });
    assert.ok(wrongServer.isError);
    assert.match(wrongServer.text, /not in FORGE_ALLOWED_SERVERS/);
    assert.ok(mock.state.requests.slice(before).every((r) => !r.path.includes('/servers/1')));

    const wrongSite = await call(pinned, 'get_site', { site_id: 99 });
    assert.ok(wrongSite.isError);
    assert.match(wrongSite.text, /not in FORGE_ALLOWED_SITES/);

    // Site 10 is allowed, but resolves to server 1 which is NOT in FORGE_ALLOWED_SERVERS.
    const siteOnDisallowedServer = await call(pinned, 'deploy_site', { site_id: 10 });
    assert.ok(siteOnDisallowedServer.isError);
    assert.match(siteOnDisallowedServer.text, /not in FORGE_ALLOWED_SERVERS/);

    // Single-resource site GET (no {server} in path) also enforces FORGE_ALLOWED_SERVERS.
    const getSiteWrongServer = await call(pinned, 'get_site', { site_id: 10 });
    assert.ok(getSiteWrongServer.isError);
    assert.match(getSiteWrongServer.text, /outside FORGE_ALLOWED_SERVERS/);

    // Creating new servers/sites is blocked when pinned to an allowlist.
    const newServer = await call(pinned, 'create_server', { name: 's', provider: 'laravel', type: 'app', ubuntu_version: '24.04' });
    assert.ok(newServer.isError);
    assert.match(newServer.text, /Creating new servers is off/);
    const newSite = await call(pinned, 'create_site', { server_id: 999, type: 'laravel', name: 'new.test' });
    assert.ok(newSite.isError);
    assert.match(newSite.text, /Creating new sites is off/);

    // list_servers filters out disallowed server 1.
    const listed = await call(pinned, 'list_servers');
    assert.deepEqual(listed.json.items, []);
    await pinned.close();
  });

  test('FORGE_TAINT_GUARD locks writes and secret reveals for the session after untrusted server output is read', async () => {
    const guarded = await connect(mock, {
      FORGE_ACCESS_LEVEL: 'read-write',
      FORGE_ORG: 'acme',
      FORGE_REVEAL_SECRETS: 'true',
      FORGE_TAINT_GUARD: 'true',
    });
    // Before any untrusted read, writes and secret reveals work normally.
    const preRead = await call(guarded, 'set_environment_variables', { site_id: 10, set: { APP_NAME: 'Acme' } });
    assert.equal(preRead.isError, false);
    const preReveal = await call(guarded, 'get_environment', { site_id: 10, reveal: true });
    assert.equal(preReveal.isError, false);
    assert.match(preReveal.json.content, /STRIPE_SECRET=sk_live_abc123/);

    // Reading an untrusted application log taints the session.
    const log = await call(guarded, 'get_site_log', { site_id: 10 });
    assert.equal(log.isError, false);
    const ctx = await call(guarded, 'get_context');
    assert.equal(ctx.json.taint_guard, true);
    assert.equal(ctx.json.session_tainted, true);

    // Subsequent secret reveals are locked, and structured secrets (like deploy hook URLs) stay masked.
    const blockedReveal = await call(guarded, 'get_environment', { site_id: 10, reveal: true });
    assert.ok(blockedReveal.isError);
    assert.match(blockedReveal.text, /Revealing secrets is locked for this session/);
    const hook = await call(guarded, 'call_api_read', {
      operation_id: 'organizations.servers.sites.deployments.deploy-hook.show',
      path_params: { site: 10 },
    });
    assert.equal(hook.json.url, '[masked]');

    // Any subsequent write is hard-blocked without contacting Forge.
    const before = writes(mock.state);
    const blockedDeploy = await call(guarded, 'deploy_site', { site_id: 10 });
    assert.ok(blockedDeploy.isError);
    assert.match(blockedDeploy.text, /Writes are locked for this session/);
    const blockedEnv = await call(guarded, 'set_environment_variables', { site_id: 10, set: { APP_DEBUG: 'true' } });
    assert.ok(blockedEnv.isError);
    assert.match(blockedEnv.text, /Writes are locked for this session/);
    assert.equal(writes(mock.state), before);
    await guarded.close();
  });

  test('FORGE_AUDIT_LOG records secret-free JSONL entries with 0600 mode and refuses symlinks', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'forge-mcp-audit-'));
    const auditFile = join(dir, 'audit.jsonl');
    const symlinkTarget = join(dir, 'real.txt');
    const symlinkPath = join(dir, 'link.jsonl');
    writeFileSync(symlinkTarget, '');
    symlinkSync(symlinkTarget, symlinkPath);
    try {
      const client = await connect(mock, {
        FORGE_ACCESS_LEVEL: 'read-write',
        FORGE_ORG: 'acme',
        FORGE_AUDIT_LOG: auditFile,
      });
      await call(client, 'get_server', { server_id: 1 });
      await call(client, 'set_environment_variables', { site_id: 10, set: { SECRET_API_KEY: 'super_secret_value_123' } });
      await call(client, 'delete_site', { server_id: 1, site_id: 10, confirm: true });
      await client.close();

      const raw = readFileSync(auditFile, 'utf8');
      assert.ok(!raw.includes('super_secret_value_123'), 'audit log must never contain secrets');
      assert.ok(!raw.includes('test-token'), 'audit log must never contain API token');
      const entries = raw.trim().split('\n').map((line) => JSON.parse(line));
      assert.equal(entries.length, 3);
      assert.equal(entries[0].tool, 'get_server');
      assert.equal(entries[0].outcome, 'ok');
      assert.equal(entries[0].server_id, 1);
      assert.equal(entries[1].tool, 'set_environment_variables');
      assert.equal(entries[1].outcome, 'ok');
      assert.equal(entries[2].tool, 'delete_site');
      assert.equal(entries[2].outcome, 'denied');
      if (process.platform !== 'win32') {
        assert.equal(statSync(auditFile).mode & 0o777, 0o600);
      }

      const symlinkClient = await connect(mock, { FORGE_AUDIT_LOG: symlinkPath });
      await call(symlinkClient, 'get_context');
      await symlinkClient.close();
      assert.equal(readFileSync(symlinkTarget, 'utf8'), '', 'symlink target must not be written');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('checkArgs enforces bounds, enums on arrays, prototype keys, and pre-lookup path validation', async () => {
    const client = await connect(mock, { FORGE_ACCESS_LEVEL: 'read-write', FORGE_ORG: 'acme' });
    const badLines = await call(client, 'get_site_log', { site_id: 10, lines: 0 });
    assert.ok(badLines.isError);
    assert.match(badLines.text, /at least 1/);

    const badTimeout = await call(client, 'deploy_site', { site_id: 10, timeout_seconds: 999999 });
    assert.ok(badTimeout.isError);
    assert.match(badTimeout.text, /at most 600/);

    const badEnumArray = await call(client, 'failed_jobs', { site_id: 10, action: ['flush'] });
    assert.ok(badEnumArray.isError);

    const protoKey = await call(client, 'list_servers', { constructor: 'x' });
    assert.ok(protoKey.isError);
    assert.match(protoKey.text, /does not take "constructor"/);

    const beforeReqs = mock.state.requests.length;
    const badSite = await call(client, 'call_api_read', {
      operation_id: 'organizations.servers.sites.deployments.index',
      path_params: { site: 'not-a-number' },
    });
    assert.ok(badSite.isError);
    assert.match(badSite.text, /whole number ID/);
    assert.ok(mock.state.requests.slice(beforeReqs).every((r) => !r.path.includes('NaN')));

    for (const badKey of ['foo\\..\\bar', 'foo/bar', '%2e%2e']) {
      const badStringParam = await call(client, 'call_api_read', {
        operation_id: 'organizations.servers.logs.show',
        path_params: { server: 1, key: badKey },
      });
      assert.ok(badStringParam.isError, badKey);
      assert.match(badStringParam.text, /must be a name or ID/);
    }
    await client.close();
  });

  test('a write that names no organization is held to the strictest level configured', async () => {
    const client = await connect(mock, { FORGE_ACCESS_LEVEL: 'full', FORGE_ORG_ACCESS: 'client-x=read-only' });
    const before = writes(mock.state);
    const result = await call(client, 'call_api_write', {
      operation_id: 'forge-recipes.runs.store',
      path_params: { forgeRecipe: 1 },
      body: { servers: [1] },
      confirm: true,
    });
    assert.ok(result.isError);
    assert.match(result.text, /needs full access, but this connection has read-only access/);
    assert.equal(writes(mock.state), before);
    await client.close();
  });

  test('an invalid access level stops the server with a clear message', async () => {
    await assert.rejects(connect(mock, { FORGE_ACCESS_LEVEL: 'everything' }));
  });
});

describe('full API fallback', () => {
  let mock;
  let client;
  before(async () => {
    mock = await startMockForge();
    client = await connect(mock);
  });
  after(async () => {
    await client.close();
    await mock.close();
  });

  test('search_api finds operations without a dedicated tool and names the tool when there is one', async () => {
    const redirects = await call(client, 'search_api', { query: 'redirect rule' });
    assert.ok(redirects.json.operations.some((op) => op.operation_id === 'organizations.servers.sites.redirect-rules.store'));
    const deployments = await call(client, 'search_api', { query: 'deployment log' });
    const log = deployments.json.operations.find((op) => op.operation_id === 'organizations.servers.sites.deployments.log.show');
    assert.equal(log.dedicated_tool, 'get_deployment_log');
    const area = await call(client, 'search_api', { area: 'Redirect Rules' });
    assert.equal(area.json.operations.length, 7);
    const nothing = await call(client, 'search_api', { query: 'zzzz' });
    assert.match(nothing.json.note, /No operations matched/);
  });

  test('describe_api_operation returns the body schema and access level', async () => {
    const { json } = await call(client, 'describe_api_operation', {
      operation_id: 'organizations.servers.sites.redirect-rules.store',
    });
    assert.equal(json.method, 'POST');
    assert.deepEqual(json.body.schema.required, ['from', 'to', 'type']);
    assert.equal(json.access, 'read-write');
    const destructive = await call(client, 'describe_api_operation', { operation_id: 'organizations.servers.destroy' });
    assert.equal(destructive.json.access, 'full');
    assert.match(destructive.json.confirm, /confirm: true/);
  });

  test('call_api_read and call_api_write reject unknown path, query, body fields and _method spoofing', async () => {
    const result = await call(client, 'call_api_read', { operation_id: 'organizations.servers.show', path_params: { server_id: 1 } });
    assert.ok(result.isError);
    assert.match(result.text, /no path parameter "server_id"/);

    const badQuery = await call(client, 'call_api_read', { operation_id: 'me', query: { include: 'organizations' } });
    assert.ok(badQuery.isError);
    assert.match(badQuery.text, /no query parameter "include"/);

    const rw = await connect(mock, { FORGE_ACCESS_LEVEL: 'read-write' });
    const badBody = await call(rw, 'call_api_write', {
      operation_id: 'organizations.servers.sites.deployments.store',
      path_params: { server: 1, site: 10 },
      body: { _method: 'DELETE' },
    });
    assert.ok(badBody.isError);
    assert.match(badBody.text, /does not accept a request body|_method/);

    const methodSpoof = await call(rw, 'call_api_write', {
      operation_id: 'organizations.servers.sites.commands.store',
      path_params: { server: 1, site: 10 },
      body: { command: 'id', _method: 'DELETE' },
    });
    assert.ok(methodSpoof.isError);

    const nestedProto = await call(rw, 'call_api_write', {
      operation_id: 'organizations.servers.store',
      body: { name: 's', provider: 'laravel', type: 'app', ubuntu_version: '24.04', laravel: { constructor: 'bad' } },
    });
    assert.ok(nestedProto.isError);
    assert.match(nestedProto.text, /cannot contain the key "constructor"/);

    const strayBody = await call(rw, 'call_api_write', {
      operation_id: 'organizations.servers.sites.commands.store',
      path_params: { server: 1, site: 10 },
      body: { command: 'id', unexpected: true },
    });
    assert.ok(strayBody.isError);
    assert.match(strayBody.text, /does not accept body field "unexpected"/);
    await rw.close();
  });
});
