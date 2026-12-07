import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { gzip as gzipCallback, gunzip as gunzipCallback } from 'node:zlib';
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { promisify } from 'node:util';
import { canonicalJson, collectProvenance, resolveSingleConfig } from './experiment-runner-lib.mjs';

const gzip = promisify(gzipCallback);
const gunzip = promisify(gunzipCallback);
export const DATASET_MANIFEST_VERSION = 1;
export const COLLECTOR_VERSION = 'dataset-v1-collector-1';
export const OBSERVABLE_FIELDS = [
  'time', 'phase', 'goalReachedCount', 'connectedComponents', 'isolatedDrones', 'largestComponentPercent',
  'averageCommunicationDegree', 'averageSensingDegree', 'alignment', 'collisionCount', 'realCollisionCount',
  'separationViolationCount', 'wallCollisionCount', 'swarmSpread', 'averageSwarmSpeed', 'speedVariance',
  'meanLongitudinalSpeed', 'longitudinalSpread', 'lateralSpread', 'crowding', 'meanProgress', 'fragmentation',
  'normalizedAverageSpeed', 'normalizedSpeedVariance', 'normalizedMeanLongitudinalSpeed',
  'normalizedMinimumInterDroneDistance', 'normalizedAverageNearestNeighborDistance',
  'normalizedLongitudinalSpread', 'normalizedLateralSpread', 'currentCommand', 'previousCommand',
  'maximumObservedSpeed', 'minimumInterDroneDistance', 'averagePairwiseDistance', 'averageNearestNeighborDistance',
];
export const HIDDEN_KEYS = ['tau', 'lagregime', 'requestedaffectedfraction', 'realizedaffectedfraction', 'affectedcount', 'affecteddroneids', 'lagsubsetseed', 'onsettime', 'recoverytime', 'candidateu', 'requestedhorizon', 'futureoutcome'];

export const sha256 = (value) => createHash('sha256').update(typeof value === 'string' || Buffer.isBuffer(value) ? value : canonicalJson(value)).digest('hex');
export const seedFor = (designSeed, sourceEpisodeId, namespace) => Number.parseInt(sha256(`${designSeed}:${sourceEpisodeId}:${namespace}`).slice(0, 8), 16) >>> 0;
export const shardFor = (sourceEpisodeId, shardCount) => Number(BigInt(`0x${sha256(sourceEpisodeId).slice(0, 16)}`) % BigInt(shardCount));
const rngFor = (seed) => { let state = seed >>> 0; return () => { state += 0x6d2b79f5; let value = state; value = Math.imul(value ^ value >>> 15, value | 1); value ^= value + Math.imul(value ^ value >>> 7, value | 61); return ((value ^ value >>> 14) >>> 0) / 4294967296; }; };
const choose = (items, random) => items[Math.floor(random() * items.length)];
const shuffled = (items, seed) => { const result = [...items]; const random = rngFor(seed); for (let index = result.length - 1; index > 0; index -= 1) { const swap = Math.floor(random() * (index + 1)); [result[index], result[swap]] = [result[swap], result[index]]; } return result; };
const balancedPick = (items, index, seed, axis) => items[(index + seedFor(seed, axis, 'balanced-offset')) % items.length];
const weightedCycle = (weights) => {
  const entries = Object.entries(weights); const total = entries.reduce((sum, [, weight]) => sum + weight, 0); const counts = Object.fromEntries(entries.map(([key]) => [key, 0])); const result = [];
  for (let index = 0; index < total; index += 1) {
    const selected = entries.map(([key, weight]) => ({ key, deficit: weight / total * (index + 1) - counts[key] })).sort((left, right) => right.deficit - left.deficit || left.key.localeCompare(right.key))[0].key;
    counts[selected] += 1; result.push(selected);
  }
  return result;
};
const roundTenth = (value) => Math.round(value * 10) / 10;
const commandGrid = (design) => design.candidateCommandsHundredths.map((value) => value / 100);

function suiteSupport(design, suite) {
  const support = design.support;
  const base = { widths: support.trainWidths, robotCounts: support.trainRobotCounts, tau: support.trainDegradedTau, fractions: support.trainFractions, onset: support.trainOnsetTimes, recovery: support.trainRecoveryDurations, regimeDistribution: design.regimeDistribution.general };
  if (suite === 'test_width') return { ...base, widths: support.heldOutWidths };
  if (suite === 'test_lag_magnitude') return { ...base, tau: support.heldOutTau, regimeDistribution: design.regimeDistribution.shift };
  if (suite === 'test_lag_fraction') return { ...base, fractions: support.heldOutFractions, regimeDistribution: design.regimeDistribution.shift };
  if (suite === 'test_timing') return { ...base, onset: support.heldOutOnsetTimes, recovery: support.heldOutRecoveryDurations, regimeDistribution: design.regimeDistribution.timing };
  if (suite === 'test_size_transfer') return { ...base, robotCounts: support.transferRobotCounts };
  if (suite === 'test_combined') return { widths: support.heldOutWidths, robotCounts: support.transferRobotCounts, tau: support.heldOutTau, fractions: support.heldOutFractions, onset: support.heldOutOnsetTimes, recovery: support.heldOutRecoveryDurations, regimeDistribution: design.regimeDistribution.shift };
  if (suite === 'test_extreme_stress') return { widths: support.extremeWidths, robotCounts: support.trainRobotCounts, tau: [2.5, 3], fractions: support.trainFractions, onset: support.trainOnsetTimes, recovery: support.trainRecoveryDurations, regimeDistribution: design.regimeDistribution.shift };
  return base;
}

function commandSchedule(design, episodeIndex, family, seed) {
  const gridHundredths = design.candidateCommandsHundredths; const random = rngFor(seed); const schedule = [];
  if (family === 'constant') return [{ time: 0, u: gridHundredths[episodeIndex % gridHundredths.length] / 100 }];
  if (family === 'single_step') {
    const low = choose([10, 15, 20, 25, 30, 35, 40], random); const high = choose([70, 75, 80, 85, 90, 95, 100], random); const up = episodeIndex % 2 === 0; const time = choose([10, 16, 22, 28, 34, 40], random);
    return [{ time: 0, u: (up ? low : high) / 100 }, { time, u: (up ? high : low) / 100 }];
  }
  if (family === 'piecewise_random') {
    let time = 0; let current = choose(gridHundredths, random); schedule.push({ time: 0, u: current / 100 });
    while (time < 52) {
      time = roundTenth(time + choose(Array.from({ length: 11 }, (_, index) => 3 + index * 0.5), random));
      if (time >= 60) break;
      const eligible = gridHundredths.filter((value) => Math.abs(value - current) >= 15); current = choose(eligible, random); schedule.push({ time, u: current / 100 });
    }
    return schedule;
  }
  const patterns = [['low', 'high', 'medium', 'high'], ['high', 'low', 'medium'], ['medium', 'high', 'low', 'medium']];
  const bins = { low: [10, 15, 20, 25, 30, 35], medium: [40, 45, 50, 55, 60, 65, 70], high: [75, 80, 85, 90, 95, 100] };
  const pattern = patterns[episodeIndex % patterns.length]; const spacing = 12;
  return pattern.map((bin, index) => ({ time: index * spacing, u: choose(bins[bin], random) / 100 }));
}

function checkpointPlan(design, episode) {
  const config = design.checkpointSelection; const events = [];
  const addLag = (time, labels) => { if (time === null) return; config.lagOffsetsSeconds.forEach((offset, index) => events.push({ time: roundTenth(time + offset), reason: labels[index] })); };
  addLag(episode.onsetTime, ['pre_lag_onset', 'lag_onset', 'post_lag_onset_1s', 'post_lag_onset_3s']);
  addLag(episode.recoveryTime, ['pre_recovery', 'recovery', 'post_recovery_1s', 'post_recovery_3s']);
  const lagEvents = events.filter((item) => item.time >= 5 && item.time <= 50);
  const commandEvents = episode.commandSchedule.slice(1).flatMap((event) => config.commandOffsetsSeconds.map((offset) => ({ time: roundTenth(event.time + offset), reason: offset < 0 ? 'pre_command_switch' : 'post_command_switch' }))).filter((item) => item.time >= 5 && item.time <= 50);
  const selected = []; const used = new Set();
  const add = (item) => { const key = item.time.toFixed(1); if (!used.has(key) && selected.length < design.maxCheckpointsPerEpisode) { used.add(key); selected.push(item); } };
  lagEvents.forEach(add);
  shuffled(commandEvents, episode.checkpointSelectionSeed).slice(0, Math.max(0, config.maxEventCentered - selected.length)).forEach(add);
  config.regularAnchorsSeconds.forEach((time) => add({ time, reason: 'regular' }));
  const fallback = []; for (let time = config.fallbackRegularStart; time <= config.fallbackRegularEnd + 1e-9; time += config.fallbackRegularStep) fallback.push({ time: roundTenth(time), reason: 'regular_fill' });
  shuffled(fallback, episode.checkpointSelectionSeed ^ 0xa5a5a5a5).forEach(add);
  return selected.sort((left, right) => left.time - right.time);
}

export function generateDatasetManifest(design, kind = 'full') {
  const episodes = [];
  for (const [suite, count] of Object.entries(design.suiteAllocation)) {
    const support = suiteSupport(design, suite); const regimes = weightedCycle(support.regimeDistribution); const families = weightedCycle(design.commandHistoryDistribution);
    let degradedIndex = 0; let onsetIndex = 0; let recoveryIndex = 0;
    for (let index = 0; index < count; index += 1) {
      const sourceEpisodeId = `${suite}-${String(index + 1).padStart(5, '0')}`; const parameterSeed = seedFor(design.designSeed, sourceEpisodeId, 'parameter-sampling');
      const regime = regimes[index % regimes.length]; const family = families[index % families.length]; const robotCount = balancedPick(support.robotCounts, index, design.designSeed, `${suite}:N`); const width = balancedPick(support.widths, index, design.designSeed, `${suite}:width`);
      const tau = regime === 'normal' ? 0 : balancedPick(support.tau, degradedIndex, design.designSeed, `${suite}:tau`); const requestedAffectedFraction = regime === 'normal' ? 0 : balancedPick(support.fractions, degradedIndex, design.designSeed, `${suite}:fraction`); const affectedCount = Math.round(robotCount * requestedAffectedFraction); const realizedAffectedFraction = affectedCount / robotCount;
      const onsetTime = regime === 'normal' ? null : regime === 'static' ? 0 : balancedPick(support.onset, onsetIndex, design.designSeed, `${suite}:onset`); const recoveryDuration = regime === 'onset_recovery' ? balancedPick(support.recovery, recoveryIndex, design.designSeed, `${suite}:recovery`) : null; const recoveryTime = recoveryDuration === null ? null : roundTenth(onsetTime + recoveryDuration);
      const seeds = { simulationSeed: seedFor(design.designSeed, sourceEpisodeId, 'simulation'), lagSubsetSeed: seedFor(design.designSeed, sourceEpisodeId, 'lag-subset'), commandScheduleSeed: seedFor(design.designSeed, sourceEpisodeId, 'command-schedule'), timingSeed: seedFor(design.designSeed, sourceEpisodeId, 'timing'), parameterSamplingSeed: parameterSeed, checkpointSelectionSeed: seedFor(design.designSeed, sourceEpisodeId, 'checkpoint-selection') };
      const episode = { sourceEpisodeId, suite, split: suite === 'core_train' ? 'train' : suite === 'validation' ? 'validation' : 'test', layoutId: design.layoutId, width, robotCount, ...seeds, lagRegime: regime, tau, requestedAffectedFraction, affectedCount, realizedAffectedFraction, onsetTime, recoveryDuration, recoveryTime, commandHistoryFamily: family, commandSchedule: commandSchedule(design, index, family, seeds.commandScheduleSeed), sourceDurationSeconds: design.sourceDurationSeconds, checkpointSelection: { algorithm: 'event-priority-regular-fill-v1', maxCheckpoints: design.maxCheckpointsPerEpisode, seed: seeds.checkpointSelectionSeed } };
      episode.plannedCheckpoints = checkpointPlan(design, episode); episodes.push(episode);
      if (regime !== 'normal') degradedIndex += 1;
      if (regime === 'onset' || regime === 'onset_recovery') onsetIndex += 1;
      if (regime === 'onset_recovery') recoveryIndex += 1;
    }
  }
  let selected = episodes;
  if (kind === 'preflight') selected = [...Map.groupBy(episodes, (episode) => episode.suite).values()].flatMap((items) => items.slice(0, 4));
  if (kind === 'equivalence') selected = episodes.filter((episode) => episode.suite === 'core_train').slice(0, 10).map((episode) => ({ ...episode, plannedCheckpoints: episode.plannedCheckpoints.slice(0, 3), checkpointSelection: { ...episode.checkpointSelection, maxCheckpoints: 3 } }));
  const manifest = { version: DATASET_MANIFEST_VERSION, datasetId: design.datasetId, kind, designSeed: design.designSeed, designHash: sha256(design), candidateCommands: commandGrid(design), horizonsSeconds: design.horizonsSeconds, fixedTimeStep: design.fixedTimeStep, metricsSamplingHz: design.metricsSamplingHz, requestedSourceEpisodes: selected.length, episodes: selected };
  manifest.manifestHash = sha256(manifest); return manifest;
}

const set = (values) => new Set(values.map(String));
const intersects = (left, right) => [...left].filter((value) => right.has(value));
export function validateDatasetManifest(manifest, design, { requireFull = manifest.kind === 'full' } = {}) {
  const errors = []; const episodes = manifest.episodes ?? [];
  const expectedCommands = Array.from({ length: 19 }, (_, index) => (10 + index * 5) / 100);
  if (JSON.stringify(manifest.candidateCommands) !== JSON.stringify(expectedCommands)) errors.push('candidate command grid must be 0.10..1.00 in 0.05 increments');
  if (JSON.stringify(manifest.horizonsSeconds) !== JSON.stringify([0.5, 1, 2, 3, 5])) errors.push('horizon grid mismatch');
  if (manifest.fixedTimeStep !== 0.1 || design.fixedTimeStep !== 0.1) errors.push('fixedTimeStep must remain 0.1');
  if (manifest.version !== DATASET_MANIFEST_VERSION) errors.push(`manifest version must be ${DATASET_MANIFEST_VERSION}`);
  if (manifest.manifestHash !== sha256({ ...manifest, manifestHash: undefined })) {
    const copy = structuredClone(manifest); delete copy.manifestHash; if (manifest.manifestHash !== sha256(copy)) errors.push('manifestHash mismatch');
  }
  if (episodes.length !== manifest.requestedSourceEpisodes) errors.push('requestedSourceEpisodes mismatch');
  if (new Set(episodes.map((episode) => episode.sourceEpisodeId)).size !== episodes.length) errors.push('duplicate sourceEpisodeId');
  if (new Set(episodes.map((episode) => episode.simulationSeed)).size !== episodes.length) errors.push('simulation seeds are not unique');
  for (const episode of episodes) {
    const support = suiteSupport(design, episode.suite);
    const expectedSplit = episode.suite === 'core_train' ? 'train' : episode.suite === 'validation' ? 'validation' : 'test';
    if (episode.split !== expectedSplit) errors.push(`${episode.sourceEpisodeId}: split/suite mismatch`);
    if (episode.layoutId !== design.layoutId) errors.push(`${episode.sourceEpisodeId}: unsupported layoutId`);
    if (!support.widths.includes(episode.width) || !support.robotCounts.includes(episode.robotCount)) errors.push(`${episode.sourceEpisodeId}: width or robotCount outside suite support`);
    if (episode.lagRegime !== 'normal' && (!support.tau.includes(episode.tau) || !support.fractions.includes(episode.requestedAffectedFraction))) errors.push(`${episode.sourceEpisodeId}: lag parameter outside suite support`);
    if ((episode.lagRegime === 'onset' || episode.lagRegime === 'onset_recovery') && !support.onset.includes(episode.onsetTime)) errors.push(`${episode.sourceEpisodeId}: onset outside suite support`);
    if (episode.lagRegime === 'onset_recovery' && !support.recovery.includes(episode.recoveryDuration)) errors.push(`${episode.sourceEpisodeId}: recovery duration outside suite support`);
    if (!Number.isInteger(episode.affectedCount) || (episode.lagRegime === 'normal' ? episode.affectedCount !== 0 : episode.affectedCount < 1 || episode.affectedCount > episode.robotCount)) errors.push(`${episode.sourceEpisodeId}: invalid affectedCount`);
    if (episode.realizedAffectedFraction !== episode.affectedCount / episode.robotCount) errors.push(`${episode.sourceEpisodeId}: realized fraction mismatch`);
    if (episode.lagRegime === 'normal' && (episode.tau !== 0 || episode.realizedAffectedFraction !== 0)) errors.push(`${episode.sourceEpisodeId}: invalid normal lag`);
    if (episode.lagRegime !== 'normal' && episode.tau <= 0) errors.push(`${episode.sourceEpisodeId}: degraded tau must be positive`);
    if (episode.commandSchedule[0]?.time !== 0 || episode.commandSchedule.some((item, index, all) => index && item.time <= all[index - 1].time)) errors.push(`${episode.sourceEpisodeId}: invalid command schedule`);
    if (episode.commandSchedule.some((item) => !expectedCommands.includes(item.u))) errors.push(`${episode.sourceEpisodeId}: command outside canonical grid`);
    if (episode.commandHistoryFamily === 'piecewise_random' && episode.commandSchedule.some((item, index, all) => index > 0 && Math.abs(item.u - all[index - 1].u) < 0.15 - 1e-9)) errors.push(`${episode.sourceEpisodeId}: piecewise command excitation below 0.15`);
    if (episode.plannedCheckpoints.length > design.maxCheckpointsPerEpisode || new Set(episode.plannedCheckpoints.map((item) => timeKey(item.time))).size !== episode.plannedCheckpoints.length) errors.push(`${episode.sourceEpisodeId}: invalid checkpoint plan`);
    if (new Set([episode.simulationSeed, episode.lagSubsetSeed, episode.commandScheduleSeed, episode.timingSeed, episode.parameterSamplingSeed]).size !== 5) errors.push(`${episode.sourceEpisodeId}: seed namespaces collided`);
    for (const [field, namespace] of [['simulationSeed', 'simulation'], ['lagSubsetSeed', 'lag-subset'], ['commandScheduleSeed', 'command-schedule'], ['timingSeed', 'timing'], ['parameterSamplingSeed', 'parameter-sampling'], ['checkpointSelectionSeed', 'checkpoint-selection']]) if (episode[field] !== seedFor(design.designSeed, episode.sourceEpisodeId, namespace)) errors.push(`${episode.sourceEpisodeId}: ${field} namespace derivation mismatch`);
    for (const time of [episode.onsetTime, episode.recoveryTime, ...episode.commandSchedule.map((item) => item.time), ...episode.plannedCheckpoints.map((item) => item.time)].filter((value) => value !== null)) if (Math.abs(time / design.fixedTimeStep - Math.round(time / design.fixedTimeStep)) > 1e-9) errors.push(`${episode.sourceEpisodeId}: time ${time} is off dt grid`);
  }
  if (requireFull) for (const [suite, count] of Object.entries(design.suiteAllocation)) if (episodes.filter((episode) => episode.suite === suite).length !== count) errors.push(`${suite}: expected ${count}`);
  if (requireFull) for (const [suite, expectedCount] of Object.entries(design.suiteAllocation)) {
    const items = episodes.filter((episode) => episode.suite === suite); const support = suiteSupport(design, suite);
    const assertBalanced = (label, subset, key, expectedLevels) => {
      const counts = expectedLevels.map((level) => subset.filter((item) => String(item[key]) === String(level)).length);
      if (Math.max(...counts) - Math.min(...counts) > 1) errors.push(`${suite}.${label} is not balanced: ${counts.join(',')}`);
    };
    assertBalanced('width', items, 'width', support.widths); assertBalanced('robotCount', items, 'robotCount', support.robotCounts);
    const degraded = items.filter((item) => item.lagRegime !== 'normal'); assertBalanced('tau', degraded, 'tau', support.tau); assertBalanced('fraction', degraded, 'requestedAffectedFraction', support.fractions);
    const onset = items.filter((item) => item.lagRegime === 'onset' || item.lagRegime === 'onset_recovery'); assertBalanced('onset', onset, 'onsetTime', support.onset);
    const recovery = items.filter((item) => item.lagRegime === 'onset_recovery'); assertBalanced('recovery', recovery, 'recoveryDuration', support.recovery);
    const expectedRegimes = weightedCycle(support.regimeDistribution); const expectedFamilies = weightedCycle(design.commandHistoryDistribution);
    for (const [label, key, cycle] of [['lagRegime', 'lagRegime', expectedRegimes], ['commandHistoryFamily', 'commandHistoryFamily', expectedFamilies]]) {
      const expected = Object.fromEntries([...Map.groupBy(Array.from({ length: expectedCount }, (_, index) => cycle[index % cycle.length]), (value) => value)].map(([value, group]) => [value, group.length]));
      for (const [value, count] of Object.entries(expected)) if (items.filter((item) => item[key] === value).length !== count) errors.push(`${suite}.${label}.${value} allocation mismatch`);
    }
  }
  const core = episodes.filter((episode) => episode.suite === 'core_train');
  const isolation = [
    ['width', set(core.map((item) => item.width)), set(episodes.filter((item) => item.suite === 'test_width').map((item) => item.width))],
    ['tau', set(core.map((item) => item.tau)), set(episodes.filter((item) => item.suite === 'test_lag_magnitude').map((item) => item.tau))],
    ['fraction', set(core.map((item) => item.requestedAffectedFraction)), set(episodes.filter((item) => item.suite === 'test_lag_fraction').map((item) => item.requestedAffectedFraction))],
    ['N', set(core.map((item) => item.robotCount)), set(episodes.filter((item) => item.suite === 'test_size_transfer').map((item) => item.robotCount))],
    ['onset', set(core.map((item) => item.onsetTime).filter((value) => value !== null && value > 0)), set(episodes.filter((item) => item.suite === 'test_timing').map((item) => item.onsetTime).filter((value) => value !== null))],
  ];
  for (const [axis, left, right] of isolation) if (right.size && intersects(left, right).length) errors.push(`${axis} held-out leakage: ${intersects(left, right).join(',')}`);
  if (errors.length) throw new Error(errors.slice(0, 30).join('\n'));
  return { valid: true, episodeCount: episodes.length, suiteCounts: Object.fromEntries([...Map.groupBy(episodes, (episode) => episode.suite)].map(([suite, items]) => [suite, items.length])), scientificAxesIsolated: true };
}

export const observablePoint = (point) => Object.fromEntries(OBSERVABLE_FIELDS.filter((key) => point[key] !== undefined).map((key) => [key === 'time' ? 'simulationTime' : key, point[key]]));
export const hasHiddenLeakage = (value) => {
  if (Array.isArray(value)) return value.some(hasHiddenLeakage);
  if (!value || typeof value !== 'object') return false;
  return Object.entries(value).some(([key, child]) => HIDDEN_KEYS.some((hidden) => key.toLowerCase().includes(hidden)) || hasHiddenLeakage(child));
};
const csvCell = (value) => `"${String(value ?? '').replaceAll('"', '""')}"`;
export const toCsv = (rows) => { if (!rows.length) return ''; const headers = [...new Set(rows.flatMap(Object.keys))]; return `${[headers, ...rows.map((row) => headers.map((key) => row[key]))].map((row) => row.map(csvCell).join(',')).join('\n')}\n`; };
export const writeAtomic = async (path, data) => { await mkdir(dirname(path), { recursive: true }); const temporary = `${path}.tmp`; await writeFile(temporary, data); await rename(temporary, path); };
export async function writeGzipAtomic(path, text) { const raw = Buffer.from(text); const compressed = await gzip(raw, { level: 9 }); await writeAtomic(path, compressed); return { compression: 'gzip', uncompressedBytes: raw.length, compressedBytes: compressed.length, sha256: sha256(compressed), uncompressedSha256: sha256(raw) }; }
export async function readGzip(path) { return (await gunzip(await readFile(path))).toString('utf8'); }

function lagConfig(episode) {
  return { enabled: episode.lagRegime !== 'normal', nominalLag: 0, degradedLag: episode.tau, affectedFraction: episode.realizedAffectedFraction, subsetSeed: episode.lagSubsetSeed, changeTime: episode.onsetTime ?? 0, ...(episode.recoveryTime === null ? {} : { recoveryTime: episode.recoveryTime }) };
}
const timeKey = (value) => value.toFixed(9);
const finite = (value) => typeof value === 'number' && Number.isFinite(value) ? value : null;
const robotStateHashInput = (snapshot) => ({ simulationTime: snapshot.simulationTime, drones: snapshot.drones, droneStates: snapshot.droneStates, affectedResponseLagDroneIds: snapshot.affectedResponseLagDroneIds });

export async function collectDatasetEpisode(runtime, manifest, episode, episodeDirectory) {
  await rm(episodeDirectory, { recursive: true, force: true }); await mkdir(episodeDirectory, { recursive: true });
  const responseLag = lagConfig(episode); const single = await resolveSingleConfig(runtime, { version: 1, batchId: episode.sourceEpisodeId, outputDirectory: episodeDirectory, run: { scenario: { type: 'straight-bottleneck', gapWidth: episode.width }, seed: episode.simulationSeed, robotCount: episode.robotCount, sharedCommand: episode.commandSchedule[0].u, durationLimit: episode.sourceDurationSeconds, metricsSamplingHz: manifest.metricsSamplingHz, responseLag } });
  const resolvedRun = single.resolvedRuns[0]; const engine = new runtime.ExperimentEngine(resolvedRun.config, resolvedRun.initialState); const initialAffectedDroneIds = engine.snapshot().affectedResponseLagDroneIds; engine.start();
  if (initialAffectedDroneIds.length !== episode.affectedCount) throw new Error('deterministic affected subset count mismatch');
  const planned = new Map(episode.plannedCheckpoints.map((item) => [timeKey(item.time), item])); const trajectory = [observablePoint(engine.timeSeries.at(-1))]; const checkpoints = []; let scheduleIndex = 1;
  while (engine.status === 'RUNNING') {
    while (scheduleIndex < episode.commandSchedule.length && timeKey(episode.commandSchedule[scheduleIndex].time) === timeKey(engine.simulationTime)) { engine.setSharedCommand(episode.commandSchedule[scheduleIndex].u); scheduleIndex += 1; }
    engine.step(); trajectory.push(observablePoint(engine.timeSeries.at(-1)));
    const plan = planned.get(timeKey(engine.simulationTime));
    if (plan && engine.status === 'RUNNING') { const snapshot = engine.snapshot(); checkpoints.push({ checkpointId: `${episode.sourceEpisodeId}-t${plan.time.toFixed(1).replace('.', 'p')}`, checkpointTime: engine.simulationTime, checkpointReason: plan.reason, snapshotHash: await runtime.stableHash(snapshot), robotStateHash: await runtime.stableHash(robotStateHashInput(snapshot)), snapshot }); }
  }
  if (hasHiddenLeakage(trajectory)) throw new Error('hidden metadata leaked into observable trajectory');
  const branchRows = []; let branchCount = 0; let branchSimulatedSeconds = 0; const checkpointIntegrity = [];
  for (const checkpoint of checkpoints) {
    const sourceText = canonicalJson(checkpoint.snapshot); const startHashes = new Set(); const robotHashes = new Set(); const affectedSets = new Set();
    const baseLive = { ...checkpoint.snapshot.timeSeries.at(-1) };
    for (const candidateU of manifest.candidateCommands) {
      const branch = runtime.ExperimentEngine.fromSnapshot(resolvedRun.config, checkpoint.snapshot); const restored = branch.snapshot(); const restoredHash = await runtime.stableHash(restored); const robotHash = await runtime.stableHash(robotStateHashInput(restored)); startHashes.add(restoredHash); robotHashes.add(robotHash); affectedSets.add(JSON.stringify(restored.affectedResponseLagDroneIds)); branch.setSharedCommand(candidateU); branch.start(); branchCount += 1;
      const targets = new Map(manifest.horizonsSeconds.map((horizon) => [timeKey(checkpoint.checkpointTime + horizon), horizon])); const captured = new Set();
      while (branch.status === 'RUNNING' && captured.size < manifest.horizonsSeconds.length) {
        branch.step(); const horizon = targets.get(timeKey(branch.simulationTime)); if (horizon === undefined) continue; const live = branch.getLiveMetrics();
        branchRows.push({ sourceEpisodeId: episode.sourceEpisodeId, checkpointId: checkpoint.checkpointId, snapshotHash: checkpoint.snapshotHash, candidateU, requestedHorizon: horizon, actualElapsedTime: roundTenth(branch.simulationTime - checkpoint.checkpointTime), exactHorizonReached: true, terminalBeforeHorizon: false, terminalReason: branch.status === 'RUNNING' ? '' : branch.status, progress: finite(live.meanProgress), progressDelta: live.meanProgress - baseLive.meanProgress, crowding: finite(live.crowding), crowdingDelta: live.crowding - baseLive.crowding, fragmentation: finite(live.fragmentation), fragmentationDelta: live.fragmentation - baseLive.fragmentation, speedVariance: finite(live.speedVariance), longitudinalSpread: finite(live.longitudinalSpread), lateralSpread: finite(live.lateralSpread), minimumInterDroneDistance: finite(live.minimumInterDroneDistance), totalCollisions: live.totalCollisions, wallCollisions: live.wallCollisions, separationViolations: live.separationViolations, completionPercent: live.goalCompletionPercent }); captured.add(horizon);
      }
      const terminalLive = branch.getLiveMetrics(); for (const horizon of manifest.horizonsSeconds.filter((value) => !captured.has(value))) branchRows.push({ sourceEpisodeId: episode.sourceEpisodeId, checkpointId: checkpoint.checkpointId, snapshotHash: checkpoint.snapshotHash, candidateU, requestedHorizon: horizon, actualElapsedTime: roundTenth(branch.simulationTime - checkpoint.checkpointTime), exactHorizonReached: false, terminalBeforeHorizon: true, terminalReason: branch.status, progress: finite(terminalLive.meanProgress), progressDelta: terminalLive.meanProgress - baseLive.meanProgress, crowding: finite(terminalLive.crowding), crowdingDelta: terminalLive.crowding - baseLive.crowding, fragmentation: finite(terminalLive.fragmentation), fragmentationDelta: terminalLive.fragmentation - baseLive.fragmentation, speedVariance: finite(terminalLive.speedVariance), longitudinalSpread: finite(terminalLive.longitudinalSpread), lateralSpread: finite(terminalLive.lateralSpread), minimumInterDroneDistance: finite(terminalLive.minimumInterDroneDistance), totalCollisions: terminalLive.totalCollisions, wallCollisions: terminalLive.wallCollisions, separationViolations: terminalLive.separationViolations, completionPercent: terminalLive.goalCompletionPercent });
      branchSimulatedSeconds += branch.simulationTime - checkpoint.checkpointTime;
    }
    checkpointIntegrity.push({ checkpointId: checkpoint.checkpointId, sourceImmutable: sourceText === canonicalJson(checkpoint.snapshot), sameSnapshotHash: startHashes.size === 1 && startHashes.has(checkpoint.snapshotHash), sameRobotStateHash: robotHashes.size === 1 && robotHashes.has(checkpoint.robotStateHash), stableAffectedSubset: affectedSets.size === 1 && affectedSets.has(JSON.stringify(initialAffectedDroneIds)), causalCheckpointHistory: checkpoint.snapshot.timeSeries.every((row) => row.time <= checkpoint.checkpointTime + 1e-9) });
  }
  const trajectoryText = trajectory.map((row) => JSON.stringify(row)).join('\n') + '\n'; const checkpointText = JSON.stringify(checkpoints, null, 2); const branchText = toCsv(branchRows);
  const files = { trajectory: await writeGzipAtomic(resolve(episodeDirectory, 'trajectory.jsonl.gz'), trajectoryText), checkpoints: await writeGzipAtomic(resolve(episodeDirectory, 'checkpoints.json.gz'), checkpointText), branchOutcomes: await writeGzipAtomic(resolve(episodeDirectory, 'branch_outcomes.csv.gz'), branchText) };
  const episodeMetadata = { sourceEpisodeId: episode.sourceEpisodeId, suite: episode.suite, split: episode.split, knownContext: { layoutId: episode.layoutId, scenarioId: resolvedRun.config.mapId, width: episode.width, robotCount: episode.robotCount, route: resolvedRun.config.mapSnapshot.route }, auditOnlyHiddenMetadata: { lagRegime: episode.lagRegime, tau: episode.tau, requestedAffectedFraction: episode.requestedAffectedFraction, affectedCount: episode.affectedCount, realizedAffectedFraction: episode.realizedAffectedFraction, affectedDroneIds: initialAffectedDroneIds, lagSubsetSeed: episode.lagSubsetSeed, onsetTime: episode.onsetTime, recoveryTime: episode.recoveryTime, commandHistoryFamily: episode.commandHistoryFamily, fullCommandSchedule: episode.commandSchedule, eventOrdering: 'A state sampled exactly at an event time is the state after the preceding interval; lag/command changes at that time govern the next integration step.', seeds: { simulationSeed: episode.simulationSeed, commandScheduleSeed: episode.commandScheduleSeed, timingSeed: episode.timingSeed, parameterSamplingSeed: episode.parameterSamplingSeed, checkpointSelectionSeed: episode.checkpointSelectionSeed }, configFingerprint: resolvedRun.fingerprints.config, mapFingerprint: resolvedRun.fingerprints.map, initialStateHash: resolvedRun.fingerprints.initialState }, collectionSummary: { actualTerminalTime: engine.simulationTime, terminalReason: engine.status, requestedCheckpointCount: episode.plannedCheckpoints.length, actualCheckpointCount: checkpoints.length, omittedCheckpointCount: episode.plannedCheckpoints.length - checkpoints.length }, files };
  const horizonKeys = branchRows.map((row) => `${row.checkpointId}|${row.candidateU}|${row.requestedHorizon}`); const integrity = { passed: checkpointIntegrity.every((item) => Object.entries(item).filter(([key]) => key !== 'checkpointId').every(([, value]) => value)) && new Set(horizonKeys).size === horizonKeys.length && !hasHiddenLeakage(trajectory), sourceTrajectoryCausal: trajectory.every((row, index) => index === 0 || row.simulationTime > trajectory[index - 1].simulationTime), hiddenLeakage: hasHiddenLeakage(trajectory), checkpointIntegrity, branchCount, horizonRowCount: branchRows.length, duplicateHorizonRows: horizonKeys.length - new Set(horizonKeys).size, exactHorizonRows: branchRows.filter((row) => row.exactHorizonReached).length, censoredHorizonRows: branchRows.filter((row) => !row.exactHorizonReached).length };
  if (!integrity.passed) throw new Error('episode integrity failed');
  const scientificPayload = { episode: { ...episode, execution: undefined }, trajectory, checkpoints: checkpoints.map(({ checkpointId, checkpointTime, checkpointReason, snapshotHash, robotStateHash, snapshot }) => ({ checkpointId, checkpointTime, checkpointReason, snapshotHash, robotStateHash, affectedDroneIds: snapshot.affectedResponseLagDroneIds })), branchRows };
  const scientificHash = sha256(scientificPayload); await writeAtomic(resolve(episodeDirectory, 'episode.json'), `${JSON.stringify(episodeMetadata, null, 2)}\n`); await writeAtomic(resolve(episodeDirectory, 'integrity.json'), `${JSON.stringify({ ...integrity, scientificHash }, null, 2)}\n`); await writeAtomic(resolve(episodeDirectory, 'COMPLETE'), `${JSON.stringify({ sourceEpisodeId: episode.sourceEpisodeId, scientificHash, completedAt: new Date().toISOString() })}\n`);
  return { sourceEpisodeId: episode.sourceEpisodeId, scientificHash, checkpointCount: checkpoints.length, branchCount, horizonRowCount: branchRows.length, sourceSimulatedSeconds: engine.simulationTime, branchSimulatedSeconds, compressedBytes: Object.values(files).reduce((sum, file) => sum + file.compressedBytes, 0), uncompressedBytes: Object.values(files).reduce((sum, file) => sum + file.uncompressedBytes, 0), censoredHorizonRows: integrity.censoredHorizonRows };
}

export async function completedEpisode(path) {
  try {
    const [complete, integrity, metadata] = await Promise.all([
      readFile(resolve(path, 'COMPLETE'), 'utf8').then(JSON.parse),
      readFile(resolve(path, 'integrity.json'), 'utf8').then(JSON.parse),
      readFile(resolve(path, 'episode.json'), 'utf8').then(JSON.parse),
    ]);
    if (!complete.scientificHash || complete.scientificHash !== integrity.scientificHash || !integrity.passed) return false;
    for (const [key, filename] of [['trajectory', 'trajectory.jsonl.gz'], ['checkpoints', 'checkpoints.json.gz'], ['branchOutcomes', 'branch_outcomes.csv.gz']]) {
      const compressed = await readFile(resolve(path, filename));
      if (compressed.length !== metadata.files?.[key]?.compressedBytes || sha256(compressed) !== metadata.files?.[key]?.sha256) return false;
    }
    return true;
  } catch {
    return false;
  }
}
export function gitMetadata() { const run = (args) => { try { return execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return ''; } }; const dirtyText = run(['status', '--porcelain']); return { commit: run(['rev-parse', 'HEAD']), branch: run(['branch', '--show-current']), tagsAtHead: run(['tag', '--points-at', 'HEAD']).split('\n').filter(Boolean), gitDirty: dirtyText.length > 0 }; }
export function datasetProvenance(runtime, manifest) { return { ...collectProvenance(), ...gitMetadata(), simulatorVersion: 'Local Controller / Geometry v1', snapshotVersion: 1, fixedTimeStep: runtime.dt, collectorVersion: COLLECTOR_VERSION, designHash: manifest.designHash, manifestHash: manifest.manifestHash }; }
