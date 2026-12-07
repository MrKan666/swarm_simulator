import assert from 'node:assert/strict';
import { createServer } from 'vite';

const server = await createServer({ server: { middlewareMode: true }, appType: 'custom', logLevel: 'silent' });
try {
  const { computeLocalControl } = await server.ssrLoadModule('/src/simulation/control/localSwarmController.ts');
  const { integrateDrone } = await server.ssrLoadModule('/src/simulation/dynamics/integrateDrone.ts');
  const { magnitude } = await server.ssrLoadModule('/src/simulation/vector.ts');
  const { checkpointLine, checkpointCrossing, closestPointOnCheckpoint } = await server.ssrLoadModule('/src/experiments/route/checkpointGeometry.ts');
  const { ExperimentEngine } = await server.ssrLoadModule('/src/experiments/engine/ExperimentEngine.ts');
  const { BUILT_IN_MAPS } = await server.ssrLoadModule('/src/experiments/maps/builtInMaps.ts');

  const precisionPassageMap = BUILT_IN_MAPS.find((candidate) => candidate.id === 'builtin-bottleneck-0.45m');
  assert(precisionPassageMap, 'the built-in 0.45 m passage map must exist');
  const [lowerPassageWall, upperPassageWall] = precisionPassageMap.obstacles;
  assert(Math.abs(upperPassageWall.y - (lowerPassageWall.y + lowerPassageWall.height) - 0.45) < 1e-12, 'the built-in passage must have an exact 0.45 m clear width');

  const drone = (id, x, y, vx = 0, vy = 0) => ({ id, position: { x, y }, velocity: { x: vx, y: vy }, acceleration: { x: 0, y: 0 }, sensingNeighbors: [], communicationNeighbors: [], componentId: id, controlMode: 'AUTONOMOUS', manualNavigationState: 'IDLE', trail: [] });
  const controlConfig = (overrides = {}) => ({ maxAcceleration: 2, maxSpeed: 3, droneRadius: 0.22, separationRadius: 1.5, collisionSafetyDistance: 1.5, obstacleClearance: 1, sensingRange: 5, collisionTimeHorizon: 2, maxObstacleAcceleration: 2, maxPredictiveAvoidanceAcceleration: 0, maxSeparationAcceleration: 1.5, goalAcceleration: 1.2, maxAlignmentAcceleration: 1, maxCohesionAcceleration: 1, arrivalRadius: 8, stopRadius: 1, humanInput: 1, ...overrides });

  // Free movement: acceleration and speed remain bounded without fixed-speed normalization.
  const free = drone(0, 0, 0);
  for (let step = 0; step < 100; step += 1) {
    const control = computeLocalControl(free, [], [], { x: 100, y: 0 }, controlConfig({ arrivalEnabled: false }));
    integrateDrone(free, control.acceleration, 0.1, 2, 3);
  }
  assert(magnitude(free.velocity) <= 3 + 1e-9, 'free-motion speed limit');
  assert(free.position.x > 15, 'free drone must progress toward navigation target');

  // Shared Command scales only the forward goal request. Local flocking and
  // safety terms must remain identical under the same physical state.
  const commandDrone = drone(0, 0, 0); const commandNeighbor = drone(1, 0.5, 0);
  const lowCommand = computeLocalControl(commandDrone, [commandNeighbor], [], { x: 100, y: 0 }, controlConfig({ humanInput: 0.3, arrivalEnabled: false }));
  const fullCommand = computeLocalControl(commandDrone, [commandNeighbor], [], { x: 100, y: 0 }, controlConfig({ humanInput: 1, arrivalEnabled: false }));
  assert(Math.abs(magnitude(lowCommand.debugComponents.goalDrive) / magnitude(fullCommand.debugComponents.goalDrive) - 0.3) < 1e-9, 'Shared Command must scale only goal-directed request');
  assert.deepEqual(lowCommand.debugComponents.droneRepulsion, fullCommand.debugComponents.droneRepulsion, 'Shared Command must not scale Separation');
  assert.deepEqual(lowCommand.debugComponents.alignment, fullCommand.debugComponents.alignment, 'Shared Command must not scale Alignment');
  assert.deepEqual(lowCommand.debugComponents.cohesion, fullCommand.debugComponents.cohesion, 'Shared Command must not scale Cohesion');

  // First-order response lag filters acceleration requests without changing
  // the configured speed or acceleration limits.
  const immediate = drone(0, 0, 0); const delayed = drone(1, 0, 0);
  integrateDrone(immediate, { x: 2, y: 0 }, 0.1, 2, 3, 0);
  integrateDrone(delayed, { x: 2, y: 0 }, 0.1, 2, 3, 0.5);
  assert(delayed.acceleration.x > 0 && delayed.acceleration.x < immediate.acceleration.x, 'response lag must delay acceleration response');
  assert(delayed.position.x < immediate.position.x, 'lagged drone must initially travel less far under the same request');

  // Alignment can brake a faster drone to match a slower local neighbor.
  const fast = drone(0, 0, 0, 2, 0); const slow = drone(1, 1, 0, 0.2, 0);
  const aligned = computeLocalControl(fast, [slow], [], { x: 100, y: 0 }, controlConfig({ goalAcceleration: 0, maxSeparationAcceleration: 0, maxCohesionAcceleration: 0 }));
  assert(aligned.debugComponents.alignment.x < 0, 'alignment must brake toward slower neighbor velocity');

  // Cohesion pulls toward the local-neighbor centroid and remains present
  // when route navigation is already requesting acceleration.
  const cohesive = computeLocalControl(drone(0, 0, 0), [drone(1, 0, 4)], [], { x: 100, y: 0 }, controlConfig({ maxSeparationAcceleration: 0, maxAlignmentAcceleration: 0 }));
  assert(cohesive.debugComponents.cohesion.y > 0, 'cohesion must point toward the local centroid');
  assert(cohesive.acceleration.y > 0, 'navigation must not starve the cohesion contribution');

  // Approaching a locally sensed wall produces normal braking; parallel flight outside clearance does not.
  const wall = { x: 5, y: -5, width: 1, height: 10 };
  const approaching = computeLocalControl(drone(0, 2, 0, 3, 0), [], [wall], { x: 20, y: 0 }, controlConfig({ goalAcceleration: 0 }));
  assert(approaching.debugComponents.obstacleRepulsion.x < 0, 'closing wall motion must brake outward');
  const parallel = computeLocalControl(drone(0, 2, 0, 0, 2), [], [wall], { x: 2, y: 20 }, controlConfig({ goalAcceleration: 0 }));
  assert(magnitude(parallel.debugComponents.obstacleRepulsion) < 1e-9, 'parallel motion outside clearance must not be braked');

  // A checkpoint is a finite crossing line, not a centre point target.
  const waypoints = [{ id: 'w1', x: 10, y: 5, order: 0, passageWidth: 6 }];
  const line = checkpointLine(waypoints, 0, { x: 0, y: 5 });
  assert(line);
  assert.deepEqual(closestPointOnCheckpoint({ x: 0, y: 7 }, line, 0.22), { x: 10, y: 7 });
  assert(checkpointCrossing({ x: 9, y: 7 }, { x: 11, y: 7 }, line, 0.22), 'valid line crossing');
  assert.equal(checkpointCrossing({ x: 9, y: 9 }, { x: 11, y: 9 }, line, 0.22), null, 'crossing outside finite line must fail');

  // Engine integration: individual route state, final-zone arrival, and connectivity metrics.
  const map = structuredClone(BUILT_IN_MAPS.find((candidate) => candidate.id === 'builtin-open-field'));
  const config = {
    id: 'verification', name: 'Verification', mapId: map.id, mapSnapshot: map, algorithm: 'BOIDS', seed: 42, droneCount: 2, durationLimit: 120,
    parameters: { maxSpeed: 3, maxAcceleration: 2, sensingRange: 5, communicationRange: 1, separationDistance: 1, obstacleClearance: 1, collisionDistance: 0, separationWeight: 1, alignmentWeight: 0.3, cohesionWeight: 0.4 },
    sharedCommand: 1, humanAccelerationScale: 1.2, spawnWarmupDuration: 0.2, responseLag: { enabled: false, nominalLag: 0, affectedFraction: 0, degradedLag: 0, changeTime: 0 },
    mission: { goalZoneId: 'goal-open', phaseZones: {} }, controlMode: 'AUTONOMOUS', goalCompletionTarget: 100, metricsSamplingHz: 10, selectedMetrics: [], retainRawTimeSeries: true,
  };
  const initial = { seed: 42, spawnZoneId: 'spawn-open', generatorVersion: 1, drones: [{ droneId: 0, position: { x: 8, y: 25 }, velocity: { x: 0, y: 0 } }, { droneId: 1, position: { x: 8, y: 35 }, velocity: { x: 0, y: 0 } }] };
  const engine = new ExperimentEngine(config, initial);
  const initialMetrics = engine.getLiveMetrics();
  assert.equal(initialMetrics.isolatedDrones, 2, 'separated drones must be reported as isolated');
  assert.equal(initialMetrics.fragmentation, 0.5, 'two sensing-isolated drones must leave one of two drones outside the largest sensing component');
  assert.equal(initialMetrics.sharedCommand, 1, 'current command must be logged');
  assert.equal(initialMetrics.previousCommand, 1, 'previous command must be initialized and logged');
  assert(Math.abs(initialMetrics.normalizedMinimumInterDroneDistance - initialMetrics.minimumInterDroneDistance / 0.44) < 1e-9, 'distance normalization must use the 0.44 m body diameter');
  engine.setSharedCommand(0.6); engine.start(); engine.step();
  assert.equal(engine.timeSeries[engine.timeSeries.length - 1].currentCommand, 0.6, 'changed command must be sampled');
  assert.equal(engine.timeSeries[engine.timeSeries.length - 1].previousCommand, 1, 'sample must retain the preceding command');
  engine.step();
  assert.equal(engine.timeSeries[engine.timeSeries.length - 1].previousCommand, 0.6, 'previous command must advance after one observation');
  while (engine.status === 'RUNNING') engine.step();
  assert.equal(engine.status, 'COMPLETED', 'open-map route and final goal must complete');
  assert(engine.droneStates.every((state) => state.routeWaypointIndex === map.route.waypoints.length), 'every drone must independently cross all checkpoints');
  assert.equal(engine.getLiveMetrics().goalCompletionPercent, 100, 'both drone bodies must reach the goal area');
  assert(engine.drones.every((droneState) => engine.getGoalParkingTarget(droneState.id)?.x > map.goalZones[0].x + map.goalZones[0].width / 2), 'early arrivals must receive parking slots in the far half of the goal');
  const result = engine.createResult();
  assert(result.timeSeries.every((point) => Number.isFinite(point.speedVariance) && Number.isFinite(point.meanLongitudinalSpeed) && Number.isFinite(point.longitudinalSpread) && Number.isFinite(point.lateralSpread) && Number.isFinite(point.crowding) && Number.isFinite(point.meanProgress) && Number.isFinite(point.fragmentation)), 'aggregate observation metrics must be finite');
  assert(result.summary.averageProgress > 0 && result.summary.averageProgress <= 1, 'summary route progress must be a normalized fraction');
  assert(result.summary.averageNormalizedSpeed >= 0, 'normalized summary metrics must be saved');
  assert(result.summary.initialSpawnDensity > 0 && result.summary.globalFreeAreaDensity > 0, 'campaign density descriptors must be saved');
  assert(result.summary.totalDistanceTraveled > 0 && result.summary.collisionEventsPerDrone >= 0 && result.summary.separationEventsPerDrone >= 0, 'normalized event-rate metrics must be saved');

  // Route progress must use the final position after contact correction.
  const correctionMap = structuredClone(map); correctionMap.spawnZones[0] = { ...correctionMap.spawnZones[0], x: 0, width: 2 }; correctionMap.route.waypoints[0] = { ...correctionMap.route.waypoints[0], x: 10, y: 30, passageWidth: 20 };
  const correctionConfig = { ...structuredClone(config), id: 'post-contact-checkpoint', mapSnapshot: correctionMap, mapId: correctionMap.id, parameters: { ...config.parameters, maxSpeed: 0, maxAcceleration: 0 } };
  const correctionInitial = { seed: 42, spawnZoneId: 'spawn-open', generatorVersion: 1, drones: [{ droneId: 0, position: { x: 9.96, y: 30 }, velocity: { x: 0, y: 0 } }, { droneId: 1, position: { x: 9.97, y: 30 }, velocity: { x: 0, y: 0 } }] };
  const correctionEngine = new ExperimentEngine(correctionConfig, correctionInitial); correctionEngine.start(); correctionEngine.step();
  assert(correctionEngine.droneStates.some((state) => state.routeWaypointIndex === 1), 'checkpoint crossing caused by final contact-corrected position must not be missed');
  assert(correctionEngine.getCollisionVisualState().flashes.some((flash) => flash.kind === 'DRONE'), 'new drone contact must create a visible collision flash');
  assert.equal(correctionEngine.realCollisionCount, 1, 'overlapping bodies must count as one real collision');

  const clearanceInitial = { seed: 42, spawnZoneId: 'spawn-open', generatorVersion: 1, drones: [{ droneId: 0, position: { x: 5, y: 30 }, velocity: { x: 0, y: 0 } }, { droneId: 1, position: { x: 5.5, y: 30 }, velocity: { x: 0, y: 0 } }] };
  const clearanceConfig = { ...correctionConfig, parameters: { ...correctionConfig.parameters, collisionDistance: 0.25 } };
  const clearanceEngine = new ExperimentEngine(clearanceConfig, clearanceInitial); clearanceEngine.start(); clearanceEngine.step();
  assert.equal(clearanceEngine.collisionCount, 1, 'collision-distance threshold crossing must be counted');
  assert.equal(clearanceEngine.realCollisionCount, 0, 'clearance-only crossing must not count as physical body contact');
  assert.equal(clearanceEngine.getCollisionVisualState().flashes.length, 0, 'clearance-only crossing must not create a real-contact flash');

  const narrowMap = structuredClone(BUILT_IN_MAPS.find((candidate) => candidate.id === 'builtin-bottleneck-2m'));
  const narrowConfig = { ...structuredClone(config), id: 'narrow-gap-verification', mapId: narrowMap.id, mapSnapshot: narrowMap, droneCount: 1, mission: { goalZoneId: 'goal-2', phaseZones: {} } };
  const narrowInitial = { seed: 42, spawnZoneId: 'spawn-2', generatorVersion: 1, drones: [{ droneId: 0, position: { x: 10, y: 30 }, velocity: { x: 0, y: 0 } }] };
  const narrowEngine = new ExperimentEngine(narrowConfig, narrowInitial); narrowEngine.start(); while (narrowEngine.status === 'RUNNING') narrowEngine.step();
  assert.equal(narrowEngine.status, 'COMPLETED', 'a centred drone must safely traverse the 2 m bottleneck');
  assert.equal(narrowEngine.wallCollisionCount, 0, 'safe narrow-gap traversal must not penetrate walls');

  // Wall contacts stay visually distinct: they are counted, but only a real
  // drone-to-drone body contact may create the expanding collision flash.
  const wallObstacle = narrowMap.obstacles[0];
  const wallContactConfig = { ...structuredClone(narrowConfig), id: 'wall-contact-visual', parameters: { ...narrowConfig.parameters, maxSpeed: 0, maxAcceleration: 0 } };
  const wallContactInitial = { seed: 42, spawnZoneId: 'spawn-2', generatorVersion: 1, drones: [{ droneId: 0, position: { x: wallObstacle.x + wallObstacle.width / 2, y: wallObstacle.y + wallObstacle.height / 2 }, velocity: { x: 0, y: 0 } }] };
  const wallContactEngine = new ExperimentEngine(wallContactConfig, wallContactInitial); wallContactEngine.start(); wallContactEngine.step();
  assert.equal(wallContactEngine.wallCollisionCount, 1, 'wall contact must still be counted');
  assert.equal(wallContactEngine.getCollisionVisualState().flashes.length, 0, 'wall contact must not create a body-to-body flash');

  console.log('Controller verification passed: response lag, aggregate route observations, normalized metrics, command logging, free motion, alignment braking, active cohesion under navigation, local wall braking, parallel wall motion, narrow-gap transit, finite checkpoint crossing, independent route progress, goal arrival, and connectivity metrics.');
} finally {
  await server.close();
}
