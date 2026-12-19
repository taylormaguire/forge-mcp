#!/usr/bin/env node
// Copies non-TypeScript assets into dist and marks the entry point executable.
import { chmodSync, cpSync, mkdirSync } from 'node:fs';

mkdirSync('dist/generated', { recursive: true });
cpSync('src/generated/operations.json', 'dist/generated/operations.json');
chmodSync('dist/index.js', 0o755);
