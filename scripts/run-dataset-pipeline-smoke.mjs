#!/usr/bin/env node

import { mkdtemp, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import {
  canonicalJson,
  collectProvenance,
  createRunnerRuntime,
  resolveSingleConfig,
} from './experiment-runner-lib.mjs';

const mode = process.argv.includes('--preflight') ? 'preflight' : 'full';
const configPath = resolve('experiments/dataset-smoke/dataset-pipeline-smoke-v1.json');
const definition = JSON.parse(await readFile(configPath, 'utf8'));
const outputDirectory = resolve(mode === 'preflight' ? 'dataset_pipeline_smoke_preflight' : 'dataset_pipeline_smoke');
const lagRegimes = {
  L0_NORMAL: { enabled: false, nominalLag: 0, degradedLag: 0, affectedFraction: 0, changeTime: 0 },
  L1_MODERATE: { enabled: true, nominalLag: 0, degradedLag: 0.5, affectedFraction: 0.5, changeTime: 0 },
  L2_STRONG: { enabled: true, nominalLag: 0, degradedLag: 1, affectedFraction: 0.5, changeTime: 0 },
};
const episodes = mode === 'preflight' ? definition.sourceEpisodes.slice(0, 1) : definition.sourceEpisodes;
const checkpointTimes = mode === 'preflight' ? [definition.checkpointTimes[0]] : definition.checkpointTimes;
const candidateCommands = mode === 'preflight' ? [0.1, 0.5, 1] : definition.candidateCommands;
const horizons = definition.horizonsSeconds;
const expected = {
  sourceEpisodes: episodes.length,
  checkpoints: episodes.length * checkpointTimes.length,
  branches: episodes.length * checkpointTimes.length * candidateCommands.length,
  horizonRows: episodes.length * checkpointTimes.length * candidateCommands.length * horizons.length,
};
const observableFields = [
  'time', 'phase', 'goalReachedCount', 'connectedComponents', 'isolatedDrones', 'largestComponentPercent',
  'averageCommunicationDegree', 'averageSensingDegree', 'alignment', 'collisionCount', 'realCollisionCount',
  'separationViolationCount', 'wallCollisionCount', 'swarmSpread', 'averageSwarmSpeed', 'speedVariance',
  'meanLongitudinalSpeed', 'longitudinalSpread', 'lateralSpread', 'crowding', 'meanProgress', 'fragmentation',
  'normalizedAverageSpeed', 'normalizedSpeedVariance', 'normalizedMeanLongitudinalSpeed',
  'normalizedMinimumInterDroneDistance', 'normalizedAverageNearestNeighborDistance',
  'normalizedLongitudinalSpread', 'normalizedLateralSpread', 'currentCommand', 'previousCommand',
  'maximumObservedSpeed', 'minimumInterDroneDistance', 'averagePairwiseDistance', 'averageNearestNeighborDistance',
];
const forbiddenModelKeys = ['degradedlag', 'nominallag', 'affectedfraction', 'affecteddroneids', 'lagregime', 'changetime', 'recoverytime', 'subsetseed'];
const futureOnlyKeys = ['candidateu', 'horizonseconds', 'exacthorizonreached', 'terminal', 'branchid'];
const finite = (value) => typeof value === 'number' && Number.isFinite(value) ? value : null;
const timeKey = (value) => value.toFixed(9);
const jsonLine = (value) => `${JSON.stringify(value)}\n`;
const csvCell = (value) => `"${String(value ?? '').replaceAll('"', '""')}"`;
const toCsv = (rows) => {
  if (!rows.length) return '';
  const headers = [...new Set(rows.flatMap(Object.keys))];
  return `${[headers, ...rows.map((row) => headers.map((key) => row[key]))].map((row) => row.map(csvCell).join(',')).join('\n')}\n`;
};
const directoryBytes = async (path) => {
  let bytes = 0;
  for (const entry of await readdir(path, { withFileTypes: true })) {
    const child = resolve(path, entry.name);
    bytes += entry.isDirectory() ? await directoryBytes(child) : (await stat(child)).size;
  }
  return bytes;
};
const hasForbiddenKey = (value) => {
  if (Array.isArray(value)) return value.some(hasForbiddenKey);
  if (!value || typeof value !== 'object') return false;
  return Object.entries(value).some(([key, child]) => forbiddenModelKeys.some((forbidden) => key.toLowerCase().includes(forbidden)) || hasForbiddenKey(child));
};
const hasFutureOnlyKey = (value) => {
  if (Array.isArray(value)) return value.some(hasFutureOnlyKey);
  if (!value || typeof value !== 'object') return false;
  return Object.entries(value).some(([key, child]) => futureOnlyKeys.includes(key.toLowerCase()) || hasFutureOnlyKey(child));
};
const observablePoint = (point) => Object.fromEntries(observableFields.filter((key) => point[key] !== undefined).map((key) => [key === 'time' ? 'simulationTime' : key, point[key]]));
const branchId = (checkpointId, candidate) => `${checkpointId}-u${String(candidate).replace('.', 'p')}`;

if (definition.version !== 1) throw new Error(`Unsupported smoke definition version ${definition.version}.`);
if (mode === 'full' && (episodes.length !== 10 || checkpointTimes.length !== 5 || candidateCommands.length !== 10)) throw new Error('Full smoke dimensions do not match 10 × 5 × 10.');
for (const time of [...checkpointTimes, ...horizons]) if (Math.abs(time / 0.1 - Math.round(time / 0.1)) > 1e-9) throw new Error(`Time ${time} is incompatible with dt=0.1.`);

await rm(outputDirectory, { recursive: true, force: true });
await mkdir(resolve(outputDirectory, 'snapshots'), { recursive: true });
const runtime = await createRunnerRuntime();
const wallStart = performance.now();
const startRssBytes = process.memoryUsage().rss;
let peakRssBytes = startRssBytes;
let totalSimulatedBranchSeconds = 0;
let totalSimulatedSourceSeconds = 0;
const sourceRecords = [];
const outcomeRows = [];
const checkpointAudits = [];
const sampleMemory = () => { peakRssBytes = Math.max(peakRssBytes, process.memoryUsage().rss); };

const simulateCandidates = async (resolvedRun, checkpointId, sourceSnapshot, snapshotHash, commands) => {
  const outcomes = [];
  const branchAudits = [];
  const sourceBefore = canonicalJson(sourceSnapshot);
  const startingTime = sourceSnapshot.simulationTime;
  for (const candidate of commands) {
    const engine = runtime.ExperimentEngine.fromSnapshot(resolvedRun.config, sourceSnapshot);
    const restoredSnapshot = engine.snapshot();
    const restoredHash = await runtime.stableHash(restoredSnapshot);
    const startRobotStateHash = await runtime.stableHash({ simulationTime: restoredSnapshot.simulationTime, drones: restoredSnapshot.drones, droneStates: restoredSnapshot.droneStates });
    const affectedIds = JSON.stringify(restoredSnapshot.affectedResponseLagDroneIds);
    engine.setSharedCommand(candidate);
    engine.start();
    const targets = new Map(horizons.map((horizon) => [timeKey(startingTime + horizon), horizon]));
    const captured = new Set();
    while (engine.status === 'RUNNING' && captured.size < horizons.length) {
      engine.step();
      const horizon = targets.get(timeKey(engine.simulationTime));
      if (horizon !== undefined) {
        const live = engine.getLiveMetrics();
        outcomes.push({ checkpointId, snapshotHash, branchId: branchId(checkpointId, candidate), candidateU: candidate, horizonSeconds: horizon, exactHorizonReached: true, terminal: engine.status !== 'RUNNING', actualSimulationTime: engine.simulationTime, engineStatus: engine.status, progress: finite(live.meanProgress), crowding: finite(live.crowding), fragmentation: finite(live.fragmentation), speedVariance: finite(live.speedVariance), longitudinalSpread: finite(live.longitudinalSpread), lateralSpread: finite(live.lateralSpread), minimumInterDroneDistance: finite(live.minimumInterDroneDistance), totalCollisions: live.totalCollisions, droneCollisions: live.collisions, realDroneCollisions: live.realCollisions, wallCollisions: live.wallCollisions, separationViolations: live.separationViolations, averageSensingDegree: finite(live.averageSensingDegree), averageCommunicationDegree: finite(live.averageCommunicationDegree) });
        captured.add(horizon);
      }
    }
    const terminalLive = engine.getLiveMetrics();
    for (const horizon of horizons.filter((value) => !captured.has(value))) outcomes.push({ checkpointId, snapshotHash, branchId: branchId(checkpointId, candidate), candidateU: candidate, horizonSeconds: horizon, exactHorizonReached: false, terminal: true, actualSimulationTime: engine.simulationTime, engineStatus: engine.status, progress: finite(terminalLive.meanProgress), crowding: finite(terminalLive.crowding), fragmentation: finite(terminalLive.fragmentation), speedVariance: finite(terminalLive.speedVariance), longitudinalSpread: finite(terminalLive.longitudinalSpread), lateralSpread: finite(terminalLive.lateralSpread), minimumInterDroneDistance: finite(terminalLive.minimumInterDroneDistance), totalCollisions: terminalLive.totalCollisions, droneCollisions: terminalLive.collisions, realDroneCollisions: terminalLive.realCollisions, wallCollisions: terminalLive.wallCollisions, separationViolations: terminalLive.separationViolations, averageSensingDegree: finite(terminalLive.averageSensingDegree), averageCommunicationDegree: finite(terminalLive.averageCommunicationDegree) });
    totalSimulatedBranchSeconds += engine.simulationTime - startingTime;
    branchAudits.push({ candidate, restoredHash, startRobotStateHash, startTime: restoredSnapshot.simulationTime, affectedIds, mapFingerprint: restoredSnapshot.mapFingerprint, configFingerprint: restoredSnapshot.configFingerprint });
    sampleMemory();
  }
  const sourceAfter = canonicalJson(sourceSnapshot);
  return { outcomes, branchAudits, sourceImmutable: sourceBefore === sourceAfter };
};

let repeatabilityReference = null;
let repeatabilityContext = null;
try {
  for (const episode of episodes) {
    const responseLag = { ...lagRegimes[episode.lagRegime], subsetSeed: episode.seed };
    if (!responseLag) throw new Error(`Unknown lag regime ${episode.lagRegime}.`);
    const single = await resolveSingleConfig(runtime, {
      version: 1,
      batchId: `dataset-smoke-${episode.sourceEpisodeId}`,
      outputDirectory,
      run: { scenario: { type: 'straight-bottleneck', gapWidth: episode.width }, seed: episode.seed, robotCount: episode.robotCount, sharedCommand: episode.sourceCommand, durationLimit: 60, metricsSamplingHz: 10, responseLag },
    }, dirname(configPath));
    const resolvedRun = single.resolvedRuns[0];
    const engine = new runtime.ExperimentEngine(resolvedRun.config, resolvedRun.initialState);
    engine.start();
    const pending = new Set(checkpointTimes.map(timeKey));
    while (engine.status === 'RUNNING' && pending.size) {
      engine.step();
      const key = timeKey(engine.simulationTime);
      if (!pending.has(key)) continue;
      if (engine.status !== 'RUNNING') throw new Error(`${episode.sourceEpisodeId} became terminal at checkpoint ${engine.simulationTime}.`);
      pending.delete(key);
      const checkpointTime = engine.simulationTime;
      const checkpointId = `${episode.sourceEpisodeId}-t${checkpointTime.toFixed(1).replace('.', 'p')}`;
      const snapshot = engine.snapshot();
      const snapshotHash = await runtime.stableHash(snapshot);
      const historyStart = checkpointTime - definition.historyWindowSeconds;
      const history = snapshot.timeSeries.filter((point) => point.time >= historyStart - 1e-9 && point.time <= checkpointTime + 1e-9).map(observablePoint);
      const lastHistory = history.at(-1);
      if (!history.length || timeKey(lastHistory.simulationTime) !== timeKey(checkpointTime)) throw new Error(`${checkpointId}: history does not end at checkpoint.`);
      const sourceRecord = {
        sourceEpisodeId: episode.sourceEpisodeId,
        checkpointId,
        snapshotHash,
        modelInput: { history },
        knownContext: { scenarioId: resolvedRun.config.mapId, bottleneckWidth: episode.width, robotCount: episode.robotCount, checkpointSimulationTime: checkpointTime, routeGeometry: resolvedRun.config.mapSnapshot.route },
        auditMetadata: { sourceSeed: episode.seed, sourceCommand: episode.sourceCommand, lagRegime: episode.lagRegime, trueLagConfig: responseLag, affectedDroneIds: snapshot.affectedResponseLagDroneIds, configFingerprint: snapshot.configFingerprint, mapFingerprint: snapshot.mapFingerprint, initialStateHash: resolvedRun.fingerprints.initialState, snapshotVersion: snapshot.version },
      };
      if (hasForbiddenKey(sourceRecord.modelInput)) throw new Error(`${checkpointId}: hidden lag leaked into modelInput.`);
      await writeFile(resolve(outputDirectory, 'snapshots', `${checkpointId}.json`), `${JSON.stringify(snapshot, null, 2)}\n`);
      sourceRecords.push(sourceRecord);
      const simulation = await simulateCandidates(resolvedRun, checkpointId, snapshot, snapshotHash, candidateCommands);
      const checkpointProgress = finite(lastHistory.meanProgress);
      for (const outcome of simulation.outcomes) outcomeRows.push({ sourceEpisodeId: episode.sourceEpisodeId, checkpointId, snapshotHash, branchId: outcome.branchId, sourceSeed: episode.seed, sourceCommand: episode.sourceCommand, scenarioId: resolvedRun.config.mapId, width: episode.width, robotCount: episode.robotCount, candidateU: outcome.candidateU, horizonSeconds: outcome.horizonSeconds, exactHorizonReached: outcome.exactHorizonReached, terminal: outcome.terminal, actualSimulationTime: outcome.actualSimulationTime, engineStatus: outcome.engineStatus, progress: outcome.progress, progressDelta: outcome.progress === null || checkpointProgress === null ? null : outcome.progress - checkpointProgress, crowding: outcome.crowding, crowdingDelta: outcome.crowding === null ? null : outcome.crowding - lastHistory.crowding, fragmentation: outcome.fragmentation, fragmentationDelta: outcome.fragmentation === null ? null : outcome.fragmentation - lastHistory.fragmentation, speedVariance: outcome.speedVariance, longitudinalSpread: outcome.longitudinalSpread, lateralSpread: outcome.lateralSpread, minimumInterDroneDistance: outcome.minimumInterDroneDistance, totalCollisions: outcome.totalCollisions, totalCollisionsDelta: outcome.totalCollisions - snapshot.collisionCount - snapshot.wallCollisionCount, droneCollisions: outcome.droneCollisions, realDroneCollisions: outcome.realDroneCollisions, wallCollisions: outcome.wallCollisions, separationViolations: outcome.separationViolations, averageSensingDegree: outcome.averageSensingDegree, averageCommunicationDegree: outcome.averageCommunicationDegree });
      const branchStartHashes = new Set(simulation.branchAudits.map((item) => item.restoredHash));
      const robotStateHashes = new Set(simulation.branchAudits.map((item) => item.startRobotStateHash));
      const startTimes = new Set(simulation.branchAudits.map((item) => timeKey(item.startTime)));
      const affectedSets = new Set(simulation.branchAudits.map((item) => item.affectedIds));
      checkpointAudits.push({ checkpointId, snapshotHash, sourceImmutable: simulation.sourceImmutable, sameRestoredSnapshot: branchStartHashes.size === 1 && branchStartHashes.has(snapshotHash), sameRobotStartState: robotStateHashes.size === 1, sameStartTime: startTimes.size === 1 && startTimes.has(timeKey(checkpointTime)), sameLagSubset: affectedSets.size === 1 && affectedSets.has(JSON.stringify(snapshot.affectedResponseLagDroneIds)), candidateCount: simulation.branchAudits.length });
      if (!repeatabilityReference) { repeatabilityReference = simulation.outcomes; repeatabilityContext = { resolvedRun, checkpointId, snapshot, snapshotHash }; }
      sampleMemory();
    }
    totalSimulatedSourceSeconds += engine.simulationTime;
    if (pending.size) throw new Error(`${episode.sourceEpisodeId} terminated before checkpoints: ${[...pending].join(', ')}.`);
  }

  const temporaryRepeat = await mkdtemp(resolve(tmpdir(), 'dataset-smoke-repeatability-'));
  const repeated = await simulateCandidates(repeatabilityContext.resolvedRun, repeatabilityContext.checkpointId, repeatabilityContext.snapshot, repeatabilityContext.snapshotHash, candidateCommands);
  await writeFile(resolve(temporaryRepeat, 'repeated-outcomes.json'), `${JSON.stringify(repeated.outcomes, null, 2)}\n`);
  const repeatedFromDisk = JSON.parse(await readFile(resolve(temporaryRepeat, 'repeated-outcomes.json'), 'utf8'));
  const repeatabilityPassed = canonicalJson(repeatabilityReference) === canonicalJson(repeatedFromDisk);
  await rm(temporaryRepeat, { recursive: true, force: true });

  const historyChecks = sourceRecords.map((record) => {
    const times = record.modelInput.history.map((point) => point.simulationTime);
    const checkpoint = record.knownContext.checkpointSimulationTime;
    return { checkpointId: record.checkpointId, sampleCount: times.length, startTime: times[0], endTime: times.at(-1), strictlyOrdered: times.every((time, index) => index === 0 || time > times[index - 1]), noFuture: times.every((time) => time <= checkpoint + 1e-9), exactEndpoint: timeKey(times.at(-1)) === timeKey(checkpoint), windowStartsOnOrAfterBoundary: times[0] >= checkpoint - definition.historyWindowSeconds - 1e-9, hiddenLagLeakage: hasForbiddenKey(record.modelInput), futureActionOrOutcomeLeakage: hasFutureOnlyKey(record.modelInput) };
  });
  const checkpointGroups = Map.groupBy(outcomeRows, (row) => row.checkpointId);
  const branchKeys = new Set(outcomeRows.map((row) => row.branchId));
  const horizonKeys = outcomeRows.map((row) => `${row.branchId}|${row.horizonSeconds}`);
  const uniqueHorizonKeys = new Set(horizonKeys);
  const commandGrid = candidateCommands.join(',');
  const perCheckpointCommandsCorrect = [...checkpointGroups.values()].every((rows) => [...new Set(rows.map((row) => row.candidateU))].sort((left, right) => left - right).join(',') === commandGrid);
  const perBranchHorizonsCorrect = [...Map.groupBy(outcomeRows, (row) => row.branchId).values()].every((rows) => [...new Set(rows.map((row) => row.horizonSeconds))].sort((left, right) => left - right).join(',') === horizons.join(','));
  const horizonTimestampsCorrect = outcomeRows.every((row) => !row.exactHorizonReached || timeKey(row.actualSimulationTime) === timeKey(sourceRecords.find((item) => item.checkpointId === row.checkpointId).knownContext.checkpointSimulationTime + row.horizonSeconds));
  const integrity = {
    mode,
    verdict: 'PENDING',
    expected,
    actual: { sourceEpisodes: new Set(sourceRecords.map((item) => item.sourceEpisodeId)).size, checkpoints: sourceRecords.length, uniqueSnapshots: new Set(sourceRecords.map((item) => item.snapshotHash)).size, branches: branchKeys.size, horizonRows: outcomeRows.length, exactHorizonRows: outcomeRows.filter((row) => row.exactHorizonReached).length, earlyTerminalRows: outcomeRows.filter((row) => !row.exactHorizonReached).length, duplicateHorizonRows: horizonKeys.length - uniqueHorizonKeys.size, missingHorizonRows: expected.horizonRows - uniqueHorizonKeys.size, runnerErrors: 0 },
    checks: {
      dimensionsMatch: sourceRecords.length === expected.checkpoints && branchKeys.size === expected.branches && outcomeRows.length === expected.horizonRows,
      uniqueSnapshotPerCheckpoint: new Set(sourceRecords.map((item) => item.snapshotHash)).size === sourceRecords.length,
      candidateGridExact: perCheckpointCommandsCorrect,
      horizonsExact: perBranchHorizonsCorrect,
      noDuplicateRecords: horizonKeys.length === uniqueHorizonKeys.size,
      noMissingRecords: uniqueHorizonKeys.size === expected.horizonRows,
      sourceSnapshotsImmutable: checkpointAudits.every((item) => item.sourceImmutable),
      branchIndependence: checkpointAudits.every((item) => item.sameRestoredSnapshot && item.sameRobotStartState && item.sameStartTime),
      sameMapAndCompatibleConfig: checkpointAudits.every((item) => item.sameRestoredSnapshot),
      lagSubsetStable: checkpointAudits.every((item) => item.sameLagSubset),
      horizonTimestampsCorrect,
      historyStrictlyOrdered: historyChecks.every((item) => item.strictlyOrdered),
      historyNoFutureLeakage: historyChecks.every((item) => item.noFuture && item.exactEndpoint && item.windowStartsOnOrAfterBoundary),
      candidateActionAndOutcomesAbsentFromHistory: historyChecks.every((item) => !item.futureActionOrOutcomeLeakage),
      hiddenLagAbsentFromModelInput: historyChecks.every((item) => !item.hiddenLagLeakage),
      knownAndAuditContextSeparated: sourceRecords.every((item) => item.knownContext && item.auditMetadata && !('lagRegime' in item.knownContext)),
      repeatabilityPassed,
      groupingIdentifiersPresent: sourceRecords.every((item) => item.sourceEpisodeId && item.checkpointId),
    },
    history: { windowSeconds: definition.historyWindowSeconds, sampleCountMinimum: Math.min(...historyChecks.map((item) => item.sampleCount)), sampleCountMaximum: Math.max(...historyChecks.map((item) => item.sampleCount)), details: historyChecks },
    checkpointAudits,
  };
  integrity.verdict = Object.values(integrity.checks).every(Boolean) && integrity.actual.runnerErrors === 0 ? 'PASS' : 'FAIL';

  const provenance = { ...collectProvenance(), fixedTimeStep: runtime.dt };
  const metadata = { schemaVersion: 1, datasetId: definition.id, mode, description: definition.description, createdAt: new Date().toISOString(), sourceConfig: configPath, observableHistoryFields: observableFields.map((key) => key === 'time' ? 'simulationTime' : key), hiddenAuditOnlyFields: forbiddenModelKeys, candidateCommands, horizonsSeconds: horizons, checkpointTimes, historyWindowSeconds: definition.historyWindowSeconds, provenance };
  await writeFile(resolve(outputDirectory, 'source_states.jsonl'), sourceRecords.map(jsonLine).join(''));
  await writeFile(resolve(outputDirectory, 'branch_outcomes.csv'), toCsv(outcomeRows));
  await writeFile(resolve(outputDirectory, 'integrity_report.json'), `${JSON.stringify(integrity, null, 2)}\n`);
  await writeFile(resolve(outputDirectory, 'metadata.json'), `${JSON.stringify(metadata, null, 2)}\n`);
  const sourceStatesBytes = (await stat(resolve(outputDirectory, 'source_states.jsonl'))).size;
  const branchOutcomesBytes = (await stat(resolve(outputDirectory, 'branch_outcomes.csv'))).size;
  const snapshotsBytes = await directoryBytes(resolve(outputDirectory, 'snapshots'));
  const performanceReport = {
    schemaVersion: 1, mode,
    wallClockSeconds: (performance.now() - wallStart) / 1000,
    totalSimulatedSourceSeconds, totalSimulatedBranchSeconds,
    startRssBytes, peakRssBytes, endRssBytes: process.memoryUsage().rss,
    storage: { sourceStatesBytes, branchOutcomesBytes, snapshotsBytes, totalOutputBytes: 0, averageBytesPerCheckpoint: 0, averageBytesPerBranch: 0 },
  };
  await writeFile(resolve(outputDirectory, 'performance.json'), `${JSON.stringify(performanceReport, null, 2)}\n`);
  for (let pass = 0; pass < 2; pass += 1) {
    performanceReport.storage.totalOutputBytes = await directoryBytes(outputDirectory);
    performanceReport.storage.averageBytesPerCheckpoint = performanceReport.storage.totalOutputBytes / sourceRecords.length;
    performanceReport.storage.averageBytesPerBranch = performanceReport.storage.totalOutputBytes / branchKeys.size;
    await writeFile(resolve(outputDirectory, 'performance.json'), `${JSON.stringify(performanceReport, null, 2)}\n`);
  }
  console.log(JSON.stringify({ outputDirectory, verdict: integrity.verdict, expected, actual: integrity.actual, performance: performanceReport }, null, 2));
  if (integrity.verdict !== 'PASS') process.exitCode = 1;
} finally {
  await runtime.close();
}
