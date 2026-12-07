#!/usr/bin/env node

import { execFileSync, spawn } from 'node:child_process';
import { cpus, freemem, hostname, loadavg, platform, release, totalmem } from 'node:os';
import { readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { performance } from 'node:perf_hooks';

const manifest = resolve(process.argv[2] ?? 'experiments/gate1a/gate1a-scenario-sweep-v1.json');
const manifestDocument = JSON.parse(await readFile(manifest, 'utf8'));
const outputRoot = resolve(manifest, '..', manifestDocument.outputDirectory, manifestDocument.batchId);
const profilePath = resolve(outputRoot, 'system-performance-profile.json');
const command = [resolve('scripts/experiment-cli.mjs'), 'batch', '--manifest', manifest, '--quiet'];
const shellValue = (program, args) => { try { return execFileSync(program, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return null; } };
const cpuSnapshot = () => cpus().reduce((summary, cpu) => {
  const total = Object.values(cpu.times).reduce((sum, value) => sum + value, 0);
  return { total: summary.total + total, idle: summary.idle + cpu.times.idle };
}, { total: 0, idle: 0 });
const directoryBytes = async (directory) => {
  let bytes = 0;
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = resolve(directory, entry.name);
    bytes += entry.isDirectory() ? await directoryBytes(path) : (await stat(path)).size;
  }
  return bytes;
};
const processSample = (pid) => {
  const output = shellValue('ps', ['-o', '%cpu=,rss=', '-p', String(pid)]);
  if (!output) return { processCpuPercent: null, processRssBytes: null };
  const [cpu, rss] = output.trim().split(/\s+/).map(Number);
  return { processCpuPercent: Number.isFinite(cpu) ? cpu : null, processRssBytes: Number.isFinite(rss) ? rss * 1024 : null };
};

const hardware = {
  hostname: hostname(), platform: platform(), osRelease: release(), architecture: process.arch,
  nodeVersion: process.version,
  cpuModel: cpus()[0]?.model ?? null, logicalCpuCount: cpus().length,
  reportedCpuSpeedMHz: cpus()[0]?.speed ?? null,
  physicalCpuCount: Number(shellValue('sysctl', ['-n', 'hw.physicalcpu'])) || null,
  performanceCpuCount: Number(shellValue('sysctl', ['-n', 'hw.perflevel0.physicalcpu'])) || null,
  efficiencyCpuCount: Number(shellValue('sysctl', ['-n', 'hw.perflevel1.physicalcpu'])) || null,
  machineModel: shellValue('sysctl', ['-n', 'hw.model']),
  totalMemoryBytes: totalmem(),
};

const samples = [];
let previousCpu = cpuSnapshot();
const startedAt = new Date().toISOString();
const wallStart = performance.now();
const child = spawn(process.execPath, command, { cwd: resolve('.'), stdio: ['ignore', 'inherit', 'inherit'] });
const sample = () => {
  const currentCpu = cpuSnapshot();
  const totalDelta = currentCpu.total - previousCpu.total;
  const idleDelta = currentCpu.idle - previousCpu.idle;
  previousCpu = currentCpu;
  samples.push({
    elapsedSeconds: (performance.now() - wallStart) / 1000,
    systemCpuUtilizationPercent: totalDelta > 0 ? (1 - idleDelta / totalDelta) * 100 : null,
    loadAverage1m: loadavg()[0], loadAverage5m: loadavg()[1], loadAverage15m: loadavg()[2],
    systemUsedMemoryBytes: totalmem() - freemem(), systemFreeMemoryBytes: freemem(),
    ...processSample(child.pid),
  });
};
sample();
const timer = setInterval(sample, 1000);
const exitCode = await new Promise((resolveExit, reject) => { child.once('error', reject); child.once('exit', (code) => resolveExit(code ?? 1)); });
clearInterval(timer); sample();
const elapsedSeconds = (performance.now() - wallStart) / 1000;

const runRoot = resolve(outputRoot, 'runs');
const runDirectories = await readdir(runRoot, { withFileTypes: true });
let totalSimulationSeconds = 0; let completedRunnerRuns = 0;
for (const entry of runDirectories.filter((item) => item.isDirectory())) {
  try {
    const provenance = JSON.parse(await readFile(resolve(runRoot, entry.name, 'provenance.json'), 'utf8'));
    const status = JSON.parse(await readFile(resolve(runRoot, entry.name, 'status.json'), 'utf8'));
    totalSimulationSeconds += provenance.simulationSeconds ?? 0;
    if (status.status === 'COMPLETED') completedRunnerRuns += 1;
  } catch { /* Missing/failed run is represented by the completed count. */ }
}
const finiteValues = (key) => samples.map((item) => item[key]).filter(Number.isFinite);
const average = (values) => values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
const maximum = (values) => values.length ? Math.max(...values) : null;
const suspensionGaps = samples.slice(1).flatMap((item, index) => {
  const gapSeconds = item.elapsedSeconds - samples[index].elapsedSeconds;
  return gapSeconds > 5 ? [{ beforeSeconds: samples[index].elapsedSeconds, afterSeconds: item.elapsedSeconds, gapSeconds }] : [];
});
const estimatedSuspendedSeconds = suspensionGaps.reduce((sum, gap) => sum + Math.max(0, gap.gapSeconds - 1), 0);
const estimatedActiveSeconds = Math.max(0, elapsedSeconds - estimatedSuspendedSeconds);
const rawOutputBytes = await directoryBytes(outputRoot);
const profile = {
  schemaVersion: 1,
  purpose: 'Gate 1A execution profile for approximate dataset-collection sizing on another device.',
  sourceManifest: manifest,
  batchId: manifestDocument.batchId,
  startedAt, finishedAt: new Date().toISOString(), exitCode, elapsedSeconds,
  hardware,
  workload: {
    resolvedRunCount: manifestDocument.runs?.length ?? null, completedRunnerRuns,
    totalSimulationSeconds,
    runsPerWallSecond: completedRunnerRuns / Math.max(elapsedSeconds, 1e-9),
    simulationToWallRatio: totalSimulationSeconds / Math.max(elapsedSeconds, 1e-9),
    detectedLongMonitoringGaps: suspensionGaps,
    estimatedSuspendedSeconds,
    estimatedActiveSeconds,
    runsPerEstimatedActiveSecond: completedRunnerRuns / Math.max(estimatedActiveSeconds, 1e-9),
    simulationToEstimatedActiveRatio: totalSimulationSeconds / Math.max(estimatedActiveSeconds, 1e-9),
    rawOutputBytes, averageOutputBytesPerCompletedRun: rawOutputBytes / Math.max(completedRunnerRuns, 1),
  },
  loadSummary: {
    sampleIntervalSeconds: 1, sampleCount: samples.length,
    meanSystemCpuUtilizationPercent: average(finiteValues('systemCpuUtilizationPercent')),
    peakSystemCpuUtilizationPercent: maximum(finiteValues('systemCpuUtilizationPercent')),
    meanProcessCpuPercent: average(finiteValues('processCpuPercent')),
    peakProcessCpuPercent: maximum(finiteValues('processCpuPercent')),
    meanProcessRssBytes: average(finiteValues('processRssBytes')),
    peakProcessRssBytes: maximum(finiteValues('processRssBytes')),
    peakSystemUsedMemoryBytes: maximum(finiteValues('systemUsedMemoryBytes')),
    meanLoadAverage1m: average(finiteValues('loadAverage1m')),
    peakLoadAverage1m: maximum(finiteValues('loadAverage1m')),
  },
  samples,
  interpretationNotes: [
    'CPU percentages and load averages include other activity on the host.',
    'Process CPU/RSS are sampled from the sequential Node runner PID using ps.',
    'Monitoring gaps longer than five seconds are reported separately; estimated active time subtracts each excess gap beyond the normal one-second interval.',
    'Scaling to another device is approximate; compare single-core performance, CPU contention, memory, Node version, and output storage speed.',
    'This profile contains execution/resource measurements, not scientific Gate 1A conclusions.',
  ],
};
await writeFile(profilePath, `${JSON.stringify(profile, null, 2)}\n`);
console.log(`Gate 1A system profile written to ${profilePath}`);
if (exitCode !== 0) process.exitCode = exitCode;
