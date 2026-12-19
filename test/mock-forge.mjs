// A small stand-in for the Forge API, shaped like its JSON:API responses.
import { createServer } from 'node:http';

export const ENV_CONTENT = [
  'APP_NAME=Acme',
  'APP_ENV=production',
  'APP_KEY=base64:c2VjcmV0LWFwcC1rZXk=',
  'APP_DEBUG=false',
  '',
  '# Database',
  'DB_CONNECTION=mysql',
  'DB_HOST=127.0.0.1',
  'DB_PASSWORD="s3cret pass"',
  'STRIPE_SECRET=sk_live_abc123',
  'DATABASE_URL=mysql://forge:hunter2@127.0.0.1/app',
  'EMPTY_VALUE=',
  '',
].join('\n');

const resource = (type, id, attributes, extra = {}) => ({
  id: String(id),
  type,
  attributes,
  links: { self: { href: `https://forge.test/${type}/${id}` } },
  ...extra,
});

const page = (data, nextCursor = null) => ({
  data,
  links: {},
  meta: { path: null, per_page: 30, next_cursor: nextCursor, prev_cursor: null },
});

export async function startMockForge(options = {}) {
  const state = {
    requests: [],
    environment: ENV_CONTENT,
    deploymentPolls: 0,
    commandPolls: 0,
    commands: [],
    rateLimitHits: 0,
    deploymentOutcome: options.deploymentOutcome ?? 'finished',
  };

  const routes = [
    ['GET', /^\/me$/, () => [200, { data: resource('users', 1, { name: 'Test User', email: 'test@example.com' }) }]],
    [
      'GET',
      /^\/orgs$/,
      () => [
        200,
        page(
          (options.organizations ?? ['acme']).map((slug, index) =>
            resource('organizations', index + 1, { name: slug.toUpperCase(), slug }),
          ),
        ),
      ],
    ],
    [
      'GET',
      /^\/orgs\/acme\/servers$/,
      () => [
        200,
        page(
          [
            resource('servers', 1, {
              id: 1,
              name: 'prod-app-1',
              credential_id: 9,
              provider: 'laravel',
              ip_address: '203.0.113.10',
              is_ready: true,
            }),
          ],
          'cursor-2',
        ),
      ],
    ],
    ['GET', /^\/orgs\/acme\/servers\/1$/, () => [200, { data: resource('servers', 1, { id: 1, name: 'prod-app-1', is_ready: true }) }]],
    [
      'GET',
      /^\/orgs\/acme\/sites\/10$/,
      () => [
        200,
        {
          data: resource(
            'sites',
            10,
            { name: 'example.com', status: 'deployed', maintenance_mode: { enabled: false, status: null } },
            { relationships: { server: { data: { type: 'servers', id: '1' } } } },
          ),
        },
      ],
    ],
    [
      'GET',
      /^\/orgs\/acme\/servers\/1\/sites\/10\/deployments\/script$/,
      () => [200, { data: resource('deploymentScripts', 10, { content: '$CREATE_RELEASE()\ncd $FORGE_RELEASE_DIRECTORY\n$ACTIVATE_RELEASE()', auto_source: false }) }],
    ],
    [
      'POST',
      /^\/orgs\/acme\/servers\/1\/sites\/10\/deployments$/,
      () => [202, { data: resource('deployments', 500, { status: 'queued', commit: { hash: 'abc123' } }) }],
    ],
    [
      'GET',
      /^\/orgs\/acme\/servers\/1\/sites\/10\/deployments\/500$/,
      () => {
        state.deploymentPolls += 1;
        const status = state.deploymentPolls < 3 ? 'deploying' : state.deploymentOutcome;
        return [200, { data: resource('deployments', 500, { status, commit: { hash: 'abc123' } }) }];
      },
    ],
    [
      'GET',
      /^\/orgs\/acme\/servers\/1\/sites\/10\/deployments\/500\/log$/,
      () => [
        200,
        {
          data: resource('deploymentOutputs', 500, {
            output: Array.from({ length: 400 }, (_, i) => `line ${i + 1}`).join('\n') + '\nSQLSTATE[42S01]: table already exists',
          }),
        },
      ],
    ],
    [
      'GET',
      /^\/orgs\/acme\/servers\/1\/sites\/10\/deployments$/,
      () => [200, page([resource('deployments', 500, { status: state.deploymentOutcome, commit: { hash: 'abc123' } })])],
    ],
    [
      'POST',
      /^\/orgs\/acme\/servers\/1\/sites\/10\/commands$/,
      (request) => {
        state.commands.unshift(resource('commands', 77, { command: request.body.command, status: 'waiting', created_at: new Date().toISOString() }));
        return [202, null];
      },
    ],
    ['GET', /^\/orgs\/acme\/servers\/1\/sites\/10\/commands$/, () => [200, page(state.commands)]],
    [
      'GET',
      /^\/orgs\/acme\/servers\/1\/sites\/10\/commands\/77$/,
      () => {
        state.commandPolls += 1;
        return [
          200,
          { data: resource('commands', 77, { command: 'php artisan about', status: state.commandPolls < 2 ? 'running' : 'finished', exit_code: 0 }) },
        ];
      },
    ],
    [
      'GET',
      /^\/orgs\/acme\/servers\/1\/sites\/10\/commands\/77\/output$/,
      () => [200, { data: resource('commandOutputs', 77, { output: 'Environment ....... production' }) }],
    ],
    [
      'GET',
      /^\/orgs\/acme\/servers\/1\/sites\/10\/environment$/,
      () => [200, { data: resource('environments', 10, { content: state.environment }) }],
    ],
    [
      'PUT',
      /^\/orgs\/acme\/servers\/1\/sites\/10\/environment$/,
      (request) => {
        state.environment = request.body.environment;
        return [202, null];
      },
    ],
    ['DELETE', /^\/orgs\/acme\/servers\/1\/sites\/10$/, () => [202, null]],
    [
      'POST',
      /^\/orgs\/acme\/servers\/1\/sites\/10\/domains$/,
      () => [422, { message: 'The name field is required.', errors: { name: ['The name field is required.'] } }],
    ],
    [
      'GET',
      /^\/orgs\/acme\/servers\/1\/sites\/10\/domains$/,
      () => [200, page([resource('domainRecords', 3, { name: 'example.com', type: 'primary', status: 'securing' })])],
    ],
    [
      'GET',
      /^\/orgs\/acme\/servers\/1\/sites\/10\/logs\/(application|nginx-error)$/,
      () => [200, { data: resource('applicationLogs', 10, { content: 'production.ERROR: Something broke' }) }],
    ],
    [
      'GET',
      /^\/orgs\/acme\/servers\/1\/sites\/10\/deployments\/deploy-hook$/,
      () => [200, { data: resource('deploymentHooks', 10, { url: 'https://forge.laravel.com/servers/1/sites/10/deploy/http?token=SECRETTOKEN' }) }],
    ],
    [
      'POST',
      /^\/orgs\/acme\/servers\/1\/database\/users$/,
      (request) => [202, { data: resource('databaseUsers', 4, { name: request.body.name, password: request.body.password, status: 'installing' }) }],
    ],
    [
      'GET',
      /^\/orgs\/acme\/servers\/1\/firewall-rules$/,
      () => {
        state.rateLimitHits += 1;
        if (state.rateLimitHits === 1) return [429, { message: 'Too Many Attempts.' }, { 'retry-after': '1' }];
        return [200, page([resource('firewallRules', 5, { name: 'SSH', port: '22', type: 'allow' })])];
      },
    ],
  ];

  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const text = Buffer.concat(chunks).toString('utf8');
    const url = new URL(req.url, 'http://forge.test');
    const record = {
      method: req.method,
      path: url.pathname,
      query: Object.fromEntries(url.searchParams),
      body: text ? JSON.parse(text) : undefined,
      authorization: req.headers.authorization,
    };
    state.requests.push(record);

    const send = (status, body, headers = {}) => {
      res.writeHead(status, {
        'content-type': 'application/vnd.api+json',
        'x-ratelimit-limit': '60',
        'x-ratelimit-remaining': '55',
        ...headers,
      });
      res.end(body === null ? '' : JSON.stringify(body));
    };

    if (req.headers.authorization !== 'Bearer test-token') return send(401, { message: 'Unauthenticated.' });
    for (const [method, pattern, handler] of routes) {
      if (method === req.method && pattern.test(url.pathname)) {
        const [status, body, headers] = handler(record);
        return send(status, body, headers);
      }
    }
    return send(404, { message: 'Not found.' });
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return {
    url: `http://127.0.0.1:${port}`,
    state,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}
