import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const packageDirectory = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const entryFile = resolve(packageDirectory, 'index.mjs');
const outputFile = resolve(packageDirectory, 'dist', 'index.mjs');

mkdirSync(dirname(outputFile), { recursive: true });

await build({
  entryPoints: [entryFile],
  outfile: outputFile,
  bundle: true,
  format: 'esm',
  platform: 'neutral',
  target: ['es2022', 'node20'],
  mainFields: ['module', 'main'],
  minify: false,
  banner: {
    js: '/*! @codepawlhq/crucible-scene-v2, MIT License, Copyright (c) 2026 CodePawl. */',
  },
});

console.log(`Built ${outputFile}`);
