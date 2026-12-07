import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  canonicalJson,
  createRunnerRuntime,
  executeBatch,
  executeResolvedRun,
  resolveBatchManifest,
  resolveSingleConfig,
  runResolvedInMemory,
} from './experiment-runner-lib.mjs';

const tempRoot = await mkdtemp(join(tmpdir(), 'swarm-batch-runner-'));
const runtime = await createRunnerRuntime();
let assertions = 0;
const check = (condition, message) => { assert.ok(condition, message); assertions += 1; };
const equal = (actual, expected, message) => { assert.deepStrictEqual(actual, expected, message); assertions += 1; };
const physicsResult = (result) => { const copy = structuredClone(result); delete copy.experimentId; return copy; };

const baseRun = (overrides = {}) => ({
  scenario: 'builtin-open-field',
  seed: 123,
  robotCount: 4,
  sharedCommand: 0.37,
  durationLimit: 1,
  metricsSamplingHz: 10,
  responseLag: { enabled: true, nominalLag: 0.1, degradedLag: 0.4, affectedFraction: 0.5, subsetSeed: 999, changeTime: 0.3, recoveryTime: 0.8 },
  ...overrides,
});

const singleDocument = (outputDirectory, run = baseRun(), batchId = 'single-validation') => ({ version: 1, batchId, outputDirectory, run });
const batchDocument = (outputDirectory, runs, batchId = 'batch-validation') => ({ version: 1, batchId, outputDirectory, runs });

try {
  // Single runner execution must be exactly the direct engine execution.
  const single = await resolveSingleConfig(runtime, singleDocument(join(tempRoot, 'single')));
  const resolvedRun = single.resolvedRuns[0];
  const runnerExecution = await runResolvedInMemory(runtime, resolvedRun);
  const directEngine = new runtime.ExperimentEngine(resolvedRun.config, resolvedRun.initialState);
  directEngine.start();
  while (directEngine.status === 'RUNNING') directEngine.step();
  equal(runnerExecution.result, directEngine.createResult(), 'runner result differs from direct ExperimentEngine result');
  equal(runnerExecution.result.timeSeries, directEngine.timeSeries, 'runner sampled time series differs from direct engine');

  const explicitSubset = await resolveSingleConfig(runtime, singleDocument(join(tempRoot, 'explicit-subset'), baseRun({ responseLag: { enabled: true, nominalLag: 0, degradedLag: 0.5, affectedFraction: 1, affectedDroneIds: [1, 3], changeTime: 0 } }), 'explicit-subset'));
  const explicitSubsetEngine = new runtime.ExperimentEngine(explicitSubset.resolvedRuns[0].config, explicitSubset.resolvedRuns[0].initialState);
  equal(explicitSubsetEngine.snapshot().affectedResponseLagDroneIds, [1, 3], 'explicit lag subset was not preserved');

  // Same run in separate output roots must produce identical scientific output.
  const repeatA = await executeResolvedRun(runtime, resolvedRun, join(tempRoot, 'repeat-a'), { quiet: true });
  const repeatB = await executeResolvedRun(runtime, resolvedRun, join(tempRoot, 'repeat-b'), { quiet: true });
  equal(repeatA.result, repeatB.result, 'same-runtime repeatability failed');

  // Batch entries must match the same entries run individually.
  const cases = [baseRun({ seed: 7, sharedCommand: 0.2 }), baseRun({ seed: 8, sharedCommand: 0.37 }), baseRun({ seed: 9, sharedCommand: 1 })];
  const resolvedBatch = await resolveBatchManifest(runtime, batchDocument(join(tempRoot, 'batch-vs-individual'), cases));
  const batchExecution = await executeBatch(runtime, resolvedBatch, { quiet: true });
  for (let index = 0; index < cases.length; index += 1) {
    const individual = await resolveSingleConfig(runtime, singleDocument(join(tempRoot, `individual-${index}`), cases[index], `individual-${index}`));
    const individualExecution = await runResolvedInMemory(runtime, individual.resolvedRuns[0]);
    equal(physicsResult(batchExecution.results[index].result), physicsResult(individualExecution.result), `batch run ${index} differs from individual execution`);
  }

  // Snapshot save/restore must reproduce the uninterrupted suffix.
  const snapshotSource = await resolveSingleConfig(runtime, singleDocument(join(tempRoot, 'snapshot-source'), baseRun({ snapshotAtSeconds: [0.5] }), 'snapshot-source'));
  const sourceExecution = await runResolvedInMemory(runtime, snapshotSource.resolvedRuns[0]);
  const snapshotPath = join(tempRoot, 'restore-source.json');
  await writeFile(snapshotPath, `${JSON.stringify(sourceExecution.snapshots[0].snapshot, null, 2)}\n`);
  const restored = await resolveSingleConfig(runtime, singleDocument(join(tempRoot, 'restored'), baseRun({ restoreSnapshot: snapshotPath }), 'restored'));
  const restoredExecution = await runResolvedInMemory(runtime, restored.resolvedRuns[0]);
  equal(physicsResult(restoredExecution.result), physicsResult(sourceExecution.result), 'snapshot restore continuation differs from uninterrupted run');

  // Branches share an immutable source, remain independent, hit exact horizons, and repeat deterministically.
  const branchingRun = baseRun({
    responseLag: { enabled: false, nominalLag: 0, degradedLag: 0, affectedFraction: 0, changeTime: 0 },
    branching: { checkpointSeconds: 0.2, candidates: [0.1, 0.5, 1], horizonsSeconds: [0.2, 0.4] },
  });
  const branching = await resolveSingleConfig(runtime, singleDocument(join(tempRoot, 'branching'), branchingRun, 'branching'));
  const branchSourceBefore = await runResolvedInMemory(runtime, branching.resolvedRuns[0]);
  const sourceText = canonicalJson(branchSourceBefore.branchSnapshot);
  const branchA = await runResolvedInMemory(runtime, branching.resolvedRuns[0], { branchRoot: join(tempRoot, 'branches-a') });
  const branchB = await runResolvedInMemory(runtime, branching.resolvedRuns[0], { branchRoot: join(tempRoot, 'branches-b') });
  equal(canonicalJson(branchA.branchSnapshot), sourceText, 'branching mutated source checkpoint');
  equal(branchA.branches, branchB.branches, 'branch results are not deterministic');
  equal(branchA.branches.length, 6, 'wrong branch outcome count');
  check(branchA.branches.every((item) => item.exactHorizonReached), 'a branch missed an exact requested horizon');
  for (const candidate of [0.1, 0.5, 1]) {
    const candidateOutcomes = branchA.branches.filter((item) => item.candidate === candidate);
    check(candidateOutcomes.every((item) => item.snapshot.currentSharedCommand === candidate), `candidate ${candidate} leaked another branch command`);
  }

  // Resume skips completed runs, fills a missing status, and --force reruns all.
  const resume = await resolveBatchManifest(runtime, batchDocument(join(tempRoot, 'resume-output'), [baseRun({ seed: 51 }), baseRun({ seed: 52 })], 'resume'));
  const first = await executeBatch(runtime, resume, { quiet: true });
  equal(first.summary.completed, 2, 'initial resume fixture did not complete');
  const second = await executeBatch(runtime, resume, { quiet: true });
  equal(second.summary.skipped, 2, 'completed runs were not skipped');
  await unlink(resolve(second.rootDirectory, 'runs', resume.resolvedRuns[1].runId, 'status.json'));
  const partial = await executeBatch(runtime, resume, { quiet: true });
  equal(partial.summary, { batchId: 'resume', total: 2, completed: 1, skipped: 1, errors: 0 }, 'partial resume did not run only the missing run');
  const forced = await executeBatch(runtime, resume, { quiet: true, force: true });
  equal(forced.summary.completed, 2, '--force did not rerun completed runs');
  const savedStatus = JSON.parse(await readFile(resolve(forced.rootDirectory, 'runs', resume.resolvedRuns[0].runId, 'status.json'), 'utf8'));
  equal(savedStatus.status, 'COMPLETED', 'force rerun damaged completed output');

  // Invalid manifests fail before batch execution with actionable validation errors.
  const invalidCases = [
    ['negative robot count', batchDocument(tempRoot, [baseRun({ robotCount: -1 })])],
    ['invalid u', batchDocument(tempRoot, [baseRun({ sharedCommand: 1.1 })])],
    ['invalid lag', batchDocument(tempRoot, [baseRun({ responseLag: { enabled: true, nominalLag: -1, degradedLag: 0, affectedFraction: 0, changeTime: 0 } })])],
    ['missing map', batchDocument(tempRoot, [baseRun({ scenario: 'does-not-exist' })])],
    ['invalid duration', batchDocument(tempRoot, [baseRun({ durationLimit: 0 })])],
    ['malformed seed', batchDocument(tempRoot, [baseRun({ seed: 1.5 })])],
    ['duplicate deterministic IDs', batchDocument(tempRoot, [baseRun(), baseRun()])],
    ['unsupported version', { ...batchDocument(tempRoot, [baseRun()]), version: 2 }],
  ];
  for (const [label, manifest] of invalidCases) {
    await assert.rejects(resolveBatchManifest(runtime, manifest), undefined, label);
    assertions += 1;
  }

  // The runner writes all required machine-readable artifacts.
  const artifactRun = await executeResolvedRun(runtime, resolvedRun, join(tempRoot, 'artifacts'), { force: true, quiet: true });
  for (const filename of ['config.json', 'initial-state.json', 'result.json', 'live-summary.json', 'provenance.json', 'timeseries.csv', 'status.json']) {
    check((await readFile(resolve(artifactRun.runDirectory, filename))).length > 0, `missing artifact ${filename}`);
  }
  const csvHeader = (await readFile(resolve(artifactRun.runDirectory, 'timeseries.csv'), 'utf8')).split('\n')[0];
  check(csvHeader.includes('"runId"') && csvHeader.includes('"simulationTime"'), 'time-series CSV lacks runId or simulationTime');
  await mkdir(join(tempRoot, 'done'), { recursive: true });
  console.log(`Batch runner validation passed: ${assertions} assertions.`);
} finally {
  await runtime.close();
  await rm(tempRoot, { recursive: true, force: true });
}
