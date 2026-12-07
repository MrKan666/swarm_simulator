import { useCallback, useEffect, useState } from 'react';
import { DEFAULT_PARAMETERS } from '../../types/simulation';
import { BUILT_IN_MAPS } from '../maps/builtInMaps';
import { loadUserMaps } from '../maps/mapStorage';
import type { ExperimentMap } from '../maps/mapTypes';
import type { ExperimentConfig, MetricCategory } from '../types/experiment';
import { ExperimentResults } from './ExperimentResults';
import { ExperimentRunner } from './ExperimentRunner';
import { CampaignPanel } from './CampaignPanel';
import { ExperimentSetup } from './ExperimentSetup';
import { MapBuilder } from './MapBuilder';

type Tab = 'builder' | 'setup' | 'runner' | 'campaigns' | 'results';

const CONFIG_STORAGE_KEY = 'self-organizing-swarm.experiment-config.v1';
const DEFAULT_METRICS: MetricCategory[] = ['TASK', 'FLOW', 'SPEED', 'DISTANCE', 'DENSITY', 'COLLISIONS', 'COLLECTIVE_BEHAVIOR', 'CONNECTIVITY', 'SENSING'];

function defaultExperimentConfig(): ExperimentConfig {
  const map = BUILT_IN_MAPS[0];
  return {
    id: `experiment-${crypto.randomUUID()}`,
    name: `${map.name} — Waypoint Flocking`,
    mapId: map.id,
    mapSnapshot: structuredClone(map),
    algorithm: 'BOIDS',
    seed: DEFAULT_PARAMETERS.seed,
    droneCount: DEFAULT_PARAMETERS.droneCount,
    durationLimit: 300,
    parameters: {
      maxSpeed: DEFAULT_PARAMETERS.maxSpeed,
      maxAcceleration: DEFAULT_PARAMETERS.maxAcceleration,
      sensingRange: 5,
      communicationRange: DEFAULT_PARAMETERS.communicationRange,
      separationDistance: DEFAULT_PARAMETERS.separationDistance,
      obstacleClearance: 1,
      collisionDistance: DEFAULT_PARAMETERS.collisionDistance,
      separationWeight: 1,
      alignmentWeight: DEFAULT_PARAMETERS.alignment.weight,
      cohesionWeight: DEFAULT_PARAMETERS.cohesion.weight,
    },
    sharedCommand: 1,
    humanAccelerationScale: 1.2,
    spawnWarmupDuration: 0.8,
    responseLag: { enabled: false, nominalLag: 0, affectedFraction: 0, degradedLag: 0, changeTime: 0 },
    mission: { goalZoneId: map.goalZones[0]?.id ?? '', phaseZones: {} },
    controlMode: 'AUTONOMOUS',
    goalCompletionTarget: 100,
    metricsSamplingHz: 10,
    selectedMetrics: DEFAULT_METRICS,
    retainRawTimeSeries: true,
  };
}

function loadExperimentConfig(): ExperimentConfig {
  try {
    const value = localStorage.getItem(CONFIG_STORAGE_KEY);
    if (value) {
      const parsed = JSON.parse(value) as ExperimentConfig;
      if (parsed?.mapSnapshot && parsed?.parameters && parsed?.mission) return parsed;
    }
  } catch {
    // A malformed or unavailable localStorage entry must not block Campaigns.
  }
  return defaultExperimentConfig();
}

export function ExperimentsPage() {
  const [tab, setTab] = useState<Tab>('builder'); const [userMaps, setUserMaps] = useState<ExperimentMap[]>([]);
  const [config, setConfig] = useState<ExperimentConfig>(() => loadExperimentConfig());
  const [resultsRevision, setResultsRevision] = useState(0);
  useEffect(() => { void loadUserMaps().then(setUserMaps); }, []);
  useEffect(() => {
    try { localStorage.setItem(CONFIG_STORAGE_KEY, JSON.stringify(config)); } catch { /* Browser storage can be unavailable. */ }
  }, [config]);
  const resultSaved = useCallback(() => setResultsRevision((value) => value + 1), []);
  return <main className="experiments-page">
    <header className="experiments-header"><div><span className="experiments-kicker">REPRODUCIBLE RESEARCH WORKSPACE</span><h1>Experiments</h1></div><nav>{([['builder', 'MAP BUILDER'], ['setup', 'EXPERIMENT SETUP'], ['runner', 'RUNNER'], ['campaigns', 'CAMPAIGNS'], ['results', 'RESULTS']] as Array<[Tab, string]>).map(([id, label]) => <button key={id} className={tab === id ? 'active' : ''} onClick={() => setTab(id)}>{label}</button>)}</nav></header>
    <div className="experiments-content">{tab === 'builder' ? <MapBuilder onMapsChanged={setUserMaps} /> : tab === 'setup' ? <ExperimentSetup maps={[...BUILT_IN_MAPS, ...userMaps]} initialConfig={config} onConfigChange={setConfig} /> : tab === 'runner' ? <ExperimentRunner config={config} onSaved={resultSaved} /> : tab === 'campaigns' ? <CampaignPanel baseConfig={config} maps={[...BUILT_IN_MAPS, ...userMaps]} onRunSaved={resultSaved} /> : <ExperimentResults key={resultsRevision} />}</div>
  </main>;
}
