import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const widths = [0.5, 0.75, 1, 1.5, 2, 3, 4];
const robotCounts = [16, 32];
const seeds = [101, 102, 103, 104, 105];
const commands = [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1];
const lagRegimes = [
  { id: 'L0_NORMAL', responseLag: { enabled: false, nominalLag: 0, degradedLag: 0, affectedFraction: 0, changeTime: 0 } },
  { id: 'L1_MODERATE', responseLag: { enabled: true, nominalLag: 0, degradedLag: 0.5, affectedFraction: 0.5, changeTime: 0 } },
  { id: 'L2_STRONG', responseLag: { enabled: true, nominalLag: 0, degradedLag: 1, affectedFraction: 0.5, changeTime: 0 } },
];

const label = (value) => String(value).replace('.', 'p');
const makeRun = ({ width, robotCount, lag, seed, command }) => ({
  name: `gate1a-w${label(width)}-n${robotCount}-${lag.id}-s${seed}-u${label(command)}`,
  gate1a: { width, lagRegime: lag.id },
  scenario: { type: 'straight-bottleneck', gapWidth: width },
  seed,
  robotCount,
  sharedCommand: command,
  durationLimit: 60,
  metricsSamplingHz: 10,
  responseLag: { ...lag.responseLag, subsetSeed: seed },
  snapshotAtSeconds: [0],
  saveTrajectories: false,
});

const fullRuns = widths.flatMap((width) => robotCounts.flatMap((robotCount) => lagRegimes.flatMap((lag) => seeds.flatMap((seed) => commands.map((command) => makeRun({ width, robotCount, lag, seed, command }))))));
if (fullRuns.length !== 2100) throw new Error(`Gate 1A manifest generation produced ${fullRuns.length} runs instead of 2100.`);

const preflightConditions = [
  [0.5, 16, lagRegimes[0]], [0.5, 32, lagRegimes[2]],
  [1.5, 16, lagRegimes[0]], [1.5, 32, lagRegimes[2]],
  [4, 16, lagRegimes[0]], [4, 32, lagRegimes[2]],
];
const preflightRuns = preflightConditions.flatMap(([width, robotCount, lag]) => [0.1, 0.5, 1].map((command) => makeRun({ width, robotCount, lag, seed: 101, command })));

const directory = resolve('experiments/gate1a');
await mkdir(directory, { recursive: true });
const writeManifest = async (filename, batchId, description, runs) => writeFile(resolve(directory, filename), `${JSON.stringify({
  version: 1,
  batchId,
  outputDirectory: '../../results',
  description,
  design: { widths, robotCounts, lagRegimes: lagRegimes.map(({ id, responseLag }) => ({ id, ...responseLag })), seeds, commands, durationLimit: 60 },
  runs,
}, null, 2)}\n`);

await writeManifest('gate1a-scenario-sweep-v1.json', 'gate1a-scenario-sweep-v1', 'Gate 1A pilot response-surface sweep; constant shared command per episode.', fullRuns);
await writeManifest('gate1a-preflight-v1.json', 'gate1a-preflight-v1', 'Gate 1A preflight only; not research evidence.', preflightRuns);
console.log(`Generated Gate 1A manifests: ${preflightRuns.length} preflight runs, ${fullRuns.length} full runs.`);
