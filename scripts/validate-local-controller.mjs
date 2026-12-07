import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createServer } from 'vite';

const server = await createServer({ server: { middlewareMode: true }, appType: 'custom', logLevel: 'silent' });

try {
  const { ExperimentEngine, EXPERIMENT_FIXED_DT } = await server.ssrLoadModule('/src/experiments/engine/ExperimentEngine.ts');
  const { createInitialState } = await server.ssrLoadModule('/src/experiments/engine/initialState.ts');
  const { BUILT_IN_MAPS } = await server.ssrLoadModule('/src/experiments/maps/builtInMaps.ts');
  const { buildSensingGraph, findConnectedComponents } = await server.ssrLoadModule('/src/simulation/graph.ts');
  const { DRONE_BODY_DIAMETER, DRONE_BODY_RADIUS } = await server.ssrLoadModule('/src/types/simulation.ts');

  const outputDirectory = resolve(process.cwd(), 'controller_validation');
  await mkdir(outputDirectory, { recursive: true });
  const clone = structuredClone;
  const magnitude = (vector) => Math.hypot(vector.x, vector.y);
  const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  const mean = (values) => values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : 0;
  const csv = (rows) => {
    const headers = [...new Set(rows.flatMap((row) => Object.keys(row)))];
    const cell = (value) => `"${String(value ?? '').replaceAll('"', '""')}"`;
    return [headers.map(cell).join(','), ...rows.map((row) => headers.map((key) => cell(row[key])).join(','))].join('\n');
  };
  const saveCsv = (name, rows) => writeFile(resolve(outputDirectory, name), `${csv(rows)}\n`);
  const openMap = clone(BUILT_IN_MAPS.find((candidate) => candidate.id === 'builtin-open-field'));
  const researchMap = clone(BUILT_IN_MAPS.find((candidate) => candidate.id === 'research-corridor-bend-4m'));

  const production = {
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
    goalAcceleration: 1.2,
    sharedCommand: 1,
  };

  const makeConfig = ({ id, map = openMap, droneCount, durationLimit = 30, parameters = {}, sharedCommand = production.sharedCommand }) => ({
    id, name: id, mapId: map.id, mapSnapshot: clone(map), algorithm: 'BOIDS', seed: 123, droneCount, durationLimit,
    parameters: {
      maxSpeed: production.maxSpeed, maxAcceleration: production.maxAcceleration,
      sensingRange: production.sensingRange, communicationRange: production.communicationRange,
      separationDistance: production.separationDistance, obstacleClearance: production.obstacleClearance,
      collisionDistance: production.collisionDistance, separationWeight: production.separationWeight,
      alignmentWeight: production.alignmentWeight, cohesionWeight: production.cohesionWeight,
      ...parameters,
    },
    sharedCommand, humanAccelerationScale: production.goalAcceleration, spawnWarmupDuration: 0.8,
    responseLag: { enabled: false, nominalLag: 0, affectedFraction: 0, degradedLag: 0, changeTime: 0 },
    mission: { goalZoneId: map.goalZones[0].id, phaseZones: {} }, controlMode: 'AUTONOMOUS', goalCompletionTarget: 100,
    metricsSamplingHz: 10, selectedMetrics: [], retainRawTimeSeries: true,
  });

  const initialState = (spawnZoneId, drones) => ({ seed: 123, spawnZoneId, generatorVersion: 2, drones: drones.map((droneId, index) => ({ droneId: index, ...droneId })) });
  const pairMetrics = (engine) => {
    const pairDistances = [];
    const nearest = [];
    for (let left = 0; left < engine.drones.length; left += 1) {
      let closest = Infinity;
      for (let right = 0; right < engine.drones.length; right += 1) {
        if (left === right) continue;
        const gap = distance(engine.drones[left].position, engine.drones[right].position);
        closest = Math.min(closest, gap);
        if (right > left) pairDistances.push(gap);
      }
      if (Number.isFinite(closest)) nearest.push(closest);
    }
    const xs = engine.drones.map((drone) => drone.position.x);
    const ys = engine.drones.map((drone) => drone.position.y);
    const sensing = buildSensingGraph(engine.drones, engine.config.parameters.sensingRange);
    const sensingComponents = findConnectedComponents(sensing.adjacency);
    const largestSensingComponent = Math.max(0, ...sensingComponents.map((component) => component.length));
    const live = engine.getLiveMetrics();
    return {
      meanNearestDistance: mean(nearest),
      minimumCentreDistance: pairDistances.length ? Math.min(...pairDistances) : Number.NaN,
      meanPairwiseDistance: mean(pairDistances),
      longitudinalSpread: live.longitudinalSpread,
      lateralSpread: live.lateralSpread,
      boundingWidth: Math.max(...xs) - Math.min(...xs),
      boundingHeight: Math.max(...ys) - Math.min(...ys),
      boundingDiagonal: Math.hypot(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)),
      fragmentation: engine.drones.length > 1 ? 1 - largestSensingComponent / engine.drones.length : 0,
      averageSensingNeighbors: mean(sensing.adjacency.map((neighbors) => neighbors.length)),
      sensingNeighborFraction: mean(sensing.adjacency.map((neighbors) => neighbors.length / Math.max(1, engine.drones.length - 1))),
    };
  };
  const velocityMetrics = (engine) => {
    const average = {
      x: mean(engine.drones.map((drone) => drone.velocity.x)),
      y: mean(engine.drones.map((drone) => drone.velocity.y)),
    };
    const dispersion = Math.sqrt(mean(engine.drones.map((drone) => (drone.velocity.x - average.x) ** 2 + (drone.velocity.y - average.y) ** 2)));
    const normalized = engine.drones.map((drone) => {
      const speed = magnitude(drone.velocity);
      return speed > 1e-12 ? { x: drone.velocity.x / speed, y: drone.velocity.y / speed } : { x: 0, y: 0 };
    });
    const polarization = Math.hypot(mean(normalized.map((item) => item.x)), mean(normalized.map((item) => item.y)));
    const sensing = buildSensingGraph(engine.drones, engine.config.parameters.sensingRange);
    const localDifferences = engine.drones.flatMap((drone, index) => {
      const neighbors = sensing.adjacency[index];
      if (!neighbors.length) return [];
      const localMean = {
        x: mean(neighbors.map((neighbor) => engine.drones[neighbor].velocity.x)),
        y: mean(neighbors.map((neighbor) => engine.drones[neighbor].velocity.y)),
      };
      return [Math.hypot(drone.velocity.x - localMean.x, drone.velocity.y - localMean.y)];
    });
    return { velocityDispersion: dispersion, headingDispersion: 1 - polarization, meanDifferenceToLocalMean: mean(localDifferences) };
  };
  const componentMagnitude = (engine, key) => mean(engine.drones.map((drone) => magnitude(drone.controlDebug?.[key] ?? { x: 0, y: 0 })));

  // Cohesion: one sensing-connected vertical chain, no initial separation or contact violation.
  const cohesionInitial = initialState('spawn-open', Array.from({ length: 7 }, (_, index) => ({ position: { x: 10, y: 20 + index * 3 }, velocity: { x: 0.1, y: 0 } })));
  const cohesionRows = [];
  const cohesionSummaries = [];
  for (const variant of [{ name: 'off', weight: 0 }, { name: 'production', weight: 1 }, { name: 'strong-diagnostic', weight: 2 }]) {
    const config = makeConfig({ id: `cohesion-${variant.name}`, droneCount: 7, durationLimit: 8, parameters: { cohesionWeight: variant.weight } });
    const engine = new ExperimentEngine(config, clone(cohesionInitial)); engine.start();
    for (let step = 0; step <= 80; step += 1) {
      if (step % 5 === 0) cohesionRows.push({ variant: variant.name, cohesionWeight: variant.weight, time: engine.simulationTime, ...pairMetrics(engine), averageCohesionRequest: componentMagnitude(engine, 'cohesion') });
      if (step < 80) engine.step();
    }
    cohesionSummaries.push({ variant: variant.name, weight: variant.weight, initial: cohesionRows.find((row) => row.variant === variant.name), final: cohesionRows.filter((row) => row.variant === variant.name).at(-1) });
  }
  assert.equal(new Set(cohesionSummaries.map(() => JSON.stringify(cohesionInitial))).size, 1, 'cohesion variants must share initial state');

  // Secondary cohesion diagnostic: two internally connected clusters outside sensing range.
  const disconnectedInitial = initialState('spawn-open', [
    { position: { x: 10, y: 18 }, velocity: { x: 0.1, y: 0 } }, { position: { x: 10, y: 20 }, velocity: { x: 0.1, y: 0 } }, { position: { x: 10, y: 22 }, velocity: { x: 0.1, y: 0 } },
    { position: { x: 10, y: 38 }, velocity: { x: 0.1, y: 0 } }, { position: { x: 10, y: 40 }, velocity: { x: 0.1, y: 0 } }, { position: { x: 10, y: 42 }, velocity: { x: 0.1, y: 0 } },
  ]);
  const disconnectedConfig = makeConfig({ id: 'cohesion-disconnected', droneCount: 6, durationLimit: 5 });
  const disconnected = new ExperimentEngine(disconnectedConfig, clone(disconnectedInitial)); disconnected.start();
  const clusterGap = () => mean(disconnected.drones.slice(3).map((drone) => drone.position.y)) - mean(disconnected.drones.slice(0, 3).map((drone) => drone.position.y));
  const disconnectedInitialGap = clusterGap();
  for (let step = 0; step < 50; step += 1) disconnected.step();
  const disconnectedFinalGap = clusterGap();

  // Separation: spacing is below d_sep but above both body and configured collision thresholds.
  const separationInitial = initialState('spawn-open', [
    { position: { x: 10, y: 29.2 }, velocity: { x: 0.1, y: 0 } },
    { position: { x: 10, y: 30 }, velocity: { x: 0.1, y: 0 } },
    { position: { x: 10, y: 30.8 }, velocity: { x: 0.1, y: 0 } },
  ]);
  const separationRows = [];
  const separationSummaries = [];
  for (const variant of [{ name: 'off', weight: 0 }, { name: 'production', weight: 1 }]) {
    const config = makeConfig({ id: `separation-${variant.name}`, droneCount: 3, durationLimit: 3, parameters: { separationWeight: variant.weight, cohesionWeight: 0, alignmentWeight: 0 } });
    const engine = new ExperimentEngine(config, clone(separationInitial)); engine.start();
    let violationDuration = 0;
    for (let step = 0; step <= 30; step += 1) {
      const metrics = pairMetrics(engine);
      if (step > 0 && metrics.minimumCentreDistance < production.separationDistance) violationDuration += EXPERIMENT_FIXED_DT;
      separationRows.push({ variant: variant.name, separationWeight: variant.weight, time: engine.simulationTime, ...metrics, bodyClearance: metrics.minimumCentreDistance - DRONE_BODY_DIAMETER, violationDuration, separationRequest: componentMagnitude(engine, 'droneRepulsion'), collisionEvents: engine.collisionCount, realBodyContacts: engine.realCollisionCount });
      if (step < 30) engine.step();
    }
    separationSummaries.push({ variant: variant.name, initial: separationRows.find((row) => row.variant === variant.name), final: separationRows.filter((row) => row.variant === variant.name).at(-1), maximumSeparationRequest: Math.max(...separationRows.filter((row) => row.variant === variant.name).map((row) => row.separationRequest)) });
  }

  // Alignment: same connected positions, deliberately heterogeneous velocities.
  const alignmentInitial = initialState('spawn-open', [
    { position: { x: 10, y: 24 }, velocity: { x: 1, y: 1 } },
    { position: { x: 10, y: 27 }, velocity: { x: 1, y: -1 } },
    { position: { x: 10, y: 30 }, velocity: { x: 0.2, y: 0.8 } },
    { position: { x: 10, y: 33 }, velocity: { x: 1.5, y: -0.6 } },
    { position: { x: 10, y: 36 }, velocity: { x: 0.4, y: 0.2 } },
  ]);
  const alignmentRows = [];
  const alignmentSummaries = [];
  for (const variant of [{ name: 'off', weight: 0 }, { name: 'production', weight: 1 }]) {
    const config = makeConfig({ id: `alignment-${variant.name}`, droneCount: 5, durationLimit: 4, parameters: { alignmentWeight: variant.weight } });
    const engine = new ExperimentEngine(config, clone(alignmentInitial)); engine.start();
    for (let step = 0; step <= 40; step += 1) {
      if (step % 2 === 0) alignmentRows.push({ variant: variant.name, alignmentWeight: variant.weight, time: engine.simulationTime, ...velocityMetrics(engine), alignmentRequest: componentMagnitude(engine, 'alignment') });
      if (step < 40) engine.step();
    }
    alignmentSummaries.push({ variant: variant.name, initial: alignmentRows.find((row) => row.variant === variant.name), atOneSecond: alignmentRows.filter((row) => row.variant === variant.name).find((row) => row.time >= 0.999), final: alignmentRows.filter((row) => row.variant === variant.name).at(-1) });
  }

  // Obstacle response: straight goal direction clips the lower-left obstacle corner.
  const obstacleMap = {
    version: 1, id: 'diagnostic-obstacle', name: 'Diagnostic obstacle', description: '',
    world: { width: 60, height: 40, unit: 'm' }, grid: { size: 1 },
    obstacles: [{ id: 'wall', type: 'wall', x: 20, y: 20, width: 4, height: 10 }],
    spawnZones: [{ id: 'spawn', type: 'spawn', x: 5, y: 15, width: 8, height: 8 }],
    goalZones: [{ id: 'goal', type: 'goal', x: 50, y: 15, width: 7, height: 10 }], measurementZones: [], route: { waypoints: [] },
  };
  const obstacleConfig = makeConfig({ id: 'obstacle-response', map: obstacleMap, droneCount: 1, durationLimit: 20 });
  const obstacleInitial = initialState('spawn', [{ position: { x: 10, y: 19.5 }, velocity: { x: 2, y: 0 } }]);
  const obstacleEngine = new ExperimentEngine(obstacleConfig, clone(obstacleInitial)); obstacleEngine.start();
  const wall = obstacleMap.obstacles[0];
  const wallClearance = (point) => {
    const dx = Math.max(wall.x - point.x, 0, point.x - (wall.x + wall.width));
    const dy = Math.max(wall.y - point.y, 0, point.y - (wall.y + wall.height));
    return Math.hypot(dx, dy) - DRONE_BODY_RADIUS;
  };
  const obstacleRows = [];
  let firstAvoidance = null; let firstWallContact = null;
  for (let step = 0; step < 200 && obstacleEngine.status === 'RUNNING'; step += 1) {
    const before = { ...obstacleEngine.drones[0].position };
    const clearanceBefore = wallClearance(before);
    const contactsBefore = obstacleEngine.wallCollisionCount;
    obstacleEngine.step();
    const avoidanceMagnitude = magnitude(obstacleEngine.drones[0].controlDebug?.obstacleRepulsion ?? { x: 0, y: 0 });
    const row = { time: step * EXPERIMENT_FIXED_DT, xBefore: before.x, yBefore: before.y, clearanceBefore, avoidanceMagnitude, avoidanceX: obstacleEngine.drones[0].controlDebug?.obstacleRepulsion.x ?? 0, avoidanceY: obstacleEngine.drones[0].controlDebug?.obstacleRepulsion.y ?? 0, xAfter: obstacleEngine.drones[0].position.x, yAfter: obstacleEngine.drones[0].position.y, lateralDeviation: obstacleEngine.drones[0].position.y - obstacleInitial.drones[0].position.y, wallCollisionEvents: obstacleEngine.wallCollisionCount };
    obstacleRows.push(row);
    if (!firstAvoidance && avoidanceMagnitude > 0) firstAvoidance = row;
    if (!firstWallContact && obstacleEngine.wallCollisionCount > contactsBefore) firstWallContact = row;
  }

  // Shared command: one mid-run state where all local component requests are non-zero.
  const commandMap = clone(obstacleMap);
  commandMap.id = 'diagnostic-command'; commandMap.name = 'Diagnostic command';
  const commandConfig = makeConfig({ id: 'shared-command', map: commandMap, droneCount: 3, durationLimit: 10 });
  const commandInitial = initialState('spawn', [
    { position: { x: 18, y: 18.5 }, velocity: { x: 2, y: 0.2 } },
    { position: { x: 18, y: 19.7 }, velocity: { x: 1.2, y: -0.3 } },
    { position: { x: 18, y: 20.9 }, velocity: { x: 1.8, y: 0.4 } },
  ]);
  const commandOrigin = new ExperimentEngine(commandConfig, clone(commandInitial)); commandOrigin.start(); commandOrigin.step(); commandOrigin.step();
  const commandSnapshot = commandOrigin.snapshot();
  const commandRows = [];
  let referenceNonGoal = null;
  for (const command of [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1.0]) {
    const branch = ExperimentEngine.fromSnapshot(commandConfig, commandSnapshot);
    assert.deepEqual(branch.snapshot(), commandSnapshot, 'command branches must share one exact restored state');
    branch.setSharedCommand(command); branch.step();
    const componentVectors = branch.drones.map((drone) => ({ obstacle: drone.controlDebug.obstacleRepulsion, separation: drone.controlDebug.droneRepulsion, alignment: drone.controlDebug.alignment, cohesion: drone.controlDebug.cohesion }));
    if (!referenceNonGoal) referenceNonGoal = clone(componentVectors);
    else assert.deepEqual(componentVectors, referenceNonGoal, 'shared command directly changed a non-goal component on the common state');
    commandRows.push({ u: command, goalComponent: componentMagnitude(branch, 'goalDrive'), obstacleComponent: componentMagnitude(branch, 'obstacleRepulsion'), separationComponent: componentMagnitude(branch, 'droneRepulsion'), alignmentComponent: componentMagnitude(branch, 'alignment'), cohesionComponent: componentMagnitude(branch, 'cohesion'), finalAcceleration: componentMagnitude(branch, 'finalAcceleration') });
  }

  // Optional integrated nominal run with current production values.
  const integratedConfig = makeConfig({ id: 'integrated-production', map: researchMap, droneCount: 16, durationLimit: 20 });
  const integratedInitial = createInitialState(integratedConfig);
  const integrated = new ExperimentEngine(integratedConfig, clone(integratedInitial)); integrated.start();
  const integratedRows = [];
  for (let step = 0; step <= 200; step += 1) {
    if (step % 10 === 0) integratedRows.push({ time: integrated.simulationTime, ...pairMetrics(integrated), ...velocityMetrics(integrated), progress: integrated.getLiveMetrics().meanProgress, collisions: integrated.collisionCount, realCollisions: integrated.realCollisionCount });
    if (step < 200 && integrated.status === 'RUNNING') integrated.step();
  }

  const summary = {
    runtime: { node: process.version, dt: EXPERIMENT_FIXED_DT },
    controller: production,
    cohesion: { variants: cohesionSummaries, disconnected: { initialClusterCentroidGap: disconnectedInitialGap, finalClusterCentroidGap: disconnectedFinalGap } },
    separation: separationSummaries,
    alignment: alignmentSummaries,
    obstacle: { firstAvoidance, firstWallContact, minimumPreStepClearance: Math.min(...obstacleRows.map((row) => row.clearanceBefore)), finalPosition: clone(obstacleEngine.drones[0].position), wallCollisionEvents: obstacleEngine.wallCollisionCount },
    sharedCommand: commandRows,
    integrated: { initial: integratedRows[0], final: integratedRows.at(-1), status: integrated.status },
  };

  await Promise.all([
    saveCsv('cohesion.csv', cohesionRows),
    saveCsv('separation.csv', separationRows),
    saveCsv('alignment.csv', alignmentRows),
    saveCsv('obstacle.csv', obstacleRows),
    saveCsv('shared_command.csv', commandRows),
    saveCsv('integrated.csv', integratedRows),
    writeFile(resolve(outputDirectory, 'summary.json'), `${JSON.stringify(summary, null, 2)}\n`),
  ]);
  console.log(`Controller validation data written to ${outputDirectory}`);
} finally {
  await server.close();
}
