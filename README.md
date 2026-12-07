# Swarm Simulator

A local 2D research simulator for self-organizing drone swarms. It combines an interactive Boids playground, a map editor, a deterministic fixed-step experiment engine, and reproducible Node.js batch tooling.

## Features

- Local separation, alignment, and cohesion with independent sensing and communication graphs.
- Interactive swarm controls, connectivity visualization, collision tracking, and live metrics.
- Map Builder for walls, spawn/goal/measurement zones, and ordered route waypoints.
- Built-in open-field, bottleneck, `0.45 m` passage, and research-corridor maps.
- Deterministic experiments with fixed `dt = 0.1`, seeded initial states, response lag, snapshots, restore, and branching.
- Headless single-run, matrix batch, Dataset v1, validation, resume, and integrity tooling.

## Install and run

Requires Node.js 20.19+ and npm.

```bash
npm install
npm run dev
```

Open the Vite URL and switch between **Simulation** and **Experiments** at the top. The Experiments workspace contains Map Builder, Experiment Setup, Runner, Campaigns, and locally stored Results. User maps can be exported/imported as JSON; browser maps and runs are stored in IndexedDB.

## Headless experiments

```bash
# One reproducible run
npm run experiment -- --config experiments/examples/single-run.json

# Validate a batch without executing it
npm run experiment:batch -- --manifest experiments/examples/small-batch.json --dry-run

# Execute the example batch
npm run experiment:batch -- --manifest experiments/examples/small-batch.json
```

Configuration examples and frozen research manifests live in `experiments/`. Batch outputs are written under `results/` by default and are deliberately ignored by Git. See [docs/BATCH_RUNNER.md](docs/BATCH_RUNNER.md), [docs/SNAPSHOT_RESTORE.md](docs/SNAPSHOT_RESTORE.md), and [docs/DATASET_V1.md](docs/DATASET_V1.md).

## Dataset v1

Do not start the full dataset accidentally: its frozen manifest contains 15,000 source episodes plus counterfactual branches. Validate or run a small preflight first.

```bash
npm run dataset:v1:validate-manifest
npm run dataset:v1:preflight
```

The full collector is available as `npm run dataset:v1:collect`; its generated data is ignored and must be stored or transferred separately.

## Verification

```bash
npm run lint
npm run build
npm test
npm run validate:controller
npm run validate:geometry
```

Generated results, datasets, validation outputs, performance profiles, and historical reports are not committed. Source configs, maps, example manifests, and frozen reproducibility manifests are committed.
