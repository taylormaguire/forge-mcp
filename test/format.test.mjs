// Unit tests for .env handling and response shaping.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { applyEnvChanges, maskEnv, shapeResponse, tailLines } from '../dist/format.js';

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

  test('long text is cut to its last lines with a note', () => {
    const shaped = shapeResponse({ data: { id: '1', type: 'serverLogs', attributes: { content: '1\n2\n3\n4\n5\n' } } }, options);
    assert.equal(shaped.content, '3\n4\n5');
    assert.match(shaped.note, /last 3 of 5 lines/);
    assert.deepEqual(tailLines('a\nb', 5), { text: 'a\nb', truncated: false, totalLines: 2 });
  });

  test('nested credentials are masked and counted', () => {
    const masked = { count: 0 };
    const shaped = shapeResponse(
      { data: { id: '1', type: 'x', attributes: { credentials: [{ username: 'u', password: 'p' }], api_token: 't', credential_id: 4, private_key: null } } },
      { ...options, masked },
    );
    assert.deepEqual(shaped.credentials, [{ username: 'u', password: '[masked]' }]);
    assert.equal(shaped.api_token, '[masked]');
    assert.equal(shaped.credential_id, 4);
    assert.equal(shaped.private_key, null);
    assert.equal(masked.count, 2);
  });

  test('an empty body becomes a plain acknowledgement', () => {
    assert.deepEqual(shapeResponse(null, options), { ok: true });
  });
});
