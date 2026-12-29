#!/usr/bin/env node
// Downloads the current Forge OpenAPI spec so the operation registry can be rebuilt.
import { mkdirSync, writeFileSync } from 'node:fs';

const rawUrl = (process.env.FORGE_SPEC_URL ?? 'https://forge.laravel.com/api/docs.openapi').trim();
const parsed = new URL(rawUrl);
if (parsed.protocol !== 'https:' || parsed.username !== '' || parsed.password !== '') {
  console.error(`Refusing unsafe FORGE_SPEC_URL "${rawUrl}": must use https:// without embedded credentials.`);
  process.exit(1);
}
const response = await fetch(parsed, { redirect: 'error', headers: { Accept: 'application/json' } });
if (!response.ok) {
  console.error(`Could not download ${parsed.href}: HTTP ${response.status}`);
  process.exit(1);
}
const text = await response.text();
JSON.parse(text);
mkdirSync('spec', { recursive: true });
writeFileSync('spec/forge-openapi.json', text);
console.log(`Saved spec/forge-openapi.json (${(text.length / 1024).toFixed(0)} KB)`);
