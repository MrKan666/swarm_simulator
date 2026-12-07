import { useEffect, useMemo, useRef, useState } from 'react';
import { ExperimentEngine, EXPERIMENT_FIXED_DT } from '../engine/ExperimentEngine';
import { experimentConfigHash, stableHash } from '../engine/hash';
import { createInitialState } from '../engine/initialState';
import type { ExperimentMap } from '../maps/mapTypes';
import { loadCampaigns, saveCampaign, saveExperimentRun } from '../storage/runStorage';
import type { ExperimentCampaign, ExperimentConfig, InitialStateSnapshot, SharedCommand, StoredExperimentRun } from '../types/experiment';

const values = (text: string) => [...new Set(text.split(',').map((item) => Number(item.trim())).filter(Number.isFinite))];
const commands = (text: string) => values(text).filter((value): value is SharedCommand => value >= 0 && value <= 1);
const recoveryValues = (text: string) => values(text).map((value) => value < 0 ? null : value);
const nextFrame = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
const product = <T,>(dimensions: T[][]): T[][] => dimensions.reduce<T[][]>((rows, dimension) => rows.flatMap((row) => dimension.map((value) => [...row, value])), [[]]);
type WakeLockSentinelLike = { release: () => Promise<void> };

interface CampaignCondition {
  mapId: string; droneCount: number; maxSpeed: number; maxAcceleration: number; sharedCommand: SharedCommand;
  separationDistance: number; separationWeight: number; sensingRange: number; communicationRange: number; collisionDistance: number; obstacleClearance: number; alignmentWeight: number; cohesionWeight: number; nominalLag: number; degradedLag: number;
  affectedFraction: number; changeTime: number; recoveryTime: number | null; seed: number;
}

const conditionId = (condition: CampaignCondition) => ['condition', condition.mapId, condition.droneCount, condition.maxSpeed, condition.maxAcceleration, condition.sharedCommand, condition.separationDistance, condition.separationWeight, condition.sensingRange, condition.communicationRange, condition.collisionDistance, condition.obstacleClearance, condition.alignmentWeight, condition.cohesionWeight, condition.nominalLag, condition.degradedLag, condition.affectedFraction, condition.changeTime, condition.recoveryTime ?? 'none'].join(':');
const pairId = (condition: CampaignCondition, effectiveSeed: number) => ['pair', condition.mapId, condition.droneCount, condition.maxSpeed, condition.separationDistance, condition.collisionDistance, effectiveSeed].join(':');

export function CampaignPanel({ baseConfig, maps, onRunSaved }: { baseConfig: ExperimentConfig | null; maps: ExperimentMap[]; onRunSaved?: () => void }) {
  const [droneCounts, setDroneCounts] = useState('3, 5, 7, 10');
  const [speeds, setSpeeds] = useState(() => String(baseConfig?.parameters.maxSpeed ?? 1.5));
  const [accelerations, setAccelerations] = useState(() => String(baseConfig?.parameters.maxAcceleration ?? 2));
  const [sharedCommands, setSharedCommands] = useState('0.3, 0.6, 1.0');
  const [separationDistances, setSeparationDistances] = useState(() => String(baseConfig?.parameters.separationDistance ?? 1.5));
  const [separationWeights, setSeparationWeights] = useState(() => String(baseConfig?.parameters.separationWeight ?? 1));
  const [sensingRanges, setSensingRanges] = useState(() => String(baseConfig?.parameters.sensingRange ?? 5));
  const [communicationRanges, setCommunicationRanges] = useState(() => String(baseConfig?.parameters.communicationRange ?? 2));
  const [collisionDistances, setCollisionDistances] = useState(() => String(baseConfig?.parameters.collisionDistance ?? 0.25));
  const [obstacleClearances, setObstacleClearances] = useState(() => String(baseConfig?.parameters.obstacleClearance ?? 1));
  const [alignmentWeights, setAlignmentWeights] = useState(() => String(baseConfig?.parameters.alignmentWeight ?? 1));
  const [cohesionWeights, setCohesionWeights] = useState(() => String(baseConfig?.parameters.cohesionWeight ?? 1));
  const [nominalLags, setNominalLags] = useState(() => String(baseConfig?.responseLag?.nominalLag ?? 0));
  const [degradedLags, setDegradedLags] = useState(() => String(baseConfig?.responseLag?.degradedLag ?? 0));
  const [affectedFractions, setAffectedFractions] = useState(() => String(baseConfig?.responseLag?.affectedFraction ?? 0));
  const [changeTimes, setChangeTimes] = useState(() => String(baseConfig?.responseLag?.changeTime ?? 0));
  const [recoveryTimes, setRecoveryTimes] = useState(() => String(baseConfig?.responseLag?.recoveryTime ?? -1));
  const [seeds, setSeeds] = useState('42, 43, 44, 45, 46');
  const [repetitions, setRepetitions] = useState(1);
  const [selectedMaps, setSelectedMaps] = useState<string[]>(baseConfig ? [baseConfig.mapId] : [maps[0]?.id].filter(Boolean));
  const [campaigns, setCampaigns] = useState<ExperimentCampaign[]>([]); const [active, setActive] = useState<ExperimentCampaign | null>(null);
  const [message, setMessage] = useState('One value keeps a factor fixed; comma-separated values sweep it.');
  const [quota, setQuota] = useState<{ usage: number; quota: number } | null>(null);
  const paused = useRef(false); const cancelled = useRef(false); const wakeLock = useRef<WakeLockSentinelLike | null>(null);

  useEffect(() => { void loadCampaigns().then(setCampaigns); void navigator.storage?.estimate?.().then((estimate) => setQuota({ usage: estimate.usage ?? 0, quota: estimate.quota ?? 0 })); }, []);

  const grid = useMemo<ExperimentCampaign['parameterGrid']>(() => ({
    mapIds: selectedMaps, droneCounts: values(droneCounts), desiredSpeeds: values(speeds), maxAccelerations: values(accelerations), sharedCommands: commands(sharedCommands),
    separationDistances: values(separationDistances), separationWeights: values(separationWeights), sensingRanges: values(sensingRanges), communicationRanges: values(communicationRanges), collisionDistances: values(collisionDistances), obstacleClearances: values(obstacleClearances), alignmentWeights: values(alignmentWeights), cohesionWeights: values(cohesionWeights), nominalLags: values(nominalLags), degradedLags: values(degradedLags),
    affectedFractions: values(affectedFractions).map((value) => Math.max(0, Math.min(1, value))), changeTimes: values(changeTimes).map((value) => Math.max(0, value)), recoveryTimes: recoveryValues(recoveryTimes),
    seeds: values(seeds), repetitions: Math.max(1, Math.floor(repetitions)), pairedComparison: true,
  }), [selectedMaps, droneCounts, speeds, accelerations, sharedCommands, separationDistances, separationWeights, sensingRanges, communicationRanges, collisionDistances, obstacleClearances, alignmentWeights, cohesionWeights, nominalLags, degradedLags, affectedFractions, changeTimes, recoveryTimes, seeds, repetitions]);

  const conditions = useMemo<CampaignCondition[]>(() => product<string | number | null>([
    grid.mapIds, grid.droneCounts, grid.desiredSpeeds, grid.maxAccelerations, grid.sharedCommands, grid.separationDistances, grid.separationWeights, grid.sensingRanges, grid.communicationRanges, grid.collisionDistances, grid.obstacleClearances, grid.alignmentWeights, grid.cohesionWeights,
    grid.nominalLags, grid.degradedLags, grid.affectedFractions, grid.changeTimes, grid.recoveryTimes, grid.seeds,
  ]).map(([mapId, droneCount, maxSpeed, maxAcceleration, sharedCommand, separationDistance, separationWeight, sensingRange, communicationRange, collisionDistance, obstacleClearance, alignmentWeight, cohesionWeight, nominalLag, degradedLag, affectedFraction, changeTime, recoveryTime, seed]) => ({
    mapId: String(mapId), droneCount: Number(droneCount), maxSpeed: Number(maxSpeed), maxAcceleration: Number(maxAcceleration), sharedCommand: Number(sharedCommand) as SharedCommand,
    separationDistance: Number(separationDistance), separationWeight: Number(separationWeight), sensingRange: Number(sensingRange), communicationRange: Number(communicationRange), collisionDistance: Number(collisionDistance), obstacleClearance: Number(obstacleClearance), alignmentWeight: Number(alignmentWeight), cohesionWeight: Number(cohesionWeight), nominalLag: Number(nominalLag), degradedLag: Number(degradedLag), affectedFraction: Number(affectedFraction), changeTime: Number(changeTime), recoveryTime: recoveryTime === null ? null : Number(recoveryTime), seed: Number(seed),
  })), [grid]);
  const totalRuns = conditions.length * grid.repetitions;
  const maxDrones = Math.max(1, ...grid.droneCounts);
  const estimatedBytes = totalRuns * ((baseConfig?.durationLimit ?? 120) * (baseConfig?.metricsSamplingHz ?? 10) * (300 + maxDrones * 24) + 40_000);
  const storageWarning = Boolean(quota && estimatedBytes > quota.quota - quota.usage);

  const start = async () => {
    if (!baseConfig) { setMessage('Base experiment configuration is unavailable. Open Experiment Setup and return to Campaigns.'); return; }
    if (!totalRuns) { setMessage('Configure at least one valid value in every factor.'); return; }
    try { wakeLock.current = await (navigator as Navigator & { wakeLock?: { request: (type: 'screen') => Promise<WakeLockSentinelLike> } }).wakeLock?.request('screen') ?? null; } catch { setMessage('Campaign running; Wake Lock is unavailable. Keep this tab and computer active.'); }
    paused.current = false; cancelled.current = false;
    const now = new Date().toISOString();
    let campaign: ExperimentCampaign = { id: `campaign-${crypto.randomUUID()}`, name: `Campaign ${new Date().toLocaleString()}`, status: 'RUNNING', createdAt: now, updatedAt: now, totalRuns, completedRuns: 0, failedRuns: 0, runIds: [], parameterGrid: structuredClone(grid) };
    setActive(campaign); await saveCampaign(campaign);
    const initialStates = new Map<string, InitialStateSnapshot>();
    try {
      for (const condition of conditions) for (let repetition = 0; repetition < grid.repetitions; repetition += 1) {
        if (cancelled.current) break;
        while (paused.current && !cancelled.current) await new Promise((resolve) => setTimeout(resolve, 50));
        if (cancelled.current) break;
        try {
          const map = maps.find((item) => item.id === condition.mapId); if (!map) throw new Error(`Map ${condition.mapId} is unavailable.`);
          const phase = (name: string) => name === 'bottleneck' ? map.measurementZones.find((zone) => zone.name?.toLowerCase().includes('bottleneck transit') || zone.id.toLowerCase().includes('transit'))?.id : map.measurementZones.find((zone) => zone.name?.toLowerCase().includes(name))?.id;
          const effectiveSeed = condition.seed + repetition * 1_000_003;
          const config: ExperimentConfig = {
            ...structuredClone(baseConfig), id: `experiment-${crypto.randomUUID()}`, mapId: map.id, mapSnapshot: structuredClone(map), seed: effectiveSeed, droneCount: condition.droneCount,
            parameters: { ...baseConfig.parameters, maxSpeed: condition.maxSpeed, maxAcceleration: condition.maxAcceleration, separationDistance: condition.separationDistance, separationWeight: condition.separationWeight, sensingRange: condition.sensingRange, communicationRange: condition.communicationRange, collisionDistance: condition.collisionDistance, obstacleClearance: condition.obstacleClearance, alignmentWeight: condition.alignmentWeight, cohesionWeight: condition.cohesionWeight }, sharedCommand: condition.sharedCommand,
            responseLag: { enabled: condition.nominalLag > 0 || (condition.affectedFraction > 0 && condition.degradedLag > 0), nominalLag: condition.nominalLag, degradedLag: condition.degradedLag, affectedFraction: condition.affectedFraction, changeTime: condition.changeTime, ...(condition.recoveryTime === null ? {} : { recoveryTime: condition.recoveryTime }) },
            mission: { goalZoneId: map.goalZones[0]?.id ?? '', phaseZones: { approachZoneId: phase('approach') ?? phase('pre-bottleneck'), entryZoneId: phase('entry') ?? phase('bottleneck'), transitZoneId: phase('bottleneck'), reformationZoneId: phase('post-bottleneck') ?? phase('reformation') } }, controlMode: 'AUTONOMOUS', humanLeash: undefined,
          };
          const comparisonId = pairId(condition, effectiveSeed);
          const initial = initialStates.get(comparisonId) ?? createInitialState(config); initialStates.set(comparisonId, structuredClone(initial));
          const engine = new ExperimentEngine(config, structuredClone(initial)); const started = performance.now(); engine.start(); let steps = 0;
          while (engine.status === 'RUNNING') { engine.step(); steps += 1; if (steps % 100 === 0) await nextFrame(); }
          const result = engine.createResult();
          const run: StoredExperimentRun = { id: `run-${crypto.randomUUID()}`, campaignId: campaign.id, pairId: comparisonId, conditionId: conditionId(condition), repetition, config, initialState: structuredClone(initial), status: result.status, result, liveSummary: engine.getLiveMetrics(), provenance: { schemaVersion: 3, appVersion: '0.1.0', algorithmVersion: 'waypoint-flocking-6-factorial-campaigns', generatorVersion: initial.generatorVersion, mapHash: await stableHash(map), configHash: await experimentConfigHash(config), createdAt: new Date().toISOString(), fixedTimeStep: EXPERIMENT_FIXED_DT, metricsSamplingHz: config.metricsSamplingHz, userAgent: navigator.userAgent, wallClockDuration: (performance.now() - started) / 1000, finishReason: result.status, warnings: [] } };
          await saveExperimentRun(run); campaign = { ...campaign, completedRuns: campaign.completedRuns + 1, runIds: [...campaign.runIds, run.id], updatedAt: new Date().toISOString() }; onRunSaved?.();
        } catch (error) { campaign = { ...campaign, failedRuns: campaign.failedRuns + 1, updatedAt: new Date().toISOString() }; setMessage(error instanceof Error ? `Run failed: ${error.message}` : 'A campaign run failed.'); }
        setActive(campaign); await saveCampaign(campaign);
      }
      campaign = { ...campaign, status: cancelled.current ? 'CANCELLED' : 'COMPLETED', updatedAt: new Date().toISOString() }; await saveCampaign(campaign); setActive(campaign); setCampaigns((items) => [campaign, ...items.filter((item) => item.id !== campaign.id)]); setMessage(`${campaign.status}: ${campaign.completedRuns} completed, ${campaign.failedRuns} failed, ${campaign.totalRuns} planned.`);
    } catch (error) { campaign = { ...campaign, status: 'FAILED', updatedAt: new Date().toISOString() }; await saveCampaign(campaign); setActive(campaign); setMessage(error instanceof Error ? error.message : 'Campaign failed.'); }
    finally { await wakeLock.current?.release().catch(() => undefined); wakeLock.current = null; }
  };

  const exportCampaign = (campaign: ExperimentCampaign) => { const blob = new Blob([JSON.stringify(campaign, null, 2)], { type: 'application/json' }); const url = URL.createObjectURL(blob); const anchor = document.createElement('a'); anchor.href = url; anchor.download = `${campaign.id}.json`; anchor.click(); URL.revokeObjectURL(url); };
  const factor = (label: string, value: string, setter: (value: string) => void, hint?: string) => <label><span>{label}{hint && <small>{hint}</small>}</span><input value={value} onChange={(event) => setter(event.target.value)} /></label>;
  const processed = (active?.completedRuns ?? 0) + (active?.failedRuns ?? 0);

  return <section className="campaign-page"><div className="campaign-config"><span className="experiments-kicker">FACTORIAL PARAMETER GRID</span><h2>Batch Campaign</h2><p className="campaign-help">One value keeps a factor fixed. Comma-separated values sweep it. Paired conditions reuse the exact initial-state snapshot.</p>
    {factor('Drone Counts', droneCounts, setDroneCounts)}{factor('Max Speeds (m/s)', speeds, setSpeeds)}{factor('Max Accelerations (m/s²)', accelerations, setAccelerations)}{factor('Shared Commands', sharedCommands, setSharedCommands, '0.3, 0.6, 1.0')}
    <h3>LOCAL-RULE FACTORS</h3>{factor('Sensing Ranges (m)', sensingRanges, setSensingRanges)}{factor('Communication Ranges (m)', communicationRanges, setCommunicationRanges)}{factor('Separation Distances (m)', separationDistances, setSeparationDistances)}{factor('Separation Weights', separationWeights, setSeparationWeights)}{factor('Alignment Weights', alignmentWeights, setAlignmentWeights)}{factor('Cohesion Weights', cohesionWeights, setCohesionWeights)}{factor('Collision Body Gaps (m)', collisionDistances, setCollisionDistances)}{factor('Obstacle Clearances (m)', obstacleClearances, setObstacleClearances)}
    <h3>RESPONSE LAG FACTORS</h3>{factor('Nominal Lag τ (s)', nominalLags, setNominalLags)}{factor('Degraded Lag τ (s)', degradedLags, setDegradedLags)}{factor('Affected Fractions', affectedFractions, setAffectedFractions, '0…1')}{factor('Change Times (s)', changeTimes, setChangeTimes)}{factor('Recovery Times (s)', recoveryTimes, setRecoveryTimes, '-1 = none')}
    <h3>REPLICATION</h3>{factor('Seeds', seeds, setSeeds)}<label><span>Repetitions</span><input type="number" min="1" value={repetitions} onChange={(event) => setRepetitions(Number(event.target.value))} /></label>
    <fieldset><legend>Maps / passage widths</legend>{maps.map((map) => <label key={map.id}><input type="checkbox" checked={selectedMaps.includes(map.id)} onChange={(event) => setSelectedMaps((current) => event.target.checked ? [...current, map.id] : current.filter((id) => id !== map.id))} />{map.name}</label>)}</fieldset>
    <div className="campaign-estimate"><strong>{totalRuns.toLocaleString()} runs</strong><span>{conditions.length.toLocaleString()} conditions × {grid.repetitions} repetitions</span><span>Estimated data: {(estimatedBytes / 1024 / 1024).toFixed(1)} MB</span>{totalRuns > 5_000 && <b>Large campaign: sweep fewer factors at once.</b>}{quota && <span>Storage: {(quota.usage / 1024 / 1024).toFixed(1)} MB used / {(quota.quota / 1024 / 1024).toFixed(0)} MB quota</span>}{storageWarning && <b>Not enough estimated browser storage.</b>}</div>
    <div className="campaign-actions"><button onClick={() => void start()} disabled={active?.status === 'RUNNING' || storageWarning || !totalRuns}>START CAMPAIGN</button><button onClick={() => { paused.current = !paused.current; setActive((current) => current ? { ...current, status: paused.current ? 'PAUSED' : 'RUNNING' } : current); }}>{active?.status === 'PAUSED' ? 'RESUME' : 'PAUSE'}</button><button onClick={() => { cancelled.current = true; }}>CANCEL</button></div><p>{message}</p></div>
    <div className="campaign-progress"><span className="experiments-kicker">CAMPAIGN PROGRESS</span>{active && <div className="progress-card"><strong>{active.name}</strong><span>{active.status}</span><progress max={active.totalRuns} value={processed} /><b>{processed} / {active.totalRuns}</b><span>{active.completedRuns} completed · {active.failedRuns} failed</span><button onClick={() => exportCampaign(active)}>EXPORT CAMPAIGN JSON</button></div>}<h3>Saved Campaigns</h3>{campaigns.map((campaign) => <div className="saved-campaign" key={campaign.id}><strong>{campaign.name}</strong><span>{campaign.status} · {campaign.completedRuns} completed · {campaign.failedRuns} failed</span><button onClick={() => exportCampaign(campaign)}>EXPORT JSON</button></div>)}</div></section>;
}
