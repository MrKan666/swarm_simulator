#!/usr/bin/env node

import { resolve } from 'node:path';
import {
  configBaseDirectory,
  createRunnerRuntime,
  dryRunSummary,
  executeBatch,
  readJson,
  resolveBatchManifest,
  resolveSingleConfig,
} from './experiment-runner-lib.mjs';

const usage = `Usage:
  npm run experiment -- --config experiments/examples/single-run.json [--output DIR] [--force] [--quiet] [--dry-run]
  npm run experiment -- run --config FILE [options]
  npm run experiment -- batch --manifest FILE [options]
  npm run experiment:batch -- --manifest FILE [options]

Options:
  --output DIR  Override outputDirectory (resolved from the current directory)
  --force       Re-run runs whose status is already COMPLETED
  --quiet       Suppress per-run progress output
  --dry-run     Validate and expand without writing files or simulating
  --help        Show this help`;

function parseArguments(argv) {
  const args = [...argv];
  let mode;
  if (args[0] === 'run' || args[0] === 'batch') mode = args.shift();
  const options = { force: false, quiet: false, dryRun: false };
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (argument === '--help' || argument === '-h') options.help = true;
    else if (argument === '--force') options.force = true;
    else if (argument === '--quiet') options.quiet = true;
    else if (argument === '--dry-run') options.dryRun = true;
    else if (argument === '--config' || argument === '--manifest' || argument === '--output') {
      const value = args[index + 1];
      if (!value || value.startsWith('--')) throw new Error(`${argument} requires a value.`);
      options[argument.slice(2)] = value;
      index += 1;
    } else throw new Error(`Unknown argument: ${argument}.`);
  }
  if (!mode) mode = options.manifest ? 'batch' : 'run';
  if (mode === 'run' && options.manifest) throw new Error('run mode accepts --config, not --manifest.');
  if (mode === 'batch' && options.config) throw new Error('batch mode accepts --manifest, not --config.');
  return { mode, options };
}

async function main() {
  const { mode, options } = parseArguments(process.argv.slice(2));
  if (options.help) { console.log(usage); return; }
  const inputPath = mode === 'batch' ? options.manifest : options.config;
  if (!inputPath) throw new Error(`${mode === 'batch' ? '--manifest' : '--config'} is required.\n\n${usage}`);
  const absoluteInputPath = resolve(inputPath);
  const document = await readJson(absoluteInputPath);
  if (options.output) document.outputDirectory = resolve(options.output);
  const runtime = await createRunnerRuntime();
  try {
    const resolved = mode === 'batch'
      ? await resolveBatchManifest(runtime, document, configBaseDirectory(absoluteInputPath))
      : await resolveSingleConfig(runtime, document, configBaseDirectory(absoluteInputPath));
    if (options.dryRun) {
      console.log(JSON.stringify(dryRunSummary(resolved), null, 2));
      return;
    }
    const execution = await executeBatch(runtime, resolved, options);
    if (!options.quiet) console.log(`Finished: ${execution.summary.completed} completed, ${execution.summary.skipped} skipped, ${execution.summary.errors} errors. Output: ${execution.rootDirectory}`);
    if (execution.summary.errors > 0) process.exitCode = 1;
  } finally {
    await runtime.close();
  }
}

main().catch((error) => {
  console.error(`Experiment runner error: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
