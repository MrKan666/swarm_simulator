#!/usr/bin/env node

import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { validateDatasetManifest } from './dataset-v1-lib.mjs';

const args = process.argv.slice(2);
const value = (name, fallback) => { const index = args.indexOf(name); return index < 0 ? fallback : args[index + 1]; };
const manifestPath = resolve(value('--manifest', 'experiments/dataset-v1/generated/dataset-v1-manifest.json'));
const designPath = resolve(value('--design', 'experiments/dataset-v1/dataset-design-v1.json'));
const [manifest, design] = await Promise.all([manifestPath, designPath].map(async (path) => JSON.parse(await readFile(path, 'utf8'))));
const result = validateDatasetManifest(manifest, design);
console.log(JSON.stringify({ manifestPath, manifestHash: manifest.manifestHash, ...result }, null, 2));
