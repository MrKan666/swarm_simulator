#!/usr/bin/env node

import assert from 'node:assert/strict';
import { createRunnerRuntime, resolveSingleConfig } from './experiment-runner-lib.mjs';

const runtime = await createRunnerRuntime();
let assertions = 0;
const close = (actual, expected, message) => { assert.ok(Math.abs(actual - expected) < 1e-9, `${message}: ${actual} != ${expected}`); assertions += 1; };
const vectorClose = (actual, expected, message) => { close(actual.x, expected.x, `${message}.x`); close(actual.y, expected.y, `${message}.y`); };
const limit = (vector, maximum) => { const magnitude = Math.hypot(vector.x, vector.y); return magnitude > maximum ? { x: vector.x * maximum / magnitude, y: vector.y * maximum / magnitude } : vector; };

try {
  const resolved = await resolveSingleConfig(runtime, {
    version: 1,
    batchId: 'dataset-v1-dynamic-lag-test',
    outputDirectory: 'dataset_v1_validation/dynamic-lag',
    run: {
      scenario: 'builtin-open-field',
      seed: 20261002,
      robotCount: 8,
      sharedCommand: 0.8,
      durationLimit: 1,
      metricsSamplingHz: 10,
      responseLag: { enabled: true, nominalLag: 0, degradedLag: 1, affectedFraction: 0.125, affectedDroneIds: [0], changeTime: 0.2, recoveryTime: 0.4 },
    },
  });
  const run = resolved.resolvedRuns[0];
  const engine = new runtime.ExperimentEngine(run.config, run.initialState);
  assert.deepStrictEqual(engine.snapshot().affectedResponseLagDroneIds, [0]); assertions += 1;
  engine.start();
  for (let step = 0; step < 6; step += 1) {
    const startTime = engine.simulationTime;
    const before = engine.snapshot().drones;
    engine.step();
    const after = engine.snapshot().drones;
    for (const droneId of [0, 1]) {
      const requested = limit(after[droneId].controlDebug.finalAcceleration, run.config.parameters.maxAcceleration);
      const degraded = droneId === 0 && startTime >= 0.2 - 1e-9 && startTime < 0.4 - 1e-9;
      const alpha = degraded ? 1 - Math.exp(-runtime.dt / 1) : 1;
      const expected = limit({ x: before[droneId].acceleration.x + (requested.x - before[droneId].acceleration.x) * alpha, y: before[droneId].acceleration.y + (requested.y - before[droneId].acceleration.y) * alpha }, run.config.parameters.maxAcceleration);
      vectorClose(after[droneId].acceleration, expected, `step ${step} drone ${droneId}`);
    }
  }
  console.log(JSON.stringify({ verdict: 'PASS', assertions, affectedDroneIds: [0], onsetTime: 0.2, recoveryTime: 0.4, eventOrdering: 'lag active for steps whose start time is >= onset and < recovery' }, null, 2));
} finally {
  await runtime.close();
}
