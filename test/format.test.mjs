// Unit tests for .env handling and response shaping.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { applyEnvChanges, filterLog, logLineTime, maskEnv, shapeResponse, tailLines } from '../dist/format.js';

const MULTILINE = [
  'APP_ENV=production',
  'PASSPORT_PRIVATE_KEY="-----BEGIN RSA PRIVATE KEY-----',
  'MIIEowIBAAKCAQEAsecretsecretsecret',
  'FAKE_KEY=looks-like-an-assignment-inside-the-key',
  '-----END RSA PRIVATE KEY-----"',
  'export QUEUE_CONNECTION=redis',
  "SINGLE='it''s quoted'",
  'AFTER=visible-key-is-masked-by-default',
].join('\n');

describe('maskEnv', () => {
  test('a multi-line quoted value is masked as a whole', () => {
    const masked = maskEnv(MULTILINE);
    assert.ok(!masked.includes('MIIEowIBAAKCAQEA'));
    assert.ok(!masked.includes('FAKE_KEY'));
    assert.ok(!masked.includes('END RSA'));
    assert.match(masked, /^PASSPORT_PRIVATE_KEY=\[masked\]$/m);
    assert.match(masked, /^APP_ENV=production$/m);
    assert.match(masked, /^export QUEUE_CONNECTION=redis$/m);
    assert.match(masked, /^AFTER=\[masked\]$/m);
    assert.equal(masked.split('\n').length, 5);
  });

  test('unknown keys are masked and comments are kept', () => {
    const masked = maskEnv('# Mail\nMAIL_MAILER=smtp\nMAIL_PASSWORD=hunter2\nCUSTOM_THING=abc\nREDIS_HOST=10.0.0.5\n');
    assert.equal(masked, '# Mail\nMAIL_MAILER=smtp\nMAIL_PASSWORD=[masked]\nCUSTOM_THING=[masked]\nREDIS_HOST=10.0.0.5\n');
  });

  test('a visible key holding a URL with credentials is masked', () => {
    assert.equal(maskEnv('APP_URL=https://user:pass@example.com'), 'APP_URL=[masked]');
  });

  test('multi-line single-quoted values with embedded quotes and CRLF do not leak lines', () => {
    const masked = maskEnv("SINGLE='it''s\r\nSECRET_LINE_UNMASKED'\r\nAPP_ENV=production\r\n");
    assert.ok(!masked.includes('SECRET_LINE_UNMASKED'));
    assert.equal(masked, 'SINGLE=[masked]\nAPP_ENV=production\n');
  });

  test('commented-out secret assignments are masked while plain comments stay readable', () => {
    const masked = maskEnv('# Database\n# DB_PASSWORD=hunter2\n# APP_ENV=staging\n');
    assert.equal(masked, '# Database\n# DB_PASSWORD=[masked]\n# APP_ENV=staging\n');
  });
});

describe('applyEnvChanges', () => {
  test('replacing or removing a multi-line value takes all of its lines', () => {
    const replaced = applyEnvChanges(MULTILINE, { PASSPORT_PRIVATE_KEY: 'short' }, []);
    assert.deepEqual(replaced.updated, ['PASSPORT_PRIVATE_KEY']);
    assert.ok(!replaced.content.includes('MIIEowIBAAKCAQEA'));
    assert.match(replaced.content, /^PASSPORT_PRIVATE_KEY=short$/m);

    const removed = applyEnvChanges(MULTILINE, {}, ['PASSPORT_PRIVATE_KEY']);
    assert.ok(!removed.content.includes('END RSA'));
    assert.match(removed.content, /^APP_ENV=production\nexport QUEUE_CONNECTION=redis$/m);
  });

  test('a line inside a multi-line value is not mistaken for a variable', () => {
    const result = applyEnvChanges(MULTILINE, { FAKE_KEY: 'x' }, []);
    assert.deepEqual(result.added, ['FAKE_KEY']);
    assert.deepEqual(result.updated, []);
    assert.match(result.content, /FAKE_KEY=looks-like-an-assignment-inside-the-key/);
  });

  test('values are quoted only when they need it, and untouched lines stay byte-identical', () => {
    const original = 'A=1\nB = "two words"\n\n# note\nC=3\n';
    const result = applyEnvChanges(original, { C: 'has space', D: 'p@ss$word "x"', E: '' }, []);
    assert.equal(result.content, 'A=1\nB = "two words"\n\n# note\nC="has space"\n\nD="p@ss\\$word \\"x\\""\nE=\n');
  });

  test('an export prefix survives an update and an empty file gets a trailing newline', () => {
    assert.equal(applyEnvChanges('export A=1', { A: '2' }, []).content, 'export A=2');
    assert.equal(applyEnvChanges('', { A: '1' }, []).content, 'A=1\n');
  });

  test('backticks are safely quoted for bash auto-sourcing and duplicate keys are deduplicated', () => {
    const dup = applyEnvChanges('API_KEY=old1\nAPI_KEY=old2\n', { API_KEY: 'new`id`', BOTH: "a'b`id`" }, []);
    assert.equal(dup.content, "API_KEY='new`id`'\n\nBOTH=\"a'b\\`id\\`\"\n");
    assert.deepEqual(dup.updated, ['API_KEY']);
    assert.deepEqual(dup.added, ['BOTH']);
  });

  test('unterminated quoted values are refused instead of dropping subsequent lines', () => {
    assert.throws(() => applyEnvChanges('BROKEN="unclosed\nAPP_KEY=secret\n', { APP_ENV: 'production' }, []), /unterminated/);
  });
});

describe('shapeResponse', () => {
  const options = { revealFields: false, revealEnv: false, maxLines: 3 };

  test('lists are flattened with relationships and the next cursor', () => {
    const shaped = shapeResponse(
      {
        data: [{ id: '7', type: 'sites', attributes: { name: 'a.test' }, relationships: { server: { data: { type: 'servers', id: '2' } } }, links: {} }],
        meta: { next_cursor: null },
      },
      options,
    );
    assert.deepEqual(shaped, { items: [{ id: '7', type: 'sites', name: 'a.test', relationships: { server: '2' } }], next_cursor: null });
  });

  test('long text is cut to its last lines with a note and non-positive limits clamp safely', () => {
    const shaped = shapeResponse({ data: { id: '1', type: 'serverLogs', attributes: { content: '1\n2\n3\n4\n5\n' } } }, options);
    assert.equal(shaped.content, '3\n4\n5');
    assert.match(shaped.note, /last 3 of 5 lines/);
    assert.match(shaped.note, /untrusted server output/);
    assert.deepEqual(tailLines('a\nb', 5), { text: 'a\nb', truncated: false, totalLines: 2 });
    assert.deepEqual(tailLines('1\n2\n3\n4\n5', 0), { text: '5', truncated: true, totalLines: 5 });
    assert.deepEqual(tailLines('1\n2\n3\n4\n5', -2), { text: '5', truncated: true, totalLines: 5 });
  });

  test('nested credentials, included non-resources, webhooks, and key fields are masked', () => {
    const masked = { count: 0 };
    const shaped = shapeResponse(
      {
        data: {
          id: '1',
          type: 'deploymentWebhooks',
          attributes: {
            url: 'https://hooks.slack.com/services/T1/B2/SECRET',
            credentials: [{ username: 'u', password: 'p' }],
            api_token: 't',
            access_key: 'AKIAEXAMPLE',
            encryption_key: 'enc123',
            signing_key: 'sig123',
            dsn: 'mysql://forge:hunter2@127.0.0.1/app',
            redis_dsn: 'redis://:redispass@127.0.0.1:6379',
            git_url: 'https://ghp_secrettoken@github.com/acme/app.git',
            credential_id: 4,
            private_key: null,
          },
        },
        included: [{ password: 'supersecret', api_token: 'tok' }],
      },
      { ...options, masked },
    );
    assert.equal(shaped.url, '[masked]');
    assert.deepEqual(shaped.credentials, [{ username: 'u', password: '[masked]' }]);
    assert.equal(shaped.api_token, '[masked]');
    assert.equal(shaped.access_key, '[masked]');
    assert.equal(shaped.encryption_key, '[masked]');
    assert.equal(shaped.signing_key, '[masked]');
    assert.equal(shaped.dsn, '[masked]');
    assert.equal(shaped.redis_dsn, '[masked]');
    assert.equal(shaped.git_url, '[masked]');
    assert.equal(shaped.credential_id, 4);
    assert.equal(shaped.private_key, null);
    assert.deepEqual(shaped.included, [{ password: '[masked]', api_token: '[masked]' }]);
    assert.equal(masked.count, 11);
  });

  test('inline credentials and secrets in config/script text are redacted and untrusted resources are tagged', () => {
    const masked = { count: 0 };
    const sup = shapeResponse(
      {
        data: {
          id: '1',
          type: 'backgroundProcesses',
          attributes: {
            config: 'command=curl https://ghp_abc@github.com/org/repo\nenvironment=STRIPE_SECRET="sk_live_1"\n',
          },
        },
      },
      { revealFields: false, revealEnv: false, maxLines: 50, masked },
    );
    assert.ok(!sup.config.includes('ghp_abc'));
    assert.ok(!sup.config.includes('sk_live_1'));
    assert.match(sup.config, /https:\/\/\[masked\]@github\.com/);
    assert.match(sup.config, /environment=\[masked\]/);
    assert.equal(masked.count, 2);

    const fpm = shapeResponse(
      {
        data: {
          id: '1',
          type: 'phpPoolConfigurations',
          attributes: {
            config: 'env[APP_ENV] = production\nenv[DB_PASSWORD] = hunter2\n',
          },
        },
      },
      { revealFields: false, revealEnv: false, maxLines: 50 },
    );
    assert.match(fpm.config, /env\[APP_ENV\] = production/);
    assert.match(fpm.config, /env\[DB_PASSWORD\] = \[masked\]/);
    assert.ok(!fpm.config.includes('hunter2'));

    const dep = shapeResponse(
      {
        data: {
          id: '1',
          type: 'deployments',
          attributes: { status: 'finished', commit_message: 'fix\u{E0049}\u202Ebug' },
        },
      },
      { revealFields: false, revealEnv: false, maxLines: 50 },
    );
    assert.equal(dep.commit_message, 'fixbug');
    assert.match(dep.note, /stripped hidden Unicode control characters/);
    assert.match(dep.note, /untrusted server output/);

    // Construct synthetic provider-shaped tokens dynamically so repository secret scanners do not flag test fixtures.
    const fakeAws = 'AKIA' + 'IOSFODNN7EXAMPLE';
    const fakeGh = 'ghp_' + '1234567890abcdefghijklmno';
    const fakeStripe = 'sk_' + 'live_' + 'abcdefghijklmnopqrstuvwx';
    const fakeSlack = 'xoxb-' + '1234567890-abcdef';
    const fakeResend = 're_' + 'abcdefghijklmnopqrstuvwx';
    const fakeWebhook = 'whsec_' + 'abcdefghijklmnopqrstuvwx';
    const fakeJwt = 'eyJhbGciOiJIUzI1NiJ9.' + 'eyJzdWIiOiIxMjM0NTY3ODkwIn0.' + 'SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c';

    const log = shapeResponse(
      {
        data: {
          id: '1',
          type: 'applicationLogs',
          attributes: {
            content: [
              `\x1b[31mERROR\x1b[0m AWS=${fakeAws} GH=${fakeGh}`,
              `Stripe=${fakeStripe} Slack=${fakeSlack}`,
              'Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.secret.sig',
              'Cookie: laravel_session=supersecretcookie; Path=/',
              'GET /hook?token=tok_secret123&ok=1',
              `JWT ${fakeJwt}`,
              `Resend=${fakeResend} Webhook=${fakeWebhook}`,
              'APP_KEY=base64:c2VjcmV0LWFwcC1rZXk= DB_PASSWORD="my secret" CUSTOM_API_KEY=customsecret999',
              '-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA\n-----END RSA PRIVATE KEY-----',
            ].join('\n'),
          },
        },
      },
      { revealFields: false, revealEnv: false, maxLines: 50 },
    );
    assert.ok(!log.content.includes('\x1b'));
    for (const leaked of [
      fakeAws,
      fakeGh,
      fakeStripe,
      fakeSlack,
      'eyJhbGciOiJIUzI1NiJ9',
      'SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c',
      fakeResend,
      fakeWebhook,
      'supersecretcookie',
      'tok_secret123',
      'c2VjcmV0LWFwcC1rZXk=',
      'my secret',
      'customsecret999',
      'MIIEowIBAAKCAQEA',
    ]) {
      assert.ok(!log.content.includes(leaked), `should mask ${leaked}`);
    }
    assert.match(log.content, /GET \/hook\?token=\[masked\]&ok=1/);

    // Non-text attributes (such as cron/daemon command strings) also scrub inline secrets, and deep nesting truncates safely.
    const job = shapeResponse(
      {
        data: {
          id: '1',
          type: 'scheduledJobs',
          attributes: {
            command: `curl -H "Authorization: Bearer ${fakeGh}" https://api.example/run?api_key=secret99`,
          },
        },
      },
      { revealFields: false, revealEnv: false, maxLines: 50 },
    );
    assert.ok(!job.command.includes(fakeGh));
    assert.ok(!job.command.includes('secret99'));

    let deep = { leaf: 'ok' };
    for (let i = 0; i < 40; i += 1) deep = { nested: deep };
    const shapedDeep = shapeResponse(deep, { revealFields: false, revealEnv: false, maxLines: 50 });
    assert.ok(JSON.stringify(shapedDeep).includes('[truncated]'));
  });

  test('an empty body becomes a plain acknowledgement', () => {
    assert.deepEqual(shapeResponse(null, options), { ok: true });
  });
});

describe('filterLog', () => {
  const LARAVEL = [
    '[2026-12-19 06:59:59] production.INFO: Nightly report sent',
    '[2026-12-19 07:00:00] production.ERROR: Card declined {"exception":"[object] (App\\\\Exceptions\\\\Declined)"}',
    '#0 /home/forge/example.com/app/Services/PaymentGateway.php(42): charge()',
    '#1 {main}',
    '[2026-12-19 07:10:00] production.INFO: Cache cleared',
    '',
  ].join('\n');

  test('a match inside a stack trace keeps the whole entry and nothing else', () => {
    const result = filterLog(LARAVEL, { search: 'paymentgateway' });
    assert.deepEqual(result.text.split('\n'), LARAVEL.split('\n').slice(1, 4));
    assert.equal(result.matched, 1);
    assert.equal(result.total, 3);
  });

  test('since keeps entries from that moment on, and drops lines with no time of their own', () => {
    const result = filterLog(`stray line before any timestamp\n${LARAVEL}`, { since: Date.parse('2026-12-19T07:00:00Z') });
    assert.match(result.text, /^\[2026-12-19 07:00:00\] production\.ERROR/);
    assert.ok(!result.text.includes('Nightly report'));
    assert.ok(!result.text.includes('stray line'));
    assert.equal(result.matched, 2);
  });

  test('offsets in Laravel and Nginx access times are honoured; Nginx error times are read as UTC', () => {
    // 09:00+02:00 and 08:30+01:00 are both before 08:00 UTC; 08:05 in the error log is after it.
    const mixed = [
      '[2026-12-19T09:00:00.123456+02:00] production.ERROR: from Laravel',
      '203.0.113.9 - - [19/Dec/2026:08:30:00 +0100] "GET /checkout HTTP/2.0" 500 12',
      '2026/12/19 08:05:00 [error] 1234#1234: upstream timed out',
    ].join('\n');
    const result = filterLog(mixed, { since: Date.parse('2026-12-19T08:00:00Z') });
    assert.equal(result.text, '2026/12/19 08:05:00 [error] 1234#1234: upstream timed out');
    assert.equal(logLineTime('#0 not a timestamp'), undefined);
  });
});
