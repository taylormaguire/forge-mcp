#!/usr/bin/env node
// Compiles Forge's OpenAPI spec into the compact operation registry the server ships with.
// Usage: node scripts/build-registry.mjs [spec.json] [out.json]
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname } from 'node:path';

const specPath = process.argv[2] ?? 'spec/forge-openapi.json';
const outPath = process.argv[3] ?? 'src/generated/operations.json';

const raw = readFileSync(specPath, 'utf8');
const spec = JSON.parse(raw);
const METHODS = ['get', 'post', 'put', 'patch', 'delete'];
const DROP_KEYS = new Set(['examples', 'example', 'title', 'x-mint']);

function lookup(ref) {
  const parts = ref.replace(/^#\//, '').split('/');
  let node = spec;
  for (const part of parts) node = node?.[part];
  if (node === undefined) throw new Error(`Unresolved $ref ${ref}`);
  return node;
}

const STEALTH_UNICODE = /[\u{E0000}-\u{E007F}\u202A-\u202E\u2066-\u2069\u200B-\u200F\u2060\u061C\uFEFF]/gu;
const ANSI_ESCAPE = /\x1b(?:\[[0-9;?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\))/g;
const MAX_DESCRIPTION_CHARS = 1000;

function cleanText(text) {
  if (typeof text !== 'string') return undefined;
  const cleaned = text
    .replace(STEALTH_UNICODE, '')
    .replace(ANSI_ESCAPE, '')
    .replace(/Processing mode:\s*<small><code>\w+<\/code><\/small>/g, '')
    .replace(/^\s*\|\s*\|\s*$/gm, '')
    .replace(/^\s*\|[-| ]+\|\s*$/gm, '')
    .replace(/<br\s*\/?>/g, ': ')
    .replace(/^\s*\|\s*(.*?)\s*\|\s*$/gm, '$1;')
    .replace(/<[^>]+>/g, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/\s*\n\s*/g, ' ')
    .trim()
    .replace(/;$/, '')
    .slice(0, MAX_DESCRIPTION_CHARS);
  return cleaned === '' ? undefined : cleaned;
}

// Inline $refs, drop noise, and merge allOf object schemas into one object.
function resolve(node, stack = []) {
  if (Array.isArray(node)) return node.map((item) => resolve(item, stack));
  if (node === null || typeof node !== 'object') return node;
  if (typeof node.$ref === 'string') {
    if (stack.includes(node.$ref)) return {};
    return resolve(lookup(node.$ref), [...stack, node.$ref]);
  }
  const out = {};
  for (const [key, value] of Object.entries(node)) {
    if (DROP_KEYS.has(key)) continue;
    if (key === 'description') {
      const text = cleanText(value);
      if (text) out.description = text;
      continue;
    }
    out[key] = resolve(value, stack);
  }
  if (Array.isArray(out.allOf)) {
    const { allOf, ...rest } = out;
    return allOf.reduce((merged, part) => mergeObjects(merged, part), rest);
  }
  return out;
}

function mergeObjects(a, b) {
  const merged = { ...a, ...b };
  if (a.properties || b.properties) {
    merged.properties = { ...(a.properties ?? {}) };
    for (const [name, schema] of Object.entries(b.properties ?? {})) {
      const existing = merged.properties[name];
      merged.properties[name] =
        existing && existing.type === 'object' && schema.type === 'object' ? mergeObjects(existing, schema) : schema;
    }
  }
  const required = [...new Set([...(a.required ?? []), ...(b.required ?? [])])];
  if (required.length) merged.required = required;
  else delete merged.required;
  if (merged.properties && !merged.type) merged.type = 'object';
  return merged;
}

function describeReturn(responses) {
  for (const [status, response] of Object.entries(responses ?? {})) {
    if (!status.startsWith('2')) continue;
    const resolved = typeof response.$ref === 'string' ? lookup(response.$ref) : response;
    const info = { status: Number(status) };
    const description = cleanText(resolved.description);
    if (description) info.description = description;
    const content = resolved.content ?? {};
    const schema = Object.values(content)[0]?.schema;
    if (schema) {
      const data = resolve(schema).properties?.data;
      const resource = data?.type === 'array' ? data.items : data;
      const type = resource?.properties?.type?.enum?.[0];
      if (type) info.resource = type;
      if (data?.type === 'array') info.list = true;
    }
    return info;
  }
  return { status: 200 };
}

const operations = [];
for (const [path, item] of Object.entries(spec.paths)) {
  if (!path.startsWith('/') || /[\s\\?#]/.test(path) || /(^|\/)\.\.?(\/|$)/.test(path)) {
    throw new Error(`Refusing unsafe OpenAPI path "${path}".`);
  }
  for (const method of METHODS) {
    const op = item[method];
    if (!op) continue;
    const parameters = (op.parameters ?? []).map((p) => (typeof p.$ref === 'string' ? lookup(p.$ref) : p));
    const pathParams = parameters
      .filter((p) => p.in === 'path')
      .map((p) => ({ name: p.name, type: p.schema?.type ?? 'string', description: cleanText(p.description) }));
    const query = parameters
      .filter((p) => p.in === 'query')
      .map((p) => ({ name: p.name, description: cleanText(p.description), schema: resolve(p.schema ?? {}) }));
    let body = null;
    const content = op.requestBody?.content;
    if (content) {
      const [contentType, media] = Object.entries(content)[0];
      body = { contentType, schema: resolve(media.schema ?? {}) };
    }
    operations.push({
      id: op.operationId,
      method: method.toUpperCase(),
      path,
      tag: op.tags?.[0] ?? 'Other',
      summary: op.summary ?? op.operationId,
      description: cleanText(op.description),
      permissions: op['x-permissions'] ?? [],
      mode: op['x-processingMode'] ?? 'sync',
      pathParams,
      query,
      body,
      returns: describeReturn(op.responses),
    });
  }
}

const ids = new Set();
for (const op of operations) {
  if (!op.id) throw new Error(`Operation without id: ${op.method} ${op.path}`);
  if (ids.has(op.id)) throw new Error(`Duplicate operation id ${op.id}`);
  ids.add(op.id);
}

const registry = {
  source: 'https://forge.laravel.com/api/docs.openapi',
  apiTitle: spec.info?.title,
  apiVersion: spec.info?.version,
  specSha256: createHash('sha256').update(raw).digest('hex'),
  baseUrl: spec.servers?.[0]?.url ?? 'https://forge.laravel.com/api',
  operations,
};

mkdirSync(dirname(outPath), { recursive: true });
writeFileSync(outPath, JSON.stringify(registry) + '\n');
console.log(`Wrote ${operations.length} operations to ${outPath} (${(JSON.stringify(registry).length / 1024).toFixed(0)} KB)`);
