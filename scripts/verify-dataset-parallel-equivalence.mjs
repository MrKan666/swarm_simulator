#!/usr/bin/env node

import { execFileSync } from 'node:child_process';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const manifest = resolve('experiments/dataset-v1/generated/dataset-v1-equivalence-manifest.json');
const root = resolve('dataset_v1_validation/parallel-equivalence'); const sequential = resolve(root, 'workers-1'); const parallel = resolve(root, 'workers-4');
await rm(root, { recursive: true, force: true }); await mkdir(root, { recursive: true });
const run = (output, workers) => execFileSync(process.execPath, [resolve('scripts/run-dataset-v1.mjs'), '--manifest', manifest, '--output', output, '--workers', String(workers), '--allow-dirty', '--force', '--quiet'], { cwd: resolve('.'), stdio: 'inherit' });
const verify = (output) => execFileSync(process.execPath, [resolve('scripts/verify-dataset-v1.mjs'), '--manifest', manifest, '--output', output], { cwd: resolve('.'), encoding: 'utf8' });
run(sequential, 1); run(parallel, 4); verify(sequential); verify(parallel);
const hashes = async (output) => { const result = {}; const manifestDocument = JSON.parse(await readFile(manifest, 'utf8')); for (const episode of manifestDocument.episodes) { const integrity = JSON.parse(await readFile(resolve(output, 'shards', 'shard-000', 'episodes', episode.sourceEpisodeId, 'integrity.json'), 'utf8')); result[episode.sourceEpisodeId] = integrity.scientificHash; } return result; };
const left = await hashes(sequential); const right = await hashes(parallel); const mismatches = Object.keys(left).filter((key) => left[key] !== right[key]); const report = { verdict: mismatches.length ? 'FAIL' : 'PASS', episodeCount: Object.keys(left).length, sequentialWorkers: 1, parallelWorkers: 4, canonicalScientificHashesEqual: mismatches.length === 0, mismatches };
await writeFile(resolve(root, 'equivalence-report.json'), `${JSON.stringify(report, null, 2)}\n`); console.log(JSON.stringify(report, null, 2)); if (mismatches.length) process.exitCode = 1;
