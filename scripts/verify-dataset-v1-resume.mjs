#!/usr/bin/env node

import { spawnSync } from 'node:child_process';
import { mkdir, readFile, rm, unlink, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { sha256 } from './dataset-v1-lib.mjs';

const manifestPath = resolve('experiments/dataset-v1/generated/dataset-v1-equivalence-manifest.json');
const root = resolve('dataset_v1_validation/resume-failure');
const resumeOutput = resolve(root, 'resume');
const failureOutput = resolve(root, 'failure-isolation');
const runScript = resolve('scripts/run-dataset-v1.mjs');
const run = (args, expectedSuccess = true) => {
  const result = spawnSync(process.execPath, [runScript, ...args], { cwd: resolve('.'), encoding: 'utf8' });
  if (expectedSuccess && result.status !== 0) throw new Error(result.stderr || result.stdout || `collector exited ${result.status}`);
  if (!expectedSuccess && result.status === 0) throw new Error('failure-isolation run unexpectedly succeeded');
  return result;
};

await rm(root, { recursive: true, force: true });
await mkdir(root, { recursive: true });
run(['--manifest', manifestPath, '--output', resumeOutput, '--workers', '4', '--allow-dirty', '--force', '--quiet']);
const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
const victim = manifest.episodes[0].sourceEpisodeId;
const victimDirectory = resolve(resumeOutput, 'shards', 'shard-000', 'episodes', victim);
await unlink(resolve(victimDirectory, 'COMPLETE'));
await writeFile(resolve(victimDirectory, 'interrupted-write.tmp'), 'partial');
run(['--manifest', manifestPath, '--output', resumeOutput, '--workers', '4', '--allow-dirty', '--resume', '--quiet']);
const resumeSummary = JSON.parse(await readFile(resolve(resumeOutput, 'summaries', 'shard-000-summary.json'), 'utf8'));
const resumePass = resumeSummary.completed === 1 && resumeSummary.skipped === manifest.episodes.length - 1 && resumeSummary.failures.length === 0;

const valid = manifest.episodes.find((episode) => episode.lagRegime !== 'normal');
const invalidBase = manifest.episodes.find((episode) => episode.lagRegime === 'normal');
if (!valid || !invalidBase) throw new Error('equivalence manifest must contain normal and degraded episodes');
const invalid = { ...invalidBase, sourceDurationSeconds: 0 };
const failureManifest = { ...manifest, kind: 'failure-isolation', requestedSourceEpisodes: 2, episodes: [invalid, valid] };
delete failureManifest.manifestHash;
failureManifest.manifestHash = sha256(failureManifest);
const failureManifestPath = resolve(root, 'failure-isolation-manifest.json');
await writeFile(failureManifestPath, `${JSON.stringify(failureManifest, null, 2)}\n`);
run(['--manifest', failureManifestPath, '--output', failureOutput, '--workers', '2', '--allow-dirty', '--force', '--quiet'], false);
const failureSummary = JSON.parse(await readFile(resolve(failureOutput, 'summaries', 'shard-000-summary.json'), 'utf8'));
const failurePass = failureSummary.completed === 1 && failureSummary.failures.length === 1 && failureSummary.failures[0].sourceEpisodeId === invalid.sourceEpisodeId;
const invalidCompletePath = resolve(failureOutput, 'shards', 'shard-000', 'episodes', invalid.sourceEpisodeId, 'COMPLETE');
let partialNotComplete = false;
try { await readFile(invalidCompletePath); } catch { partialNotComplete = true; }

const report = {
  verdict: resumePass && failurePass && partialNotComplete ? 'PASS' : 'FAIL',
  resume: { passed: resumePass, interruptedEpisode: victim, completedOnResume: resumeSummary.completed, skippedValidCompleted: resumeSummary.skipped },
  failureIsolation: { passed: failurePass, completedDespitePeerFailure: failureSummary.completed, failures: failureSummary.failures },
  partialEpisodeNotComplete: partialNotComplete,
};
await writeFile(resolve(root, 'resume-failure-report.json'), `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify(report, null, 2));
if (report.verdict !== 'PASS') process.exitCode = 1;
