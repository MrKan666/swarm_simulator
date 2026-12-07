# ExperimentEngine snapshot / restore

`ExperimentSnapshotV1` is the versioned, JSON-safe representation of one logical instant of an `ExperimentEngine` run. It is explicit data, not a serialized class instance.

## Contents

Version 1 contains:

- causal drone state: positions, velocities, accelerations and response-lag assignment;
- navigation state: per-drone waypoint progress, reached IDs and parking targets;
- lifecycle state: status, phase, simulation time, phase timing and no-progress timing;
- command state: current and previous shared command;
- collision/event state: contact hysteresis sets, counters and current contacts;
- measurement state: sampling accumulator, result accumulators, thresholds and historical time series;
- dormant human-handle state, so enabling its existing API does not make a snapshot incomplete;
- the immutable initial-state snapshot used by route/result calculations;
- synchronous config and map compatibility fingerprints.

The historical time series is included intentionally. It does not affect future dynamics or termination, but `ExperimentEngine.createResult()` uses it to calculate phase, zone and aggregate summary metrics. Omitting it would make a restored continuation report a different final result.

Non-finite internal distance sentinels (`NaN`/`Infinity`) are represented by `null` only in explicitly nullable V1 fields and restored to their original semantic sentinel.

## Intentionally excluded

The snapshot does not duplicate `ExperimentConfig` or the map; callers must provide the compatible config to restore. It also excludes derived or unused `DroneState` presentation fields: sensing/communication neighbor arrays, component ID, manual-control fields and trails. Neighbor graphs are rebuilt from current positions on the next step. `controlDebug` is retained because it backs immediate live inspection, although it is not causal.

There is no runtime PRNG state: the current engine uses randomness only while creating the initial state and deterministic response-lag assignment. The selected lag subset is stored explicitly.

Browser renderer state, `requestAnimationFrame`, wall-clock timing, IndexedDB state, UUIDs and provenance timestamps are outside the engine snapshot.

## Basic use

```ts
const snapshot = engine.snapshot();

const serialized = JSON.stringify(snapshot);
const parsed = JSON.parse(serialized) as ExperimentSnapshotV1;

const restored = ExperimentEngine.fromSnapshot(config, parsed);
```

Restore creates a new independent engine, preserves its status and does not execute a simulation step. A snapshot taken while `RUNNING` restores as `RUNNING`; a paused or terminal state remains paused or terminal.

## Independent counterfactual branches

```ts
const checkpoint = engine.snapshot();

const low = ExperimentEngine.fromSnapshot(config, checkpoint);
const high = ExperimentEngine.fromSnapshot(config, checkpoint);

low.setSharedCommand(0.3);
high.setSharedCommand(1.0);

low.step();
high.step();
```

Each restore deep-copies all mutable arrays, maps, sets and nested values. Stepping one branch does not mutate another branch, the source engine or the snapshot object.

The snapshot schema is independent of any command grid. The current research protocol uses `u = 0.1 ... 1.0` with step `0.1`, but that candidate list exists only in experiment/test code. V1 stores the command active at the checkpoint and accepts later changes through `setSharedCommand()`.

## Compatibility and validation

`fromSnapshot()` rejects:

- unsupported snapshot versions;
- mismatched scientific config or map fingerprints;
- missing core state;
- drone-count or drone-ID corruption;
- duplicated IDs/contact entries;
- critical non-finite numeric state.

The compatibility fingerprints are synchronous deterministic FNV-1a keys over the same canonicalized scientific inputs used by the existing async config hash. They detect accidental mismatch; they are not cryptographic authenticity checks.

## Determinism guarantee

Automated tests establish exact same-continuation equality in the same Node/V8 runtime and implementation, including JSON round-trip, per-step snapshots and final `ExperimentResult`.

No claim is made for bit-identical results across different browsers, JavaScript engines, CPUs, application versions or future snapshot schema versions.
