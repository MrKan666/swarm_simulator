#!/usr/bin/env node

import { execFileSync, spawn } from 'node:child_process';
import { mkdir, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { createRunnerRuntime } from './experiment-runner-lib.mjs';
import { collectDatasetEpisode, completedEpisode, datasetProvenance, gitMetadata, shardFor, validateDatasetManifest, writeAtomic } from './dataset-v1-lib.mjs';

const args = process.argv.slice(2);
const has = (name) => args.includes(name);
const value = (name, fallback) => { const index = args.indexOf(name); return index < 0 ? fallback : args[index + 1]; };
const integer = (name, fallback) => { const result = Number(value(name, fallback)); if (!Number.isInteger(result)) throw new Error(`${name} must be an integer.`); return result; };
const manifestPath = resolve(value('--manifest', 'experiments/dataset-v1/generated/dataset-v1-manifest.json'));
const designPath = resolve(value('--design', 'experiments/dataset-v1/dataset-design-v1.json'));
const outputDirectory = resolve(value('--output', 'dataset_v1_output'));
const workers = integer('--workers', 1);
const shards = integer('--shards', 1);
const shardIndex = integer('--shard-index', 0);
const internalWorker = has('--internal-worker');
const workerIndex = integer('--worker-index', 0);
if (workers < 1 || shards < 1 || shardIndex < 0 || shardIndex >= shards || workerIndex < 0 || workerIndex >= workers) throw new Error('Invalid worker/shard configuration.');
const [manifest, design] = await Promise.all([manifestPath, designPath].map(async (path) => JSON.parse(await readFile(path, 'utf8'))));
validateDatasetManifest(manifest, design);
const selectedForShard = manifest.episodes.filter((episode) => shardFor(episode.sourceEpisodeId, shards) === shardIndex);
const shardLabel = `shard-${String(shardIndex).padStart(3, '0')}`;

if (has('--dry-run')) {
  console.log(JSON.stringify({ manifestPath, manifestHash: manifest.manifestHash, datasetId: manifest.datasetId, kind: manifest.kind, totalEpisodes: manifest.episodes.length, selectedShardEpisodes: selectedForShard.length, workers, shards, shardIndex, outputDirectory }, null, 2));
  process.exit(0);
}

const memoryRss = (pid) => { try { const value = Number(execFileSync('ps', ['-o', 'rss=', '-p', String(pid)], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()); return Number.isFinite(value) ? value * 1024 : 0; } catch { return 0; } };

if (internalWorker) {
  const runtime = await createRunnerRuntime(); const report = { workerIndex, completed: 0, skipped: 0, failures: [], totals: { checkpoints: 0, branches: 0, horizonRows: 0, sourceSimulatedSeconds: 0, branchSimulatedSeconds: 0, compressedBytes: 0, uncompressedBytes: 0, censoredHorizonRows: 0 } };
  try {
    const owned = selectedForShard.filter((episode) => shardFor(episode.sourceEpisodeId, workers) === workerIndex);
    for (const episode of owned) {
      const episodeDirectory = resolve(outputDirectory, 'shards', shardLabel, 'episodes', episode.sourceEpisodeId);
      try {
        const complete = await completedEpisode(episodeDirectory);
        if (complete && has('--resume') && !has('--force')) { report.skipped += 1; continue; }
        if (complete && !has('--force')) throw new Error('episode already complete; use --resume to skip or --force to recalculate');
        const result = await collectDatasetEpisode(runtime, manifest, episode, episodeDirectory); report.completed += 1;
        report.totals.checkpoints += result.checkpointCount; report.totals.branches += result.branchCount; report.totals.horizonRows += result.horizonRowCount; report.totals.sourceSimulatedSeconds += result.sourceSimulatedSeconds; report.totals.branchSimulatedSeconds += result.branchSimulatedSeconds; report.totals.compressedBytes += result.compressedBytes; report.totals.uncompressedBytes += result.uncompressedBytes; report.totals.censoredHorizonRows += result.censoredHorizonRows;
      } catch (error) { report.failures.push({ sourceEpisodeId: episode.sourceEpisodeId, message: error instanceof Error ? error.message : String(error) }); }
    }
    await writeAtomic(resolve(outputDirectory, 'provenance', 'workers', `${shardLabel}-worker-${String(workerIndex).padStart(3, '0')}.json`), `${JSON.stringify(report, null, 2)}\n`);
  } finally { await runtime.close(); }
  if (report.failures.length) process.exitCode = 1;
} else {
  const git = gitMetadata();
  if (has('--canonical') && git.gitDirty) throw new Error('Canonical collection requires a clean Git worktree.');
  if (git.gitDirty && !has('--allow-dirty')) throw new Error('Dirty worktree: development collection requires explicit --allow-dirty; canonical collection requires clean Git.');
  await mkdir(resolve(outputDirectory, 'provenance', 'workers'), { recursive: true });
  await writeAtomic(resolve(outputDirectory, 'manifest', 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  await writeAtomic(resolve(outputDirectory, 'design', 'dataset-design-v1.json'), `${JSON.stringify(design, null, 2)}\n`);
  const runtime = await createRunnerRuntime(); const provenance = { ...datasetProvenance(runtime, manifest), canonical: has('--canonical'), allowDirty: has('--allow-dirty'), startedAt: new Date().toISOString(), workers, shards, shardIndex }; await runtime.close();
  await writeAtomic(resolve(outputDirectory, 'provenance', `${shardLabel}.json`), `${JSON.stringify(provenance, null, 2)}\n`);
  const wallStart = performance.now(); const children = []; const workerPeakRss = new Map(); let parentPeakRss = process.memoryUsage().rss; let totalPeakRss = parentPeakRss;
  for (let index = 0; index < workers; index += 1) {
    const childArgs = [resolve('scripts/run-dataset-v1.mjs'), '--internal-worker', '--manifest', manifestPath, '--design', designPath, '--output', outputDirectory, '--workers', String(workers), '--worker-index', String(index), '--shards', String(shards), '--shard-index', String(shardIndex)];
    for (const flag of ['--resume', '--force', '--quiet', '--allow-dirty']) if (has(flag)) childArgs.push(flag);
    children.push(spawn(process.execPath, childArgs, { cwd: resolve('.'), stdio: has('--quiet') ? ['ignore', 'ignore', 'inherit'] : 'inherit' }));
  }
  const sample = () => { parentPeakRss = Math.max(parentPeakRss, process.memoryUsage().rss); let total = process.memoryUsage().rss; for (const child of children) { const rss = memoryRss(child.pid); workerPeakRss.set(child.pid, Math.max(workerPeakRss.get(child.pid) ?? 0, rss)); total += rss; } totalPeakRss = Math.max(totalPeakRss, total); };
  sample(); const timer = setInterval(sample, 250);
  const exitCodes = await Promise.all(children.map((child) => new Promise((resolveExit) => { child.once('exit', (code) => resolveExit(code ?? 1)); child.once('error', () => resolveExit(1)); })));
  clearInterval(timer); sample();
  const workerReports = [];
  for (let index = 0; index < workers; index += 1) {
    try {
      workerReports.push(JSON.parse(await readFile(resolve(outputDirectory, 'provenance', 'workers', `${shardLabel}-worker-${String(index).padStart(3, '0')}.json`), 'utf8')));
    } catch (error) {
      workerReports.push({ workerIndex: index, completed: 0, skipped: 0, failures: [{ sourceEpisodeId: null, message: `worker report missing or invalid: ${error instanceof Error ? error.message : String(error)}` }], totals: { checkpoints: 0, branches: 0, horizonRows: 0, sourceSimulatedSeconds: 0, branchSimulatedSeconds: 0, compressedBytes: 0, uncompressedBytes: 0, censoredHorizonRows: 0 } });
    }
  }
  const sum = (key) => workerReports.reduce((total, report) => total + report.totals[key], 0);
  const summary = { datasetId: manifest.datasetId, manifestHash: manifest.manifestHash, shardIndex, shards, workers, requestedEpisodes: selectedForShard.length, completed: workerReports.reduce((total, report) => total + report.completed, 0), skipped: workerReports.reduce((total, report) => total + report.skipped, 0), failures: workerReports.flatMap((report) => report.failures), totals: { checkpoints: sum('checkpoints'), branches: sum('branches'), horizonRows: sum('horizonRows'), sourceSimulatedSeconds: sum('sourceSimulatedSeconds'), branchSimulatedSeconds: sum('branchSimulatedSeconds'), compressedBytes: sum('compressedBytes'), uncompressedBytes: sum('uncompressedBytes'), censoredHorizonRows: sum('censoredHorizonRows') }, performance: { wallClockSeconds: (performance.now() - wallStart) / 1000, episodesPerSecond: selectedForShard.length / Math.max((performance.now() - wallStart) / 1000, 1e-9), parentPeakRssBytes: parentPeakRss, workerPeakRssBytes: [...workerPeakRss.values()], totalPeakRssBytes: totalPeakRss }, finishedAt: new Date().toISOString(), exitCodes };
  await writeAtomic(resolve(outputDirectory, 'summaries', `${shardLabel}-summary.json`), `${JSON.stringify(summary, null, 2)}\n`);
  if (!has('--quiet')) console.log(JSON.stringify(summary, null, 2));
  if (exitCodes.some((code) => code !== 0) || summary.failures.length) process.exitCode = 1;
}
