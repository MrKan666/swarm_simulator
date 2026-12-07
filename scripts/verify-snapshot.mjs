import assert from 'node:assert/strict';
import { createServer } from 'vite';

const server = await createServer({ server: { middlewareMode: true }, appType: 'custom', logLevel: 'silent' });

try {
  const { ExperimentEngine } = await server.ssrLoadModule('/src/experiments/engine/ExperimentEngine.ts');
  const { createInitialState } = await server.ssrLoadModule('/src/experiments/engine/initialState.ts');
  const { BUILT_IN_MAPS } = await server.ssrLoadModule('/src/experiments/maps/builtInMaps.ts');

  const map = structuredClone(BUILT_IN_MAPS.find((candidate) => candidate.id === 'research-corridor-bend-4m'));
  const config = {
    id: 'snapshot-verification', name: 'Snapshot verification', mapId: map.id, mapSnapshot: map,
    algorithm: 'BOIDS', seed: 123, droneCount: 16, durationLimit: 60,
    parameters: { maxSpeed: 3, maxAcceleration: 2, sensingRange: 5, communicationRange: 2, separationDistance: 1.5, obstacleClearance: 1, collisionDistance: 0.25, separationWeight: 1, alignmentWeight: 1, cohesionWeight: 1 },
    sharedCommand: 1, humanAccelerationScale: 1.2, spawnWarmupDuration: 0.8,
    responseLag: { enabled: true, nominalLag: 0.15, affectedFraction: 0.375, degradedLag: 0.8, changeTime: 5, recoveryTime: 30 },
    mission: { goalZoneId: map.goalZones[0].id, phaseZones: { approachZoneId: map.measurementZones[0].id, entryZoneId: map.measurementZones[1].id, transitZoneId: map.measurementZones[2].id, reformationZoneId: map.measurementZones[3].id } },
    controlMode: 'AUTONOMOUS', goalCompletionTarget: 100, noProgressTimeout: 45,
    metricsSamplingHz: 10, selectedMetrics: [], retainRawTimeSeries: true,
  };

  const advance = (engine, steps) => {
    for (let index = 0; index < steps; index += 1) {
      assert.equal(engine.status, 'RUNNING', `engine stopped unexpectedly at step ${index}`);
      engine.step();
    }
  };
  const newCheckpoint = () => {
    const engine = new ExperimentEngine(config, createInitialState(config));
    engine.start();
    advance(engine, 100);
    return engine;
  };
  const expectError = (action, pattern) => assert.throws(action, pattern);

  // JSON-safe checkpoint at T=10 s.
  const original = newCheckpoint();
  const checkpoint = original.snapshot();
  const serialized = JSON.stringify(checkpoint);
  const parsed = JSON.parse(serialized);
  assert.deepEqual(parsed, checkpoint, 'snapshot must survive a JSON round trip without data loss');

  // Same command and same runtime state must produce exact same continuation.
  const restored = ExperimentEngine.fromSnapshot(config, parsed);
  assert.notEqual(restored, original);
  assert.deepEqual(restored.snapshot(), checkpoint, 'restore must represent the same logical instant');
  original.setSharedCommand(0.6);
  restored.setSharedCommand(0.6);
  for (let index = 0; index < 100; index += 1) {
    original.step();
    restored.step();
    assert.deepEqual(restored.snapshot(), original.snapshot(), `same continuation diverged at post-snapshot step ${index + 1}`);
  }
  assert.deepEqual(restored.createResult(), original.createResult(), 'reported continuation metrics must remain exact');

  // A one-drone initial state contains non-finite distance sentinels internally;
  // the V1 schema must encode and restore them without relying on invalid JSON numbers.
  const singleConfig = structuredClone(config);
  singleConfig.id = 'snapshot-single-drone';
  singleConfig.droneCount = 1;
  const single = new ExperimentEngine(singleConfig, createInitialState(singleConfig));
  const singleSnapshot = single.snapshot();
  const singleRestored = ExperimentEngine.fromSnapshot(singleConfig, JSON.parse(JSON.stringify(singleSnapshot)));
  assert.deepEqual(singleRestored.snapshot(), singleSnapshot, 'non-finite metric sentinels must survive JSON round trip');

  // Independent branches must not alias the original engine, each other, or the input snapshot.
  const branchOrigin = newCheckpoint();
  const branchSnapshot = branchOrigin.snapshot();
  const immutableSnapshotText = JSON.stringify(branchSnapshot);
  const branchA = ExperimentEngine.fromSnapshot(config, branchSnapshot);
  const branchB = ExperimentEngine.fromSnapshot(config, branchSnapshot);
  assert.deepEqual(branchA.snapshot(), branchB.snapshot());
  const branchBBefore = branchB.snapshot();
  branchA.setSharedCommand(0.2);
  advance(branchA, 20);
  assert.deepEqual(branchB.snapshot(), branchBBefore, 'branch A must not mutate branch B');
  assert.equal(JSON.stringify(branchSnapshot), immutableSnapshotText, 'restored execution must not mutate the input snapshot');
  assert.deepEqual(branchOrigin.snapshot(), branchSnapshot, 'restored execution must not mutate the original engine');
  branchB.setSharedCommand(0.8);
  advance(branchB, 20);
  assert.notDeepEqual(branchA.drones.map((drone) => drone.position), branchB.drones.map((drone) => drone.position), 'different commands may produce different trajectories');

  // Snapshot-returned arrays and Set/Map representations are detached copies.
  const detached = branchB.snapshot();
  detached.drones[0].position.x += 100;
  detached.reachedDroneIds.push(0);
  detached.activeContacts.push('0:1');
  detached.goalParkingTargets.push([0, { x: 1, y: 1 }]);
  detached.affectedResponseLagDroneIds.length = 0;
  detached.accumulator.samples += 100;
  assert.notDeepEqual(detached, branchB.snapshot(), 'snapshot() must return detached mutable structures');

  // The command grid belongs to protocol/test code, not to snapshot state or restore logic.
  const commands = [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1.0];
  const branchFinals = [];
  for (const command of commands) {
    const candidate = ExperimentEngine.fromSnapshot(config, branchSnapshot);
    assert.deepEqual(candidate.snapshot(), branchSnapshot, `command ${command} branch did not start from the common state`);
    candidate.setSharedCommand(command);
    advance(candidate, 20);
    branchFinals.push(candidate.drones.map((drone) => ({ ...drone.position })));
    assert.equal(JSON.stringify(branchSnapshot), immutableSnapshotText, `command ${command} branch mutated the common snapshot`);
  }
  assert(new Set(branchFinals.map((state) => JSON.stringify(state))).size > 1, 'command branches should be able to diverge');

  // Validation boundary: version, compatibility, required state, IDs, and critical numbers.
  expectError(() => ExperimentEngine.fromSnapshot(config, { ...branchSnapshot, version: 999 }), /Unsupported experiment snapshot version/);
  const incompatibleConfig = structuredClone(config); incompatibleConfig.parameters.maxSpeed += 0.1;
  expectError(() => ExperimentEngine.fromSnapshot(incompatibleConfig, branchSnapshot), /configuration does not match/);
  expectError(() => ExperimentEngine.fromSnapshot(config, { ...branchSnapshot, mapFingerprint: 'wrong-map' }), /map does not match/);
  const missingCore = structuredClone(branchSnapshot); delete missingCore.drones;
  expectError(() => ExperimentEngine.fromSnapshot(config, missingCore), /drone runtime state is missing/);
  const countMismatch = structuredClone(branchSnapshot); countMismatch.drones.pop();
  expectError(() => ExperimentEngine.fromSnapshot(config, countMismatch), /drone count mismatch/);
  const duplicateIds = structuredClone(branchSnapshot); duplicateIds.drones[1].id = duplicateIds.drones[0].id;
  expectError(() => ExperimentEngine.fromSnapshot(config, duplicateIds), /invalid or duplicated drone IDs/);
  const invalidNumber = structuredClone(branchSnapshot); invalidNumber.drones[0].position.x = Number.NaN;
  expectError(() => ExperimentEngine.fromSnapshot(config, invalidNumber), /must be a finite number/);

  console.log('Snapshot verification passed: same-continuation, JSON round trip, branch independence, ten-command branching, detached state, version validation, config/map compatibility, and invalid core-state rejection.');
} finally {
  await server.close();
}
