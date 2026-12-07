import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createRunnerRuntime, executeBatch, resolveBatchManifest } from './experiment-runner-lib.mjs';

const temporaryOutput = await mkdtemp(join(tmpdir(), 'swarm-batch-smoke-'));
const runtime = await createRunnerRuntime();
try {
  const manifest = {
    version: 1,
    batchId: 'performance-smoke',
    outputDirectory: temporaryOutput,
    description: 'EXAMPLE/SMOKE ONLY — not a scientific benchmark.',
    defaults: {
      scenario: 'builtin-open-field',
      seed: 901,
      sharedCommand: 0.7,
      durationLimit: 2,
      responseLag: { enabled: false, nominalLag: 0, degradedLag: 0, affectedFraction: 0, changeTime: 0 },
    },
    matrix: { robotCounts: [16, 32, 48] },
  };
  const resolved = await resolveBatchManifest(runtime, manifest);
  const execution = await executeBatch(runtime, resolved, { force: true, quiet: true });
  if (execution.summary.errors) throw new Error(`${execution.summary.errors} smoke runs failed.`);
  const report = {
    description: 'Sequential runner smoke test; timings are machine-specific and are not research benchmark results.',
    recordedAt: new Date().toISOString(),
    nodeVersion: process.version,
    fixedTimeStep: runtime.dt,
    runs: execution.results.map((item, index) => ({
      robotCount: resolved.resolvedRuns[index].config.droneCount,
      simulationSeconds: item.provenance.simulationSeconds,
      wallClockSeconds: item.provenance.wallClockSeconds,
      simulationToWallClockRatio: item.provenance.simulationToWallClockRatio,
      status: item.status.status,
    })),
  };
  const reportDirectory = resolve('batch_runner_validation');
  await mkdir(reportDirectory, { recursive: true });
  await writeFile(resolve(reportDirectory, 'performance-smoke.json'), `${JSON.stringify(report, null, 2)}\n`);
  console.log(JSON.stringify(report, null, 2));
} finally {
  await runtime.close();
  await rm(temporaryOutput, { recursive: true, force: true });
}
