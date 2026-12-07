# Headless Experiment Batch Runner

The batch runner is a Node wrapper around the production `ExperimentEngine`. It creates the existing deterministic initial state, calls `ExperimentEngine.step()` until termination, and exports existing engine results. It contains no alternative physics, controller, collision, route, or response-lag implementation.

The files in `experiments/examples/` are **examples only**. They are not a Gate 1 protocol or a frozen research grid.

## Commands

Run one experiment:

```bash
npm run experiment -- --config experiments/examples/single-run.json
```

Run a batch:

```bash
npm run experiment:batch -- --manifest experiments/examples/small-batch.json
```

The equivalent unified form is `npm run experiment -- batch --manifest …`.

Validate and expand without writing output or running the simulator:

```bash
npm run experiment:batch -- --manifest experiments/examples/small-batch.json --dry-run
```

Useful options are `--output DIR`, `--quiet`, and `--force`. Relative `outputDirectory` values in JSON are resolved relative to that JSON file. A command-line `--output` override is resolved relative to the current working directory.

## Single-run document

Single-run JSON uses schema version 1:

```json
{
  "version": 1,
  "batchId": "example-single",
  "outputDirectory": "../../results",
  "run": {
    "scenario": "builtin-open-field",
    "seed": 123,
    "robotCount": 16,
    "sharedCommand": 0.37,
    "durationLimit": 5,
    "responseLag": {
      "enabled": false,
      "nominalLag": 0,
      "degradedLag": 0,
      "affectedFraction": 0,
      "changeTime": 0
    }
  }
}
```

`sharedCommand` is any finite normalized value in `[0, 1]`; command grids are supplied by manifests, not by the engine or runner.

## Batch manifest schema

A batch document has `version: 1`, a filesystem-safe `batchId`, `outputDirectory`, and one or both of `matrix` and `runs`.

`defaults` and each explicit run support:

| Field | Meaning |
| --- | --- |
| `scenario` | Built-in map ID or a parameterized scenario object |
| `seed` | Integer initial-state seed |
| `robotCount` | Positive swarm size accepted by the existing initial-state generator |
| `sharedCommand` | Continuous command in `[0, 1]` |
| `durationLimit` | Engine duration limit in seconds |
| `parameters` | Partial/full existing boids experiment parameters |
| `responseLag` | Existing lag configuration; see below |
| `goalCompletionTarget`, `noProgressTimeout` | Existing termination inputs |
| `metricsSamplingHz` | Existing engine sampling rate |
| `snapshotAtSeconds` | Exact fixed-step times at which to write `ExperimentSnapshotV1` |
| `restoreSnapshot` | JSON path to an existing compatible `ExperimentSnapshotV1` |
| `saveTrajectories` | Write per-drone sampled positions to CSV; default `false` |
| `branching` | Optional checkpoint, candidate commands, and horizons |

Response lag reuses the production fields `enabled`, `nominalLag`, `degradedLag`, `affectedFraction`, `changeTime`, and optional `recoveryTime`. `subsetSeed` selects the affected subset deterministically and independently of the initial-state seed. `affectedDroneIds` explicitly supplies unique drone IDs and takes precedence over fraction-based selection. The lag equation is unchanged.

Supported scenario forms are:

```json
"builtin-open-field"
```

```json
{ "type": "built-in", "mapId": "builtin-bottleneck-4m" }
```

```json
{ "type": "straight-bottleneck", "gapWidth": 4 }
```

```json
{ "type": "research-corridor", "gapWidth": 4 }
```

Parameterized scenarios call the existing map factories and map types; they do not introduce a second map system.

## Matrix expansion and explicit cases

The optional `matrix` section creates a Cartesian product. Its axes are:

- `scenarios`, `seeds`, `robotCounts`, `sharedCommands`, and `durationLimits`;
- `responseLag.nominalLags`, `degradedLags`, `affectedFractions`, `subsetSeeds`, `affectedDroneIdSets`, `changeTimes`, and `recoveryTimes`;
- `repetitions` (default 1).

For example, two seeds × two sizes × two commands resolves to eight independent source runs:

```json
{
  "defaults": { "scenario": "builtin-open-field", "durationLimit": 3 },
  "matrix": {
    "seeds": [11, 12],
    "robotCounts": [16, 24],
    "sharedCommands": [0.5, 1.0]
  }
}
```

`runs` is an array of explicit cases and may be combined with `matrix`. The runner never supplies research grids. Duplicate resolved scientific inputs are rejected so that deterministic run IDs cannot collide. Use `--dry-run` before large batches to inspect the count and first five resolved entries.

## Deterministic identity and reproducibility

Each run receives `run-NNNNNN-<12 hex digits>`, where the suffix is a SHA-256 digest of canonicalized run inputs and the prefix preserves deterministic manifest order. The output stores the full resolved config and initial state, plus SHA-256 config, map, and initial-state fingerprints. The resolved manifest is the authoritative list of runs actually requested.

Same-runtime determinism is covered by automated comparisons against direct `ExperimentEngine` execution. Timestamps and wall-clock timings are provenance, not simulation inputs.

## Snapshots, restore, and branching

`snapshotAtSeconds` writes the existing version-1 engine snapshots. Times must lie on the engine's fixed `0.1 s` step grid. `restoreSnapshot` continues a compatible non-terminal snapshot and relies on the engine's existing config/map compatibility checks.

Branching is configured as follows:

```json
"branching": {
  "checkpointSeconds": 2,
  "candidates": [0.1, 0.5, 1.0],
  "horizonsSeconds": [1, 3]
}
```

The source engine creates one `ExperimentSnapshotV1`. Every candidate is restored into an independent engine and receives only its requested shared command. Each candidate is stepped once to the longest horizon and intermediate outcomes are captured at exact requested times. The runner does not rank or optimize candidates. If an engine terminates before a horizon, the outcome is still written with `exactHorizonReached: false`.

## Output layout

```text
<outputDirectory>/<batchId>/
  manifest.json
  resolved-manifest.json
  provenance.json
  batch-status.json
  runs/<runId>/
    status.json
    config.json
    initial-state.json
    result.json
    live-summary.json
    provenance.json
    timeseries.csv
    trajectories.csv              # only when requested
    snapshots/*.json              # when requested
  branches/<sourceRunId>/
    candidate-<value>/horizon-<seconds>s.json
```

`result.json` contains the engine's final per-drone states, phase metrics, summary metrics, and aggregate time series. To avoid duplicating large position arrays, sampled `dronePositions` are removed from `result.json` unless `saveTrajectories` is true. Aggregate time series are always exported to CSV with `runId` and `simulationTime` columns.

## Provenance

Batch provenance records the Git commit and dirty state, Node version, operating system, architecture, timestamp, simulator identifier (`Local Controller / Geometry v1`), manifest and snapshot versions, and fixed time step. Run provenance additionally records config/map/initial-state fingerprints, initial-state generator version, simulation seconds, wall-clock seconds, and their ratio. A dirty repository is allowed but produces a warning and `gitDirty: true`.

## Failure isolation and resume

Manifest expansion and validation complete before any simulation starts. A run-level exception writes `status: "ERROR"` and the message, then the sequential batch continues. The CLI exits non-zero if any run failed.

On a repeated invocation, a run with `status.json` containing `COMPLETED` is skipped. Missing, interrupted (`RUNNING`), and failed (`ERROR`) runs are executed again. `--force` intentionally reruns completed runs. Writes to JSON status and metadata files use a temporary file followed by an atomic rename.

## Validation

```bash
npm run test:batch
npm run test:batch:smoke
```

The first command covers direct-engine equivalence, same-runtime repeatability, batch-versus-individual equivalence, snapshot restore, branching, resume/force, invalid manifests, and required artifacts. The smoke command sequentially runs `N = 16, 32, 48` for two simulated seconds and records machine-specific timing in `batch_runner_validation/performance-smoke.json`.

Current limitation: execution is intentionally sequential and local-filesystem based. No scheduler, worker threads, distributed execution, Gate 1 conclusions, dataset format, or ML logic is included.
