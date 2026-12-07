import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { arch, platform } from 'node:os';
import { basename, dirname, isAbsolute, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { createServer } from 'vite';

export const MANIFEST_VERSION = 1;
export const SNAPSHOT_VERSION = 1;
export const SIMULATOR_VERSION = 'Local Controller / Geometry v1';

const DEFAULT_PARAMETERS = {
  maxSpeed: 3,
  maxAcceleration: 2,
  sensingRange: 5,
  communicationRange: 2,
  separationDistance: 1.5,
  obstacleClearance: 1,
  collisionDistance: 0.25,
  separationWeight: 1,
  alignmentWeight: 1,
  cohesionWeight: 1,
};

const DEFAULT_LAG = { enabled: false, nominalLag: 0, affectedFraction: 0, degradedLag: 0, changeTime: 0 };
const DEFAULT_RUN = {
  seed: 1,
  robotCount: 16,
  sharedCommand: 1,
  durationLimit: 30,
  parameters: DEFAULT_PARAMETERS,
  responseLag: DEFAULT_LAG,
  humanAccelerationScale: 1.2,
  spawnWarmupDuration: 0.8,
  goalCompletionTarget: 100,
  metricsSamplingHz: 10,
  saveTrajectories: false,
  snapshotAtSeconds: [],
};

const isRecord = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const finite = (value) => typeof value === 'number' && Number.isFinite(value);
const canonicalize = (value) => Array.isArray(value)
  ? value.map(canonicalize)
  : isRecord(value)
    ? Object.fromEntries(Object.entries(value).sort(([left], [right]) => left.localeCompare(right)).map(([key, child]) => [key, canonicalize(child)]))
    : value;
export const canonicalJson = (value) => JSON.stringify(canonicalize(value));
const shortHash = (value) => createHash('sha256').update(canonicalJson(value)).digest('hex').slice(0, 12);
const clone = structuredClone;
const mergeRun = (defaults, run) => ({
  ...clone(DEFAULT_RUN), ...clone(defaults ?? {}), ...clone(run ?? {}),
  parameters: { ...DEFAULT_PARAMETERS, ...(defaults?.parameters ?? {}), ...(run?.parameters ?? {}) },
  responseLag: { ...DEFAULT_LAG, ...(defaults?.responseLag ?? {}), ...(run?.responseLag ?? {}) },
  snapshotAtSeconds: [...(run?.snapshotAtSeconds ?? defaults?.snapshotAtSeconds ?? [])],
  ...(defaults?.branching || run?.branching ? { branching: { ...(defaults?.branching ?? {}), ...(run?.branching ?? {}) } } : {}),
});
const arrayAxis = (value, fallback, label) => {
  if (value === undefined) return [fallback];
  if (!Array.isArray(value) || value.length === 0) throw new Error(`${label} must be a non-empty array.`);
  return value;
};
const cartesian = (axes) => axes.reduce((rows, [key, values]) => rows.flatMap((row) => values.map((value) => ({ ...row, [key]: value }))), [{}]);
const pathFrom = (baseDirectory, value) => isAbsolute(value) ? value : resolve(baseDirectory, value);

export async function createRunnerRuntime() {
  const server = await createServer({
    server: { middlewareMode: true, watch: { ignored: ['**/results/**', '**/gate1a_analysis/**', '**/*_validation/**'] } },
    appType: 'custom',
    logLevel: 'silent',
  });
  const engineModule = await server.ssrLoadModule('/src/experiments/engine/ExperimentEngine.ts');
  const initialModule = await server.ssrLoadModule('/src/experiments/engine/initialState.ts');
  const mapModule = await server.ssrLoadModule('/src/experiments/maps/builtInMaps.ts');
  const hashModule = await server.ssrLoadModule('/src/experiments/engine/hash.ts');
  return {
    server,
    ExperimentEngine: engineModule.ExperimentEngine,
    dt: engineModule.EXPERIMENT_FIXED_DT,
    createInitialState: initialModule.createInitialState,
    initialStateGeneratorVersion: initialModule.INITIAL_STATE_GENERATOR_VERSION,
    builtInMaps: mapModule.BUILT_IN_MAPS,
    createBottleneckMap: mapModule.createBottleneckMap,
    createResearchCorridorMap: mapModule.createResearchCorridorMap,
    stableHash: hashModule.stableHash,
    experimentConfigHash: hashModule.experimentConfigHash,
    close: () => server.close(),
  };
}

function validateScenario(runtime, scenario) {
  if (typeof scenario === 'string') scenario = { type: 'built-in', mapId: scenario };
  if (!isRecord(scenario)) throw new Error('scenario must be a built-in map ID or a scenario object.');
  if (scenario.type === 'built-in') {
    if (typeof scenario.mapId !== 'string') throw new Error('built-in scenario requires mapId.');
    const map = runtime.builtInMaps.find((candidate) => candidate.id === scenario.mapId);
    if (!map) throw new Error(`Unknown built-in map: ${scenario.mapId}.`);
    return clone(map);
  }
  if (scenario.type === 'straight-bottleneck' || scenario.type === 'research-corridor') {
    if (!finite(scenario.gapWidth) || scenario.gapWidth <= 0) throw new Error(`${scenario.type} requires a positive gapWidth.`);
    return scenario.type === 'straight-bottleneck' ? runtime.createBottleneckMap(scenario.gapWidth) : runtime.createResearchCorridorMap(scenario.gapWidth);
  }
  throw new Error(`Unsupported scenario type: ${String(scenario.type)}.`);
}

function validateRunSpec(runtime, spec) {
  const errors = [];
  if (!Number.isInteger(spec.seed)) errors.push('seed must be an integer.');
  if (!Number.isInteger(spec.robotCount) || spec.robotCount <= 0) errors.push('robotCount must be a positive integer.');
  if (!finite(spec.sharedCommand) || spec.sharedCommand < 0 || spec.sharedCommand > 1) errors.push('sharedCommand must be within [0, 1].');
  if (!finite(spec.durationLimit) || spec.durationLimit <= 0) errors.push('durationLimit must be positive.');
  if (!finite(spec.metricsSamplingHz) || spec.metricsSamplingHz <= 0) errors.push('metricsSamplingHz must be positive.');
  if (!finite(spec.goalCompletionTarget) || spec.goalCompletionTarget <= 0 || spec.goalCompletionTarget > 100) errors.push('goalCompletionTarget must be within (0, 100].');
  for (const [key, value] of Object.entries(spec.parameters)) if (!finite(value) || value < 0) errors.push(`parameters.${key} must be a non-negative finite number.`);
  const lag = spec.responseLag;
  for (const key of ['nominalLag', 'degradedLag', 'changeTime']) if (!finite(lag[key]) || lag[key] < 0) errors.push(`responseLag.${key} must be non-negative.`);
  if (!finite(lag.affectedFraction) || lag.affectedFraction < 0 || lag.affectedFraction > 1) errors.push('responseLag.affectedFraction must be within [0, 1].');
  if (lag.recoveryTime !== undefined && (!finite(lag.recoveryTime) || lag.recoveryTime < lag.changeTime)) errors.push('responseLag.recoveryTime must be at least changeTime.');
  if (lag.subsetSeed !== undefined && !Number.isInteger(lag.subsetSeed)) errors.push('responseLag.subsetSeed must be an integer.');
  if (lag.affectedDroneIds !== undefined) {
    if (!Array.isArray(lag.affectedDroneIds) || lag.affectedDroneIds.some((id) => !Number.isInteger(id) || id < 0 || id >= spec.robotCount) || new Set(lag.affectedDroneIds).size !== lag.affectedDroneIds.length) errors.push('responseLag.affectedDroneIds must contain unique valid drone IDs.');
  }
  try { validateScenario(runtime, spec.scenario); } catch (error) { errors.push(error.message); }
  if (!Array.isArray(spec.snapshotAtSeconds)) errors.push('snapshotAtSeconds must be an array.');
  if (spec.branching) {
    if (!finite(spec.branching.checkpointSeconds) || spec.branching.checkpointSeconds < 0) errors.push('branching.checkpointSeconds must be non-negative.');
    if (!Array.isArray(spec.branching.candidates) || !spec.branching.candidates.length || spec.branching.candidates.some((value) => !finite(value) || value < 0 || value > 1)) errors.push('branching.candidates must be non-empty values within [0, 1].');
    if (new Set(spec.branching.candidates ?? []).size !== (spec.branching.candidates ?? []).length) errors.push('branching.candidates must not contain duplicates.');
    if (!Array.isArray(spec.branching.horizonsSeconds) || !spec.branching.horizonsSeconds.length || spec.branching.horizonsSeconds.some((value) => !finite(value) || value <= 0)) errors.push('branching.horizonsSeconds must be positive values.');
  }
  if (errors.length) throw new Error(errors.join(' '));
}

function validateTimes(spec, dt, startTime = 0) {
  const targets = [...spec.snapshotAtSeconds, ...(spec.branching ? [spec.branching.checkpointSeconds] : [])];
  for (const value of targets) {
    if (!finite(value) || value < startTime - 1e-9 || value > spec.durationLimit + 1e-9) throw new Error(`checkpoint ${value} must be between ${startTime} and durationLimit ${spec.durationLimit}.`);
    if (Math.abs(value / dt - Math.round(value / dt)) > 1e-9) throw new Error(`checkpoint ${value} is not compatible with fixed dt ${dt}.`);
  }
  for (const horizon of spec.branching?.horizonsSeconds ?? []) {
    if (Math.abs(horizon / dt - Math.round(horizon / dt)) > 1e-9) throw new Error(`branch horizon ${horizon} is not compatible with fixed dt ${dt}.`);
    if (spec.branching.checkpointSeconds + horizon > spec.durationLimit + 1e-9) throw new Error(`branch checkpoint ${spec.branching.checkpointSeconds} plus horizon ${horizon} exceeds durationLimit ${spec.durationLimit}.`);
  }
}

function normalizedRunIdentity(spec) {
  const identity = clone(spec);
  delete identity.name;
  delete identity.outputDirectory;
  return identity;
}

async function resolveOne(runtime, rawSpec, sequence, baseDirectory) {
  const spec = mergeRun({}, rawSpec);
  if (spec.restoreSnapshot) spec.restoreSnapshot = pathFrom(baseDirectory, spec.restoreSnapshot);
  validateRunSpec(runtime, spec);
  validateTimes(spec, runtime.dt);
  const identity = normalizedRunIdentity(spec);
  const identityHash = shortHash(identity);
  const runId = `run-${String(sequence + 1).padStart(6, '0')}-${identityHash}`;
  const map = validateScenario(runtime, spec.scenario);
  const config = {
    id: runId,
    name: spec.name ?? runId,
    mapId: map.id,
    mapSnapshot: map,
    algorithm: 'BOIDS',
    seed: spec.seed,
    droneCount: spec.robotCount,
    durationLimit: spec.durationLimit,
    parameters: clone(spec.parameters),
    sharedCommand: spec.sharedCommand,
    humanAccelerationScale: spec.humanAccelerationScale,
    spawnWarmupDuration: spec.spawnWarmupDuration,
    responseLag: clone(spec.responseLag),
    mission: { goalZoneId: map.goalZones[0]?.id, phaseZones: clone(spec.phaseZones ?? {}) },
    controlMode: 'AUTONOMOUS',
    goalCompletionTarget: spec.goalCompletionTarget,
    ...(spec.noProgressTimeout === undefined ? {} : { noProgressTimeout: spec.noProgressTimeout }),
    metricsSamplingHz: spec.metricsSamplingHz,
    selectedMetrics: [],
    retainRawTimeSeries: true,
  };
  if (!config.mission.goalZoneId) throw new Error(`${runId}: scenario has no goal zone.`);
  const initialState = runtime.createInitialState(config);
  return {
    runId, identityHash, spec, config, initialState,
    fingerprints: {
      config: await runtime.experimentConfigHash(config),
      map: await runtime.stableHash(map),
      initialState: await runtime.stableHash(initialState),
    },
  };
}

export function expandRawBatch(manifest) {
  if (!isRecord(manifest) || manifest.version !== MANIFEST_VERSION) throw new Error(`Unsupported manifest version: ${String(manifest?.version)}. Expected ${MANIFEST_VERSION}.`);
  if (typeof manifest.batchId !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(manifest.batchId)) throw new Error('batchId must be a filesystem-safe non-empty string.');
  if (typeof manifest.outputDirectory !== 'string' || !manifest.outputDirectory) throw new Error('outputDirectory is required.');
  const defaults = manifest.defaults ?? {};
  const expanded = [];
  if (manifest.matrix !== undefined) {
    if (!isRecord(manifest.matrix)) throw new Error('matrix must be an object.');
    const matrix = manifest.matrix;
    const lagMatrix = matrix.responseLag ?? {};
    const base = mergeRun({}, defaults);
    const combinations = cartesian([
      ['scenario', arrayAxis(matrix.scenarios, base.scenario, 'matrix.scenarios')],
      ['seed', arrayAxis(matrix.seeds, base.seed, 'matrix.seeds')],
      ['robotCount', arrayAxis(matrix.robotCounts, base.robotCount, 'matrix.robotCounts')],
      ['sharedCommand', arrayAxis(matrix.sharedCommands, base.sharedCommand, 'matrix.sharedCommands')],
      ['durationLimit', arrayAxis(matrix.durationLimits, base.durationLimit, 'matrix.durationLimits')],
      ['nominalLag', arrayAxis(lagMatrix.nominalLags, base.responseLag.nominalLag, 'matrix.responseLag.nominalLags')],
      ['degradedLag', arrayAxis(lagMatrix.degradedLags, base.responseLag.degradedLag, 'matrix.responseLag.degradedLags')],
      ['affectedFraction', arrayAxis(lagMatrix.affectedFractions, base.responseLag.affectedFraction, 'matrix.responseLag.affectedFractions')],
      ['subsetSeed', arrayAxis(lagMatrix.subsetSeeds, base.responseLag.subsetSeed, 'matrix.responseLag.subsetSeeds')],
      ['affectedDroneIds', arrayAxis(lagMatrix.affectedDroneIdSets, base.responseLag.affectedDroneIds, 'matrix.responseLag.affectedDroneIdSets')],
      ['changeTime', arrayAxis(lagMatrix.changeTimes, base.responseLag.changeTime, 'matrix.responseLag.changeTimes')],
      ['recoveryTime', arrayAxis(lagMatrix.recoveryTimes, base.responseLag.recoveryTime, 'matrix.responseLag.recoveryTimes')],
    ]);
    const repetitions = matrix.repetitions ?? 1;
    if (!Number.isInteger(repetitions) || repetitions <= 0) throw new Error('matrix.repetitions must be a positive integer.');
    for (const combination of combinations) for (let replicateIndex = 0; replicateIndex < repetitions; replicateIndex += 1) {
      const responseLag = { ...base.responseLag, enabled: lagMatrix.enabled ?? base.responseLag.enabled, nominalLag: combination.nominalLag, degradedLag: combination.degradedLag, affectedFraction: combination.affectedFraction, changeTime: combination.changeTime };
      if (combination.subsetSeed !== undefined) responseLag.subsetSeed = combination.subsetSeed; else delete responseLag.subsetSeed;
      if (combination.affectedDroneIds !== undefined) responseLag.affectedDroneIds = clone(combination.affectedDroneIds); else delete responseLag.affectedDroneIds;
      if (combination.recoveryTime !== undefined && combination.recoveryTime !== null) responseLag.recoveryTime = combination.recoveryTime; else delete responseLag.recoveryTime;
      expanded.push(mergeRun(defaults, { scenario: combination.scenario, seed: combination.seed, robotCount: combination.robotCount, sharedCommand: combination.sharedCommand, durationLimit: combination.durationLimit, responseLag, replicateIndex }));
    }
  }
  if (manifest.runs !== undefined) {
    if (!Array.isArray(manifest.runs)) throw new Error('runs must be an array.');
    for (const run of manifest.runs) expanded.push(mergeRun(defaults, run));
  }
  if (!expanded.length) throw new Error('Manifest resolves to zero runs; provide matrix and/or runs.');
  return expanded;
}

export async function resolveBatchManifest(runtime, manifest, baseDirectory = process.cwd()) {
  const rawRuns = expandRawBatch(manifest);
  const resolvedRuns = [];
  for (let index = 0; index < rawRuns.length; index += 1) resolvedRuns.push(await resolveOne(runtime, rawRuns[index], index, baseDirectory));
  const duplicates = resolvedRuns.map((run) => run.identityHash).filter((hash, index, all) => all.indexOf(hash) !== index);
  if (duplicates.length) throw new Error(`Duplicate deterministic run IDs: ${[...new Set(duplicates)].join(', ')}.`);
  return { version: MANIFEST_VERSION, batchId: manifest.batchId, outputDirectory: pathFrom(baseDirectory, manifest.outputDirectory), sourceManifest: clone(manifest), resolvedRuns };
}

export async function resolveSingleConfig(runtime, document, baseDirectory = process.cwd()) {
  if (!isRecord(document) || document.version !== MANIFEST_VERSION) throw new Error(`Unsupported config version: ${String(document?.version)}.`);
  if (typeof document.outputDirectory !== 'string' || !document.outputDirectory) throw new Error('outputDirectory is required.');
  if (!isRecord(document.run)) throw new Error('run object is required.');
  const resolvedRun = await resolveOne(runtime, document.run, 0, baseDirectory);
  return { version: MANIFEST_VERSION, batchId: document.batchId ?? `single-${resolvedRun.identityHash}`, outputDirectory: pathFrom(baseDirectory, document.outputDirectory), sourceManifest: clone(document), resolvedRuns: [resolvedRun] };
}

const jsonSafe = (value) => JSON.parse(JSON.stringify(value, (_key, item) => Number.isFinite(item) ? item : item === Infinity ? 'Infinity' : item === -Infinity ? '-Infinity' : Number.isNaN(item) ? 'NaN' : item));
async function atomicJson(path, value) {
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.tmp-${process.pid}`;
  await writeFile(temporary, `${JSON.stringify(jsonSafe(value), null, 2)}\n`);
  await rename(temporary, path);
}
const csvCell = (value) => `"${String(value ?? '').replaceAll('"', '""')}"`;
function timeSeriesCsv(runId, points) {
  const excluded = new Set(['dronePositions', 'zoneOccupancy', 'averageZoneSpeed', 'human']);
  const scalarKeys = points.length ? Object.keys(points[0]).filter((key) => !excluded.has(key) && (points[0][key] === undefined || points[0][key] === null || ['string', 'number', 'boolean'].includes(typeof points[0][key]))) : [];
  const headers = ['runId', ...scalarKeys.map((key) => key === 'time' ? 'simulationTime' : key), 'zoneOccupancyJson', 'averageZoneSpeedJson'];
  const rows = points.map((point) => [runId, ...scalarKeys.map((key) => point[key]), JSON.stringify(point.zoneOccupancy ?? {}), JSON.stringify(point.averageZoneSpeed ?? {})]);
  return `${[headers, ...rows].map((row) => row.map(csvCell).join(',')).join('\n')}\n`;
}
function trajectoriesCsv(runId, points) {
  const rows = points.flatMap((point) => (point.dronePositions ?? []).map((drone) => [runId, point.time, drone.droneId, drone.x, drone.y]));
  return `${[['runId', 'simulationTime', 'droneId', 'x', 'y'], ...rows].map((row) => row.map(csvCell).join(',')).join('\n')}\n`;
}
const aggregateResult = (result, saveTrajectories) => ({ ...result, timeSeries: result.timeSeries.map((point) => saveTrajectories ? point : Object.fromEntries(Object.entries(point).filter(([key]) => key !== 'dronePositions'))) });

function gitValue(args, fallback) {
  try { return execFileSync('git', args, { cwd: process.cwd(), encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return fallback; }
}
export function collectProvenance(manifestVersion = MANIFEST_VERSION) {
  const statusText = gitValue(['status', '--porcelain'], 'unavailable');
  return {
    createdAt: new Date().toISOString(),
    gitCommit: gitValue(['rev-parse', 'HEAD'], 'unavailable'),
    gitDirty: statusText === 'unavailable' ? null : statusText.length > 0,
    nodeVersion: process.version,
    platform: platform(), architecture: arch(),
    simulatorVersion: SIMULATOR_VERSION,
    manifestVersion, snapshotVersion: SNAPSHOT_VERSION,
    fixedTimeStep: null,
  };
}

async function fileExists(path) { try { await stat(path); return true; } catch { return false; } }
async function loadSnapshot(path) { return JSON.parse(await readFile(path, 'utf8')); }
const timeKey = (value) => value.toFixed(9);

async function executeBranches(runtime, resolvedRun, snapshot, branchRoot) {
  const definition = resolvedRun.spec.branching;
  if (!definition) return [];
  const originalSnapshotText = canonicalJson(snapshot);
  const horizons = [...definition.horizonsSeconds].sort((left, right) => left - right);
  const outcomes = [];
  for (const candidate of definition.candidates) {
    const engine = runtime.ExperimentEngine.fromSnapshot(resolvedRun.config, snapshot);
    engine.setSharedCommand(candidate); engine.start();
    const targetTimes = new Map(horizons.map((horizon) => [timeKey(snapshot.simulationTime + horizon), horizon]));
    const captured = new Set();
    while (engine.status === 'RUNNING' && captured.size < horizons.length) {
      engine.step();
      const horizon = targetTimes.get(timeKey(engine.simulationTime));
      if (horizon !== undefined) {
        const outcome = { candidate, requestedHorizonSeconds: horizon, exactHorizonReached: true, simulationTime: engine.simulationTime, result: engine.createResult(), snapshot: engine.snapshot() };
        outcomes.push(outcome); captured.add(horizon);
      }
    }
    for (const horizon of horizons.filter((value) => !captured.has(value))) outcomes.push({ candidate, requestedHorizonSeconds: horizon, exactHorizonReached: false, simulationTime: engine.simulationTime, result: engine.createResult(), snapshot: engine.snapshot() });
  }
  if (canonicalJson(snapshot) !== originalSnapshotText) throw new Error('Branching mutated the source snapshot.');
  for (const outcome of outcomes) {
    const candidateLabel = String(outcome.candidate).replace('-', 'minus-').replace('.', 'p');
    const horizonLabel = String(outcome.requestedHorizonSeconds).replace('.', 'p');
    await atomicJson(resolve(branchRoot, `candidate-${candidateLabel}`, `horizon-${horizonLabel}s.json`), outcome);
  }
  return outcomes;
}

export async function runResolvedInMemory(runtime, resolvedRun, options = {}) {
  let engine;
  if (resolvedRun.spec.restoreSnapshot) {
    const snapshot = await loadSnapshot(resolvedRun.spec.restoreSnapshot);
    engine = runtime.ExperimentEngine.fromSnapshot(resolvedRun.config, snapshot);
  } else engine = new runtime.ExperimentEngine(resolvedRun.config, resolvedRun.initialState);
  const startingTime = engine.simulationTime;
  validateTimes(resolvedRun.spec, runtime.dt, startingTime);
  if (!['READY', 'RUNNING', 'PAUSED'].includes(engine.status)) throw new Error(`Cannot continue terminal snapshot status ${engine.status}.`);
  engine.start();
  const snapshotTargets = new Set(resolvedRun.spec.snapshotAtSeconds.map(timeKey));
  const checkpointKey = resolvedRun.spec.branching ? timeKey(resolvedRun.spec.branching.checkpointSeconds) : null;
  const snapshots = [];
  let branchSnapshot = null;
  if (snapshotTargets.has(timeKey(engine.simulationTime))) snapshots.push({ time: engine.simulationTime, snapshot: engine.snapshot() });
  if (checkpointKey === timeKey(engine.simulationTime)) branchSnapshot = engine.snapshot();
  while (engine.status === 'RUNNING') {
    engine.step();
    const key = timeKey(engine.simulationTime);
    if (snapshotTargets.has(key)) snapshots.push({ time: engine.simulationTime, snapshot: engine.snapshot() });
    if (checkpointKey === key) branchSnapshot = engine.snapshot();
  }
  if (snapshotTargets.size !== snapshots.length) throw new Error('Run terminated before every requested snapshot time.');
  if (resolvedRun.spec.branching && !branchSnapshot) throw new Error('Run terminated before the branching checkpoint.');
  const result = engine.createResult();
  const liveSummary = engine.getLiveMetrics();
  const branches = branchSnapshot && options.branchRoot ? await executeBranches(runtime, resolvedRun, branchSnapshot, options.branchRoot) : [];
  return { engine, result, liveSummary, snapshots, branchSnapshot, branches };
}

export async function executeResolvedRun(runtime, resolvedRun, rootDirectory, options = {}) {
  const runDirectory = resolve(rootDirectory, 'runs', resolvedRun.runId);
  const statusPath = resolve(runDirectory, 'status.json');
  if (!options.force && await fileExists(statusPath)) {
    const status = JSON.parse(await readFile(statusPath, 'utf8'));
    if (status.status === 'COMPLETED') return { runId: resolvedRun.runId, skipped: true, runDirectory, status };
  }
  await mkdir(runDirectory, { recursive: true });
  const startedAt = new Date().toISOString(); const wallStart = performance.now();
  await atomicJson(statusPath, { status: 'RUNNING', runId: resolvedRun.runId, startedAt });
  try {
    const execution = await runResolvedInMemory(runtime, resolvedRun, { branchRoot: resolve(rootDirectory, 'branches', resolvedRun.runId) });
    const wallClockSeconds = (performance.now() - wallStart) / 1000;
    const initialState = execution.engine.initialState;
    const provenance = {
      ...collectProvenance(), fixedTimeStep: runtime.dt,
      runId: resolvedRun.runId, identityHash: resolvedRun.identityHash,
      configFingerprint: resolvedRun.fingerprints.config, mapFingerprint: resolvedRun.fingerprints.map,
      initialStateHash: await runtime.stableHash(initialState), initialStateGeneratorVersion: initialState.generatorVersion,
      wallClockSeconds, simulationSeconds: execution.result.simulationDuration,
      simulationToWallClockRatio: execution.result.simulationDuration / Math.max(1e-9, wallClockSeconds),
    };
    await atomicJson(resolve(runDirectory, 'config.json'), resolvedRun.config);
    await atomicJson(resolve(runDirectory, 'initial-state.json'), initialState);
    await atomicJson(resolve(runDirectory, 'result.json'), aggregateResult(execution.result, resolvedRun.spec.saveTrajectories));
    await atomicJson(resolve(runDirectory, 'live-summary.json'), execution.liveSummary);
    await atomicJson(resolve(runDirectory, 'provenance.json'), provenance);
    await writeFile(resolve(runDirectory, 'timeseries.csv'), timeSeriesCsv(resolvedRun.runId, execution.result.timeSeries));
    if (resolvedRun.spec.saveTrajectories) await writeFile(resolve(runDirectory, 'trajectories.csv'), trajectoriesCsv(resolvedRun.runId, execution.result.timeSeries));
    for (const item of execution.snapshots) await atomicJson(resolve(runDirectory, 'snapshots', `snapshot-${item.time.toFixed(1).replace('.', 'p')}s.json`), item.snapshot);
    if (execution.branchSnapshot) await atomicJson(resolve(runDirectory, 'snapshots', `branch-source-${execution.branchSnapshot.simulationTime.toFixed(1).replace('.', 'p')}s.json`), execution.branchSnapshot);
    const status = { status: 'COMPLETED', runId: resolvedRun.runId, simulationStatus: execution.result.status, simulationTime: execution.result.simulationDuration, wallClockSeconds, completedAt: new Date().toISOString() };
    await atomicJson(statusPath, status);
    return { runId: resolvedRun.runId, skipped: false, runDirectory, status, result: execution.result, provenance, branches: execution.branches };
  } catch (error) {
    const status = { status: 'ERROR', runId: resolvedRun.runId, message: error instanceof Error ? error.message : String(error), failedAt: new Date().toISOString() };
    await atomicJson(statusPath, status);
    return { runId: resolvedRun.runId, skipped: false, runDirectory, status, error };
  }
}

function serializableResolvedManifest(resolved) {
  return {
    version: resolved.version, batchId: resolved.batchId,
    runs: resolved.resolvedRuns.map(({ runId, identityHash, spec, config, initialState, fingerprints }) => ({ runId, identityHash, spec, config, initialState, fingerprints })),
  };
}

export async function executeBatch(runtime, resolved, options = {}) {
  const rootDirectory = resolve(resolved.outputDirectory, resolved.batchId);
  await mkdir(rootDirectory, { recursive: true });
  await atomicJson(resolve(rootDirectory, 'manifest.json'), resolved.sourceManifest);
  await atomicJson(resolve(rootDirectory, 'resolved-manifest.json'), serializableResolvedManifest(resolved));
  const batchProvenance = { ...collectProvenance(resolved.version), fixedTimeStep: runtime.dt, batchId: resolved.batchId, runCount: resolved.resolvedRuns.length };
  await atomicJson(resolve(rootDirectory, 'provenance.json'), batchProvenance);
  if (batchProvenance.gitDirty && !options.quiet) console.warn('Warning: repository is dirty; provenance records gitDirty=true.');
  const results = [];
  for (let index = 0; index < resolved.resolvedRuns.length; index += 1) {
    const run = resolved.resolvedRuns[index];
    if (!options.quiet) {
      const lag = run.config.responseLag;
      console.log(`Batch: ${resolved.batchId} | Run ${index + 1} / ${resolved.resolvedRuns.length} | ${run.config.mapId} | N=${run.config.droneCount} | seed=${run.config.seed} | u=${run.config.sharedCommand} | lag=${lag.enabled ? `${lag.nominalLag}->${lag.degradedLag} (${lag.affectedFraction})` : 'off'}`);
    }
    const outcome = await executeResolvedRun(runtime, run, rootDirectory, options);
    results.push(outcome);
    if (!options.quiet) console.log(`${outcome.skipped ? 'SKIPPED' : outcome.status.status} | sim=${outcome.status.simulationTime ?? '—'} s | wall=${outcome.status.wallClockSeconds?.toFixed(3) ?? '—'} s`);
  }
  const summary = {
    batchId: resolved.batchId, total: results.length,
    completed: results.filter((item) => item.status.status === 'COMPLETED' && !item.skipped).length,
    skipped: results.filter((item) => item.skipped).length,
    errors: results.filter((item) => item.status.status === 'ERROR').length,
  };
  await atomicJson(resolve(rootDirectory, 'batch-status.json'), { ...summary, updatedAt: new Date().toISOString() });
  return { rootDirectory, results, summary };
}

export function dryRunSummary(resolved, previewCount = 5) {
  return {
    batchId: resolved.batchId,
    outputDirectory: resolve(resolved.outputDirectory, resolved.batchId),
    runCount: resolved.resolvedRuns.length,
    preview: resolved.resolvedRuns.slice(0, previewCount).map((run) => ({ runId: run.runId, scenario: run.config.mapId, seed: run.config.seed, robotCount: run.config.droneCount, sharedCommand: run.config.sharedCommand, responseLag: run.config.responseLag, durationLimit: run.config.durationLimit })),
  };
}

export async function readJson(path) { return JSON.parse(await readFile(path, 'utf8')); }
export function configBaseDirectory(path) { return dirname(resolve(path)); }
export function displayPath(path) { return basename(path); }
