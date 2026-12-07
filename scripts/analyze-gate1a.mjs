#!/usr/bin/env node

import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const ANALYSIS_VERSION = 1;
const BOOTSTRAP_SEED = 20261001;
const BOOTSTRAP_SAMPLES = 10_000;
const EXPECTED_RUNS = 2100;
const DEFAULT_BATCH = resolve('results/gate1a-scenario-sweep-v1');
const DEFAULT_OUTPUT = resolve('gate1a_analysis');

const args = process.argv.slice(2);
const option = (name, fallback) => { const index = args.indexOf(name); return index < 0 ? fallback : resolve(args[index + 1]); };
const batchDirectory = option('--batch', DEFAULT_BATCH);
const outputDirectory = option('--output', DEFAULT_OUTPUT);
const readJson = async (path) => JSON.parse(await readFile(path, 'utf8'));
const finite = (value) => typeof value === 'number' && Number.isFinite(value) ? value : null;
const mean = (values) => values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
const extrema = (values, fn) => values.length ? fn(...values) : null;
const metricValues = (points, key) => points.map((point) => finite(point[key])).filter((value) => value !== null);
const summarizeSeries = (points, key) => {
  const values = metricValues(points, key);
  return { initial: values[0] ?? null, final: values.at(-1) ?? null, mean: mean(values), maximum: extrema(values, Math.max), minimum: extrema(values, Math.min) };
};
const csvCell = (value) => `"${String(value ?? '').replaceAll('"', '""')}"`;
const csv = (rows) => {
  if (!rows.length) return '';
  const headers = [...new Set(rows.flatMap(Object.keys))];
  return `${[headers, ...rows.map((row) => headers.map((key) => row[key]))].map((row) => row.map(csvCell).join(',')).join('\n')}\n`;
};
const quantile = (sorted, probability) => {
  if (!sorted.length) return null;
  const index = (sorted.length - 1) * probability;
  const lower = Math.floor(index); const upper = Math.ceil(index);
  return sorted[lower] + (sorted[upper] - sorted[lower]) * (index - lower);
};
let randomState = BOOTSTRAP_SEED >>> 0;
const random = () => { randomState += 0x6d2b79f5; let value = randomState; value = Math.imul(value ^ value >>> 15, value | 1); value ^= value + Math.imul(value ^ value >>> 7, value | 61); return ((value ^ value >>> 14) >>> 0) / 4294967296; };
const statistics = (rawValues) => {
  const values = rawValues.filter((value) => finite(value) !== null);
  if (!values.length) return { mean: null, median: null, standardDeviation: null, min: null, max: null, validEpisodes: 0, ci95Low: null, ci95High: null };
  const average = mean(values);
  const ordered = [...values].sort((left, right) => left - right);
  const bootstrap = new Array(BOOTSTRAP_SAMPLES);
  for (let sample = 0; sample < BOOTSTRAP_SAMPLES; sample += 1) {
    let sum = 0;
    for (let index = 0; index < values.length; index += 1) sum += values[Math.floor(random() * values.length)];
    bootstrap[sample] = sum / values.length;
  }
  bootstrap.sort((left, right) => left - right);
  return {
    mean: average,
    median: quantile(ordered, 0.5),
    standardDeviation: values.length > 1 ? Math.sqrt(values.reduce((sum, value) => sum + (value - average) ** 2, 0) / (values.length - 1)) : 0,
    min: ordered[0], max: ordered.at(-1), validEpisodes: values.length,
    ci95Low: quantile(bootstrap, 0.025), ci95High: quantile(bootstrap, 0.975),
  };
};
const groupBy = (items, key) => {
  const groups = new Map();
  for (const item of items) { const value = key(item); const group = groups.get(value) ?? []; group.push(item); groups.set(value, group); }
  return groups;
};
const keyOf = (...values) => values.join('|');
const readOptionalJson = async (path) => { try { return await readJson(path); } catch { return null; } };

const resolvedText = await readFile(resolve(batchDirectory, 'resolved-manifest.json'), 'utf8');
const resolvedManifest = JSON.parse(resolvedText);
if (resolvedManifest.batchId !== 'gate1a-scenario-sweep-v1') throw new Error(`Unexpected source batch: ${resolvedManifest.batchId}.`);
if (resolvedManifest.runs.length !== EXPECTED_RUNS) throw new Error(`Expected ${EXPECTED_RUNS} resolved runs, found ${resolvedManifest.runs.length}.`);
const runIds = resolvedManifest.runs.map((run) => run.runId);
if (new Set(runIds).size !== runIds.length) throw new Error('Resolved manifest contains duplicate run IDs.');

const seedRows = [];
const missingRuns = [];
const errorRuns = [];
for (const run of resolvedManifest.runs) {
  const runDirectory = resolve(batchDirectory, 'runs', run.runId);
  const status = await readOptionalJson(resolve(runDirectory, 'status.json'));
  if (!status) { missingRuns.push({ runId: run.runId, reason: 'missing status.json' }); continue; }
  if (status.status === 'ERROR') { errorRuns.push({ runId: run.runId, message: status.message ?? '' }); continue; }
  if (status.status !== 'COMPLETED') { missingRuns.push({ runId: run.runId, reason: `runner status ${status.status}` }); continue; }
  const result = await readOptionalJson(resolve(runDirectory, 'result.json'));
  const provenance = await readOptionalJson(resolve(runDirectory, 'provenance.json'));
  const snapshot = await readOptionalJson(resolve(runDirectory, 'snapshots', 'snapshot-0p0s.json'));
  if (!result || !provenance || !snapshot) { missingRuns.push({ runId: run.runId, reason: 'missing result/provenance/initial snapshot' }); continue; }
  const points = result.timeSeries ?? [];
  const crowding = summarizeSeries(points, 'crowding');
  const fragmentation = summarizeSeries(points, 'fragmentation');
  const progress = summarizeSeries(points, 'meanProgress');
  const speedVariance = summarizeSeries(points, 'speedVariance');
  const longitudinalSpread = summarizeSeries(points, 'longitudinalSpread');
  const lateralSpread = summarizeSeries(points, 'lateralSpread');
  const sensing = summarizeSeries(points, 'averageSensingDegree');
  const communication = summarizeSeries(points, 'averageCommunicationDegree');
  const clearance = summarizeSeries(points, 'minimumInterDroneDistance');
  const swarmSpeed = summarizeSeries(points, 'averageSwarmSpeed');
  const alignment = summarizeSeries(points, 'alignment');
  seedRows.push({
    width: run.spec.gate1a.width, robotCount: run.config.droneCount, lagRegime: run.spec.gate1a.lagRegime,
    seed: run.config.seed, sharedCommand: run.config.sharedCommand, runId: run.runId,
    status: result.status, completed: result.status === 'COMPLETED' ? 1 : 0,
    simulationDuration: result.simulationDuration, completionTime: finite(result.summary.completionTime),
    goalCompletionPercent: finite(result.summary.goalCompletionPercent), finalProgress: progress.final,
    progressInitial: progress.initial, progressMean: progress.mean, progressMaximum: progress.maximum, progressMinimum: progress.minimum,
    crowdingInitial: crowding.initial, crowdingFinal: crowding.final, meanCrowding: crowding.mean, peakCrowding: crowding.maximum, minimumCrowding: crowding.minimum,
    fragmentationInitial: fragmentation.initial, finalFragmentation: fragmentation.final, meanFragmentation: fragmentation.mean, peakFragmentation: fragmentation.maximum, minimumFragmentation: fragmentation.minimum,
    speedVarianceInitial: speedVariance.initial, speedVarianceFinal: speedVariance.final, meanSpeedVariance: speedVariance.mean, peakSpeedVariance: speedVariance.maximum, minimumSpeedVariance: speedVariance.minimum,
    longitudinalSpreadInitial: longitudinalSpread.initial, longitudinalSpreadFinal: longitudinalSpread.final, meanLongitudinalSpread: longitudinalSpread.mean, maximumLongitudinalSpread: longitudinalSpread.maximum, minimumLongitudinalSpread: longitudinalSpread.minimum,
    lateralSpreadInitial: lateralSpread.initial, lateralSpreadFinal: lateralSpread.final, meanLateralSpread: lateralSpread.mean, maximumLateralSpread: lateralSpread.maximum, minimumLateralSpread: lateralSpread.minimum,
    clearanceInitial: clearance.initial, clearanceFinal: clearance.final, meanClearance: clearance.mean, maximumClearance: clearance.maximum, minimumClearance: clearance.minimum,
    swarmSpeedInitial: swarmSpeed.initial, swarmSpeedFinal: swarmSpeed.final, meanSwarmSpeed: swarmSpeed.mean, maximumSwarmSpeed: swarmSpeed.maximum, minimumSwarmSpeed: swarmSpeed.minimum,
    alignmentInitial: alignment.initial, alignmentFinal: alignment.final, meanAlignment: alignment.mean, maximumAlignment: alignment.maximum, minimumAlignment: alignment.minimum,
    totalCollisions: finite(result.summary.totalCollisions), droneCollisions: finite(result.summary.droneCollisions), realDroneCollisions: finite(result.summary.realDroneCollisions),
    wallCollisions: finite(result.summary.wallCollisions), separationViolations: finite(result.summary.separationViolations),
    sensingDegreeInitial: sensing.initial, sensingDegreeFinal: sensing.final, meanSensingDegree: sensing.mean, maximumSensingDegree: sensing.maximum, minimumSensingDegree: sensing.minimum,
    communicationDegreeInitial: communication.initial, communicationDegreeFinal: communication.final, meanCommunicationDegree: communication.mean, maximumCommunicationDegree: communication.maximum, minimumCommunicationDegree: communication.minimum,
    initialStateHash: provenance.initialStateHash, mapFingerprint: provenance.mapFingerprint,
    configFingerprint: provenance.configFingerprint, subsetSeed: run.config.responseLag.subsetSeed,
    affectedDroneIds: JSON.stringify(snapshot.affectedResponseLagDroneIds ?? []),
  });
}

const integrityErrors = [];
const expectedCommands = '0.1,0.2,0.3,0.4,0.5,0.6,0.7,0.8,0.9,1';
for (const [pairKey, rows] of groupBy(seedRows, (row) => keyOf(row.width, row.robotCount, row.lagRegime, row.seed))) {
  const commands = [...new Set(rows.map((row) => row.sharedCommand))].sort((left, right) => left - right).join(',');
  if (rows.length === 10 && commands !== expectedCommands) integrityErrors.push(`${pairKey}: invalid command grid ${commands}`);
  for (const field of ['initialStateHash', 'mapFingerprint', 'subsetSeed', 'affectedDroneIds']) {
    if (new Set(rows.map((row) => String(row[field]))).size !== 1) integrityErrors.push(`${pairKey}: paired ${field} mismatch`);
  }
}
if (integrityErrors.length) throw new Error(`Paired-design integrity failure:\n${integrityErrors.join('\n')}`);

const analysisMetrics = [
  'completed', 'goalCompletionPercent', 'finalProgress', 'completionTime', 'meanCrowding', 'peakCrowding',
  'meanFragmentation', 'peakFragmentation', 'finalFragmentation', 'meanSpeedVariance', 'meanLongitudinalSpread',
  'meanLateralSpread', 'minimumClearance', 'totalCollisions', 'droneCollisions', 'wallCollisions',
  'separationViolations', 'meanSensingDegree', 'meanCommunicationDegree',
];
const responseRows = [];
for (const rows of groupBy(seedRows, (row) => keyOf(row.width, row.robotCount, row.lagRegime, row.sharedCommand)).values()) {
  const first = rows[0];
  const response = { width: first.width, robotCount: first.robotCount, lagRegime: first.lagRegime, sharedCommand: first.sharedCommand, episodeCount: rows.length };
  for (const metric of analysisMetrics) {
    const stats = statistics(rows.map((row) => row[metric]));
    for (const [name, value] of Object.entries(stats)) response[`${metric}_${name}`] = value;
  }
  responseRows.push(response);
}

const pairedRows = [];
for (const rows of groupBy(seedRows, (row) => keyOf(row.width, row.robotCount, row.lagRegime)).values()) {
  const references = new Map(rows.filter((row) => row.sharedCommand === 1).map((row) => [row.seed, row]));
  for (const commandRows of groupBy(rows, (row) => row.sharedCommand).values()) {
    const first = commandRows[0];
    const output = { width: first.width, robotCount: first.robotCount, lagRegime: first.lagRegime, sharedCommand: first.sharedCommand, referenceCommand: 1 };
    for (const metric of ['finalProgress', 'meanCrowding', 'meanFragmentation', 'totalCollisions', 'minimumClearance']) {
      const differences = commandRows.flatMap((row) => { const reference = references.get(row.seed); return reference && finite(row[metric]) !== null && finite(reference[metric]) !== null ? [row[metric] - reference[metric]] : []; });
      const stats = statistics(differences);
      for (const [name, value] of Object.entries(stats)) output[`${metric}Difference_${name}`] = value;
    }
    pairedRows.push(output);
  }
}

const paretoRows = [];
const conditionRows = [];
for (const rows of groupBy(responseRows, (row) => keyOf(row.width, row.robotCount, row.lagRegime)).values()) {
  const objectives = rows.map((row) => ({ row, values: [row.finalProgress_mean, -row.meanCrowding_mean, -row.meanFragmentation_mean, -row.totalCollisions_mean] }));
  const efficient = [];
  for (const candidate of objectives) {
    const dominators = objectives.filter((other) => other !== candidate && other.values.every((value, index) => value >= candidate.values[index]) && other.values.some((value, index) => value > candidate.values[index]));
    const isEfficient = dominators.length === 0;
    if (isEfficient) efficient.push(candidate.row.sharedCommand);
    paretoRows.push({ width: candidate.row.width, robotCount: candidate.row.robotCount, lagRegime: candidate.row.lagRegime, sharedCommand: candidate.row.sharedCommand, paretoEfficient: isEfficient, dominatedBy: dominators.map((item) => item.row.sharedCommand).join(';'), meanFinalProgress: candidate.row.finalProgress_mean, completionRate: candidate.row.completed_mean, meanCrowding: candidate.row.meanCrowding_mean, meanFragmentation: candidate.row.meanFragmentation_mean, meanTotalCollisions: candidate.row.totalCollisions_mean });
  }
  const first = rows[0];
  const range = (field) => Math.max(...rows.map((row) => row[field])) - Math.min(...rows.map((row) => row[field]));
  conditionRows.push({
    width: first.width, robotCount: first.robotCount, lagRegime: first.lagRegime,
    completionRateRange: range('completed_mean'), progressRange: range('finalProgress_mean'), crowdingRange: range('meanCrowding_mean'),
    fragmentationRange: range('meanFragmentation_mean'), contactRange: range('totalCollisions_mean'),
    paretoCommandSet: efficient.sort((left, right) => left - right).join(';'),
    commandsWithAnyCompletion: rows.filter((row) => row.completed_max > 0).length,
    paretoCommandCount: efficient.length,
    validRuns: rows.reduce((sum, row) => sum + row.episodeCount, 0), complete: rows.every((row) => row.episodeCount === 5),
  });
}

await mkdir(outputDirectory, { recursive: true });
await writeFile(resolve(outputDirectory, 'seed_level_results.csv'), csv(seedRows));
await writeFile(resolve(outputDirectory, 'command_response.csv'), csv(responseRows));
await writeFile(resolve(outputDirectory, 'paired_differences_vs_u1.csv'), csv(pairedRows));
await writeFile(resolve(outputDirectory, 'condition_summary.csv'), csv(conditionRows));
await writeFile(resolve(outputDirectory, 'pareto_fronts.csv'), csv(paretoRows));
await writeFile(resolve(outputDirectory, 'missing_or_error_runs.csv'), csv([...missingRuns.map((item) => ({ type: 'MISSING', ...item })), ...errorRuns.map((item) => ({ type: 'ERROR', ...item }))]));
const batchProvenance = await readJson(resolve(batchDirectory, 'provenance.json'));
const statusCounts = Object.fromEntries([...groupBy(seedRows, (row) => row.status)].map(([status, rows]) => [status, rows.length]));
const metadata = {
  sourceBatchId: resolvedManifest.batchId,
  resolvedManifestSha256: createHash('sha256').update(resolvedText).digest('hex'),
  gitCommit: batchProvenance.gitCommit,
  gitDirty: batchProvenance.gitDirty,
  simulatorIdentifier: batchProvenance.simulatorVersion,
  analysisVersion: ANALYSIS_VERSION,
  analysisTimestamp: new Date().toISOString(),
  bootstrapSeed: BOOTSTRAP_SEED,
  bootstrapSamples: BOOTSTRAP_SAMPLES,
  expectedRuns: EXPECTED_RUNS,
  validRuns: seedRows.length,
  missingRuns: missingRuns.length,
  errorRuns: errorRuns.length,
  statusCounts,
  pairedIntegrityErrors: integrityErrors,
  unavailableFields: ['NO_PROGRESS is not a distinct production terminal status; no-progress termination is reported as TIMEOUT.'],
};
await writeFile(resolve(outputDirectory, 'analysis_metadata.json'), `${JSON.stringify(metadata, null, 2)}\n`);
console.log(JSON.stringify({ outputDirectory, ...metadata }, null, 2));
