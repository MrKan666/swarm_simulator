#!/usr/bin/env node

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { generateDatasetManifest } from './dataset-v1-lib.mjs';

const args = process.argv.slice(2);
const value = (name, fallback) => { const index = args.indexOf(name); return index < 0 ? fallback : args[index + 1]; };
const kind = args.includes('--preflight') ? 'preflight' : args.includes('--equivalence') ? 'equivalence' : 'full';
const designPath = resolve(value('--design', 'experiments/dataset-v1/dataset-design-v1.json'));
const defaultName = kind === 'full' ? 'dataset-v1-manifest.json' : `dataset-v1-${kind}-manifest.json`;
const outputPath = resolve(value('--output', `experiments/dataset-v1/generated/${defaultName}`));
const design = JSON.parse(await readFile(designPath, 'utf8'));
const manifest = generateDatasetManifest(design, kind);
await mkdir(dirname(outputPath), { recursive: true });
await writeFile(outputPath, `${JSON.stringify(manifest, null, 2)}\n`);
console.log(JSON.stringify({ kind, outputPath, requestedSourceEpisodes: manifest.requestedSourceEpisodes, manifestHash: manifest.manifestHash }, null, 2));
