#!/usr/bin/env node

import { readFile, readdir, stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import { completedEpisode, hasHiddenLeakage, readGzip, sha256, shardFor, writeAtomic } from './dataset-v1-lib.mjs';

const args = process.argv.slice(2);
const value = (name, fallback) => { const index = args.indexOf(name); return index < 0 ? fallback : args[index + 1]; };
const outputDirectory = resolve(value('--output', 'experiments/dataset-v1/generated/preflight-output'));
const manifestPath = resolve(value('--manifest', 'experiments/dataset-v1/generated/dataset-v1-preflight-manifest.json'));
const shards = Number(value('--shards', 1)); const shardIndex = Number(value('--shard-index', 0));
const manifest = JSON.parse(await readFile(manifestPath, 'utf8')); const selected = manifest.episodes.filter((episode) => shardFor(episode.sourceEpisodeId, shards) === shardIndex); const shardLabel = `shard-${String(shardIndex).padStart(3, '0')}`;
const failures = []; const scientificHashes = {}; const totals = { episodes: 0, checkpoints: 0, branches: 0, horizonRows: 0, exactHorizonRows: 0, censoredHorizonRows: 0, compressedBytes: 0, uncompressedBytes: 0 };
for (const episode of selected) {
  const directory = resolve(outputDirectory, 'shards', shardLabel, 'episodes', episode.sourceEpisodeId);
  try {
    if (!await completedEpisode(directory)) throw new Error('missing or invalid COMPLETE marker');
    const [metadata, integrity, complete] = await Promise.all(['episode.json', 'integrity.json', 'COMPLETE'].map(async (name) => JSON.parse(await readFile(resolve(directory, name), 'utf8'))));
    for (const [key, filename] of [['trajectory', 'trajectory.jsonl.gz'], ['checkpoints', 'checkpoints.json.gz'], ['branchOutcomes', 'branch_outcomes.csv.gz']]) {
      const compressed = await readFile(resolve(directory, filename)); if (sha256(compressed) !== metadata.files[key].sha256) throw new Error(`${filename} checksum mismatch`); const raw = await readGzip(resolve(directory, filename)); if (Buffer.byteLength(raw) !== metadata.files[key].uncompressedBytes || sha256(raw) !== metadata.files[key].uncompressedSha256) throw new Error(`${filename} uncompressed checksum mismatch`); totals.compressedBytes += compressed.length; totals.uncompressedBytes += Buffer.byteLength(raw);
      if (key === 'trajectory') { const trajectory = raw.trim().split('\n').map((line) => JSON.parse(line)); if (hasHiddenLeakage(trajectory)) throw new Error('hidden lag leakage in trajectory'); if (!trajectory.every((row, index) => index === 0 || row.simulationTime > trajectory[index - 1].simulationTime)) throw new Error('non-causal trajectory order'); }
      if (key === 'checkpoints') { const checkpoints = JSON.parse(raw); if (checkpoints.length !== metadata.collectionSummary.actualCheckpointCount) throw new Error('checkpoint count mismatch'); for (const checkpoint of checkpoints) { if (checkpoint.snapshot.affectedResponseLagDroneIds.length !== episode.affectedCount) throw new Error('affected subset count mismatch'); if (checkpoint.snapshot.timeSeries.some((row) => row.time > checkpoint.checkpointTime + 1e-9)) throw new Error('future data in checkpoint history'); } }
    }
    if (!integrity.passed || integrity.scientificHash !== complete.scientificHash) throw new Error('scientific integrity mismatch');
    scientificHashes[episode.sourceEpisodeId] = integrity.scientificHash; totals.episodes += 1; totals.checkpoints += metadata.collectionSummary.actualCheckpointCount; totals.branches += integrity.branchCount; totals.horizonRows += integrity.horizonRowCount; totals.exactHorizonRows += integrity.exactHorizonRows; totals.censoredHorizonRows += integrity.censoredHorizonRows;
  } catch (error) { failures.push({ sourceEpisodeId: episode.sourceEpisodeId, message: error instanceof Error ? error.message : String(error) }); }
}
const outputBytes = async (directory) => { let bytes = 0; for (const entry of await readdir(directory, { withFileTypes: true })) { const path = resolve(directory, entry.name); bytes += entry.isDirectory() ? await outputBytes(path) : (await stat(path)).size; } return bytes; };
const report = { verdict: failures.length ? 'FAIL' : 'PASS', manifestHash: manifest.manifestHash, shardIndex, shards, expectedEpisodes: selected.length, totals, compressionRatio: totals.uncompressedBytes / Math.max(1, totals.compressedBytes), totalOutputBytes: await outputBytes(outputDirectory), scientificHashes, failures };
await writeAtomic(resolve(outputDirectory, 'audit', `${shardLabel}-verification.json`), `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify(report, null, 2));
if (failures.length) process.exitCode = 1;
