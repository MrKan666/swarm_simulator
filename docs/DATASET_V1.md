# Dataset v1

Dataset v1 is a deterministic, episode-owned counterfactual dataset built directly on the existing `ExperimentEngine`, snapshot/restore implementation, production straight-bottleneck map factory, and validated aggregate metrics. The collector never reimplements simulation, controller, geometry, lag, or terminal behavior.

## Canonical workflow

1. Edit and review `experiments/dataset-v1/dataset-design-v1.json`.
2. Generate the explicit manifest with `npm run dataset:v1:manifest`.
3. Validate and freeze it with `npm run dataset:v1:validate-manifest` and record its SHA-256.
4. Collect only from that frozen manifest. No parameters are sampled at collection time.

The committed full manifest contains exactly 15,000 source episodes. Every episode has a unique ID and explicit suite, split, layout, width, swarm size, seeds, lag regime, affected fraction/count, event times, complete source command schedule, and checkpoint plan.

## Commands

```bash
# Generate and validate the 15k explicit manifest (does not simulate it)
npm run dataset:v1:manifest
npm run dataset:v1:validate-manifest

# Inspect assignment without simulation
npm run dataset:v1:collect -- --manifest experiments/dataset-v1/generated/dataset-v1-manifest.json --output dataset_v1_output --workers 8 --dry-run --allow-dirty

# Development preflight and verification
npm run dataset:v1:preflight -- --quiet
npm run dataset:v1:verify
npm run dataset:v1:dynamic-lag-test
npm run dataset:v1:equivalence
npm run dataset:v1:resume-test
npm run dataset:v1:benchmark

# Development collection with one or eight workers
npm run dataset:v1:collect -- --manifest experiments/dataset-v1/generated/dataset-v1-manifest.json --output dataset_v1_output --workers 1 --allow-dirty
npm run dataset:v1:collect -- --manifest experiments/dataset-v1/generated/dataset-v1-manifest.json --output dataset_v1_output --workers 8 --allow-dirty

# External shard 7 of 16
npm run dataset:v1:collect -- --manifest experiments/dataset-v1/generated/dataset-v1-manifest.json --output dataset_v1_output --workers 8 --shards 16 --shard-index 7 --allow-dirty

# Resume skips only checksum-valid completed episodes
npm run dataset:v1:collect -- --manifest experiments/dataset-v1/generated/dataset-v1-manifest.json --output dataset_v1_output --workers 8 --resume --allow-dirty

# Future canonical run: requires a clean Git worktree
npm run dataset:v1:collect -- --manifest experiments/dataset-v1/generated/dataset-v1-manifest.json --output dataset_v1_output --workers 12 --canonical
```

Do not run the final command until the implementation is committed/tagged, the tree is clean, the frozen manifest hash is reviewed, and storage/runtime capacity has been approved.

## Dataset design

Suite allocation is `9000 core_train`, `1500 validation`, `750 test_iid`, six 600-episode focused/combined suites (`test_width`, `test_lag_magnitude`, `test_lag_fraction`, `test_timing`, `test_size_transfer`, `test_combined`), and `150 test_extreme_stress`.

Training support is `N={16,32}`, width `{1.5,2,2.5,3}`, degraded tau `{0.5,1,1.5,2,2.5}` plus tau zero for normal episodes, affected fraction `{0.25,0.5,0.75,1}`, onset `{8,14,20,26}`, and recovery duration `{5,10,15}`. Focused suites replace only their named axis. Size transfer uses `N={8,24,48}`; width shift uses `{1.25,1.75,2.25,2.75,3.5,4}`; lag magnitude uses `{0.25,0.75,1.25,1.75,2.25,2.75,3}`; fraction uses `{0.125,0.375,0.625,0.875}`; timing uses onset `{11,17,23}` and recovery duration `{7.5,12.5}`. Combined uses held-out width, size, lag, fraction, and timing. Extreme stress uses width `{0.75,1}` and tau `{2.5,3}`.

General lag-regime allocation is 25% normal, 25% static, 30% onset, and 20% onset/recovery. Lag magnitude/fraction/combined/extreme use balanced static/onset/onset-recovery; timing uses balanced onset/onset-recovery. Command histories are 20% constant, 20% single-step, 40% piecewise-random, and 20% structured multi-step.

All seeds are independent SHA-256 namespaces below root seed `20261002`: simulation, lag subset, command schedule, timing, parameter sampling, and checkpoint selection. The validator recomputes every derived seed.

## Causal schema and event order

`trajectory.jsonl.gz` is the model-observable source history at 10 Hz from `t=0` through the actual terminal/end state. It contains only the allow-listed production aggregates and `currentCommand`/`previousCommand`. It excludes lag parameters, affected IDs, seeds, event labels, candidate actions, future horizons/outcomes, robot IDs, and microstate.

`episode.json` separates `knownContext`, `auditOnlyHiddenMetadata`, and `collectionSummary`. The full command schedule is audit-only because it contains future commands; the observable trajectory exposes only commands already applied. Snapshots in `checkpoints.json.gz` are an audit/replay layer and are not model input.

Event ordering is interval-based: a state sampled exactly at an onset, recovery, or command-change time is the state after the preceding interval. The changed lag/command governs the next integration step `[t, t+0.1]`. Onset/recovery reuse the engine's existing `changeTime`/`recoveryTime` response-lag semantics and the same deterministic affected subset; positions, velocities, and dynamic state are never reset.

## Checkpoints, branches, and horizons

The deterministic planner selects at most 15 unique on-grid checkpoints: lag onset/recovery candidates at `-2, 0, +1, +3 s` have priority; deterministically sampled command-switch `-1/+1 s` candidates fill event slots; seven regular anchors and deterministic regular fill complete the plan. Checkpoints after a source terminal are omitted, never fabricated.

Each worker owns a whole source episode. For every actual checkpoint it restores the same full snapshot separately for all 19 commands `0.10..1.00` in steps of `0.05`, verifies snapshot/robot-state identity and source immutability, then runs once to 5 seconds and captures `0.5, 1, 2, 3, 5 s`. Early terminals produce explicit censored rows rather than false exact-horizon rows.

## Storage, sharding, and recovery

Each source episode owns `episode.json`, `trajectory.jsonl.gz`, `checkpoints.json.gz`, `branch_outcomes.csv.gz`, `integrity.json`, and `COMPLETE`. Payloads are gzip-compressed and carry compressed/uncompressed sizes and SHA-256 values. Files are written as `.tmp` and atomically renamed; `COMPLETE` is last. Resume re-reads metadata and verifies every compressed payload checksum before skipping.

External shard assignment and local worker assignment are stable hashes of `sourceEpisodeId`, never completion order. Workers do not share output files. One failed episode is reported without invalidating completed peers.

Canonical mode rejects a dirty Git tree before simulation. Provenance includes commit, branch, tags at HEAD, dirty state, Node/OS/architecture, simulator/snapshot/collector versions, dt, design/manifest hashes, and worker/shard configuration.

## Output layout

```text
<output>/
  design/dataset-design-v1.json
  manifest/manifest.json
  provenance/shard-000.json
  provenance/workers/shard-000-worker-000.json
  shards/shard-000/episodes/<sourceEpisodeId>/...
  summaries/shard-000-summary.json
  audit/shard-000-verification.json
```

The development preflight output is under `experiments/dataset-v1/generated/preflight-output/` and is ignored by Git. Validation/equivalence outputs are under `dataset_v1_validation/` and are also ignored.

## Layout coverage limitation

Dataset v1 intentionally freezes `layoutId=bottleneck-v1` and varies only the validated straight-bottleneck gap width. The repository also contains a research-corridor factory and interactive/custom maps, but they have not been demonstrated as equivalent validated layout-shift families for this dataset. A future `test_layout` needs a separately reviewed finite layout catalog, spawn/route feasibility checks at every supported swarm size, obstacle/passage safety validation, deterministic IDs/hashes, and a new frozen suite allocation. No unvalidated layout is silently included here.
