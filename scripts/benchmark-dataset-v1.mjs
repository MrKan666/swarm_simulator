#!/usr/bin/env node

import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { writeAtomic } from './dataset-v1-lib.mjs';

const preflightPath = resolve('experiments/dataset-v1/generated/preflight-output/summaries/shard-000-summary.json');
const verificationPath = resolve('experiments/dataset-v1/generated/preflight-output/audit/shard-000-verification.json');
const onePath = resolve('dataset_v1_validation/parallel-equivalence/workers-1/summaries/shard-000-summary.json');
const fourPath = resolve('dataset_v1_validation/parallel-equivalence/workers-4/summaries/shard-000-summary.json');
const [preflight, verification, one, four] = await Promise.all([preflightPath, verificationPath, onePath, fourPath].map(async (path) => JSON.parse(await readFile(path, 'utf8'))));
const wall = preflight.performance.wallClockSeconds;
const totals = preflight.totals;
const measured = {
  workers: preflight.workers,
  sourceEpisodes: preflight.completed,
  wallClockSeconds: wall,
  sourceSimulatedSeconds: totals.sourceSimulatedSeconds,
  branchSimulatedSeconds: totals.branchSimulatedSeconds,
  episodesPerSecond: preflight.completed / wall,
  checkpointsPerSecond: totals.checkpoints / wall,
  branchesPerSecond: totals.branches / wall,
  horizonRowsPerSecond: totals.horizonRows / wall,
  parentPeakRssBytes: preflight.performance.parentPeakRssBytes,
  workerPeakRssBytes: preflight.performance.workerPeakRssBytes,
  totalPeakRssBytes: preflight.performance.totalPeakRssBytes,
  compressedBytes: totals.compressedBytes,
  uncompressedBytes: totals.uncompressedBytes,
  totalOutputBytes: verification.totalOutputBytes,
  bytesPerSourceEpisode: verification.totalOutputBytes / preflight.completed,
  compressedBytesPerCheckpoint: totals.compressedBytes / totals.checkpoints,
  compressedBytesPerBranch: totals.compressedBytes / totals.branches,
  compressionRatio: verification.compressionRatio,
};
const speedupAt4 = one.performance.wallClockSeconds / four.performance.wallClockSeconds;
const efficiencyAt4 = speedupAt4 / 4;
const full = { sourceEpisodes: 15000, maxCheckpoints: 225000, maxBranches: 4275000, maxHorizonRows: 21375000 };
const workloadScale = full.maxBranches / totals.branches;
const baseProjectedSecondsAt4 = wall * workloadScale;
const projections = [1, 4, 8, 12, 16].map((workers) => {
  const relativeToFour = workers === 1 ? 1 / speedupAt4 : workers / 4;
  const diminishingFactor = workers <= 4 ? relativeToFour : relativeToFour ** 0.78;
  const seconds = baseProjectedSecondsAt4 / diminishingFactor;
  return { workers, kind: 'projection-not-measured-full-run', runtimeSeconds: seconds, runtimeHours: seconds / 3600, runtimeDays: seconds / 86400 };
});
const report = {
  verdict: verification.verdict,
  methodology: {
    baseline: '40-episode preflight measured with 4 workers; full workload scaled by actual branches to the 4,275,000-branch upper bound',
    workerScaling: '1-vs-4 worker tiny equivalence benchmark anchors low-end speedup; >4 uses a conservative sublinear exponent of 0.78',
    warning: 'These are rough projections, not measured full-dataset runtimes. Episode mix, I/O, CPU topology, and memory pressure can materially change them.',
  },
  measuredPreflight: measured,
  measuredEquivalenceScaling: { oneWorkerSeconds: one.performance.wallClockSeconds, fourWorkerSeconds: four.performance.wallClockSeconds, speedupAt4, efficiencyAt4 },
  fullDatasetUpperBound: full,
  projectedStorage: { totalOutputBytes: measured.bytesPerSourceEpisode * full.sourceEpisodes, basis: 'preflight total bytes/source episode × 15,000' },
  runtimeProjections: projections,
};
await writeAtomic(resolve('dataset_v1_validation/performance-benchmark.json'), `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify(report, null, 2));
