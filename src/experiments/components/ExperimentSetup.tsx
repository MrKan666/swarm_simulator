import { useEffect, useMemo, useRef, useState } from 'react';
import { DEFAULT_PARAMETERS } from '../../types/simulation';
import type { ExperimentMap } from '../maps/mapTypes';
import type { ExperimentConfig, MetricCategory, PhaseZoneAssignment, SharedCommand } from '../types/experiment';
import { MapPreview } from './MapPreview';

const initialParameters: ExperimentConfig['parameters'] = {
  maxSpeed: DEFAULT_PARAMETERS.maxSpeed, maxAcceleration: DEFAULT_PARAMETERS.maxAcceleration,
  sensingRange: 5, communicationRange: DEFAULT_PARAMETERS.communicationRange,
  separationDistance: DEFAULT_PARAMETERS.separationDistance, obstacleClearance: 1,
  collisionDistance: DEFAULT_PARAMETERS.collisionDistance, separationWeight: 1,
  alignmentWeight: DEFAULT_PARAMETERS.alignment.weight, cohesionWeight: DEFAULT_PARAMETERS.cohesion.weight,
};
const METRIC_CATEGORIES: MetricCategory[] = ['TASK', 'FLOW', 'SPEED', 'DISTANCE', 'DENSITY', 'COLLISIONS', 'COLLECTIVE_BEHAVIOR', 'CONNECTIVITY', 'SENSING'];
const labelFor = (key: string) => key.replace(/[A-Z]/g, (match) => ` ${match}`).replace(/^./, (match) => match.toUpperCase());

function suggestedPhaseZones(map: ExperimentMap): PhaseZoneAssignment {
  const named = (part: string) => map.measurementZones.find((zone) => zone.name?.toLowerCase().includes(part))?.id;
  const transit = named('bottleneck transit') ?? named('bottleneck');
  return { approachZoneId: named('approach') ?? named('pre-bottleneck'), entryZoneId: named('entry') ?? transit, transitZoneId: transit, reformationZoneId: named('post-bottleneck') ?? named('reformation') };
}

export function ExperimentSetup({ maps, initialConfig, onConfigChange }: { maps: ExperimentMap[]; initialConfig?: ExperimentConfig | null; onConfigChange?: (config: ExperimentConfig) => void }) {
  const [experimentId] = useState(() => initialConfig?.id ?? `experiment-${crypto.randomUUID()}`);
  const [mapId, setMapId] = useState(initialConfig?.mapId ?? maps[0]?.id ?? '');
  const [droneCount, setDroneCount] = useState(initialConfig?.droneCount ?? DEFAULT_PARAMETERS.droneCount);
  const [seed, setSeed] = useState(initialConfig?.seed ?? DEFAULT_PARAMETERS.seed);
  const [durationLimit, setDurationLimit] = useState(initialConfig?.durationLimit ?? 300);
  const [goalCompletionTarget, setGoalCompletionTarget] = useState(initialConfig?.goalCompletionTarget ?? 100);
  const [noProgressTimeout, setNoProgressTimeout] = useState(initialConfig?.noProgressTimeout ?? 0);
  const [selectedMetrics, setSelectedMetrics] = useState<MetricCategory[]>(() => structuredClone(initialConfig?.selectedMetrics ?? METRIC_CATEGORIES));
  const [retainRawTimeSeries, setRetainRawTimeSeries] = useState(initialConfig?.retainRawTimeSeries ?? true);
  const [parameters, setParameters] = useState<ExperimentConfig['parameters']>(() => ({ ...initialParameters, ...structuredClone(initialConfig?.parameters ?? {}) }));
  const [navigationAcceleration, setNavigationAcceleration] = useState(initialConfig?.humanAccelerationScale ?? 1.2);
  const [spawnWarmupDuration, setSpawnWarmupDuration] = useState(initialConfig?.spawnWarmupDuration ?? 0.8);
  const [sharedCommand, setSharedCommand] = useState<SharedCommand>(initialConfig?.sharedCommand ?? 1);
  const [nominalResponseLag, setNominalResponseLag] = useState(initialConfig?.responseLag?.nominalLag ?? 0);
  const selected = maps.find((map) => map.id === mapId) ?? maps[0];
  const [goalZoneId, setGoalZoneId] = useState(initialConfig?.mission.goalZoneId ?? selected?.goalZones[0]?.id ?? '');
  const [phaseZones, setPhaseZones] = useState<PhaseZoneAssignment>(() => structuredClone(initialConfig?.mission.phaseZones ?? (selected ? suggestedPhaseZones(selected) : {})));
  const previousMapId = useRef(selected?.id ?? mapId);
  const responseLagTemplate = useRef(structuredClone(initialConfig?.responseLag ?? { enabled: false, nominalLag: 0, affectedFraction: 0, degradedLag: 0, changeTime: 0 }));

  useEffect(() => {
    if (!selected || previousMapId.current === selected.id) return;
    previousMapId.current = selected.id; setGoalZoneId(selected.goalZones[0]?.id ?? ''); setPhaseZones(suggestedPhaseZones(selected));
  }, [selected]);

  const config = useMemo<ExperimentConfig | null>(() => selected ? ({
    id: experimentId, name: `${selected.name} — Waypoint Flocking`, mapId: selected.id,
    mapSnapshot: structuredClone(selected), algorithm: 'BOIDS', seed, droneCount, durationLimit,
    parameters: structuredClone(parameters), sharedCommand, humanAccelerationScale: navigationAcceleration,
    spawnWarmupDuration, responseLag: { ...responseLagTemplate.current, enabled: nominalResponseLag > 0, nominalLag: nominalResponseLag },
    mission: { goalZoneId, phaseZones: structuredClone(phaseZones) }, controlMode: 'AUTONOMOUS', goalCompletionTarget,
    ...(noProgressTimeout > 0 ? { noProgressTimeout } : {}), metricsSamplingHz: 10, selectedMetrics, retainRawTimeSeries,
  }) : null, [experimentId, selected, seed, droneCount, durationLimit, parameters, sharedCommand, navigationAcceleration, spawnWarmupDuration, nominalResponseLag, goalZoneId, phaseZones, goalCompletionTarget, noProgressTimeout, selectedMetrics, retainRawTimeSeries]);

  useEffect(() => { if (config) onConfigChange?.(config); }, [config, onConfigChange]);
  if (!selected || !config) return <section className="experiment-placeholder"><h2>No maps available.</h2></section>;
  const updateParameter = (key: keyof ExperimentConfig['parameters'], value: number) => setParameters((current) => ({ ...current, [key]: value }));

  return <section className="experiment-setup">
    <div className="research-question"><span className="experiments-kicker">MODEL</span><p>Decentralized 2D waypoint flocking: every drone combines separation, alignment and cohesion with local wall avoidance and individual checkpoint progress.</p></div>
    <div className="setup-card"><span className="experiments-kicker">SELECTED MAP</span><select value={selected.id} onChange={(event) => setMapId(event.target.value)}>{maps.map((map) => <option key={map.id} value={map.id}>{map.name}</option>)}</select><MapPreview map={selected} /><strong>{selected.name}</strong><small>{selected.world.width} × {selected.world.height} m · {selected.route?.waypoints.length ?? 0} checkpoints</small></div>
    <div className="setup-card"><span className="experiments-kicker">ACTIVE RULES</span><p>Wall safety and separation have priority. The remaining acceleration combines route navigation + alignment + cohesion as one local command, so no rule is silently discarded by the acceleration limit. Velocity is then limited by Max Speed.</p><p>Every drone independently crosses the ordered finite checkpoint lines, then enters the destination area.</p><small>No central planner, human-control mode, predictive drone algorithm or hidden connectivity controller is active.</small></div>
    <div className="setup-card setup-mission"><span className="experiments-kicker">DESTINATION</span><label>Goal Zone<select value={goalZoneId} onChange={(event) => setGoalZoneId(event.target.value)}>{selected.goalZones.map((zone) => <option key={zone.id} value={zone.id}>{zone.name ?? zone.id}</option>)}</select></label><small>Arriving drones continue into the destination and occupy separated parking slots from the far edge backward, keeping the entrance clear for the rest of the swarm.</small></div>
    <div className="setup-card setup-parameters"><span className="experiments-kicker">EXPERIMENT PARAMETERS</span><label>Drone Count<input type="number" min="1" value={droneCount} onChange={(event) => setDroneCount(Number(event.target.value))} /></label><label>Random Seed<input type="number" value={seed} onChange={(event) => setSeed(Number(event.target.value))} /></label><label>Duration Limit (s)<input type="number" min="1" value={durationLimit} onChange={(event) => setDurationLimit(Number(event.target.value))} /></label><label>Goal Completion Target (%)<input type="number" min="1" max="100" value={goalCompletionTarget} onChange={(event) => setGoalCompletionTarget(Number(event.target.value))} /></label><label>No-progress Timeout (0 = off)<input type="number" min="0" value={noProgressTimeout} onChange={(event) => setNoProgressTimeout(Number(event.target.value))} /></label>{Object.entries(parameters).map(([key, value]) => <label key={key}>{key === 'collisionDistance' ? 'Collision Distance (additional body gap)' : labelFor(key)}<input type="number" min={key === 'collisionDistance' ? 0 : undefined} step="0.1" value={value} onChange={(event) => updateParameter(key as keyof ExperimentConfig['parameters'], Number(event.target.value))} />{key === 'collisionDistance' && <small>Red/count threshold = 0.44 m body diameter + this value. Real contact remains fixed at 0.44 m.</small>}</label>)}</div>
    <div className="setup-card setup-parameters"><span className="experiments-kicker">NAVIGATION & RESPONSE</span><label>Shared Command<select value={sharedCommand} onChange={(event) => setSharedCommand(Number(event.target.value) as SharedCommand)}><option value="0.3">0.3</option><option value="0.6">0.6</option><option value="1">1.0</option></select><small>Scales only the forward goal-directed acceleration request.</small></label><label>Navigation Acceleration<input type="number" min="0" step="0.1" value={navigationAcceleration} onChange={(event) => setNavigationAcceleration(Number(event.target.value))} /></label><label>Spawn Warm-up (s)<input type="number" min="0" step="0.1" value={spawnWarmupDuration} onChange={(event) => setSpawnWarmupDuration(Number(event.target.value))} /></label><label>Nominal Response Lag τ (s)<input type="number" min="0" step="0.05" value={nominalResponseLag} onChange={(event) => setNominalResponseLag(Math.max(0, Number(event.target.value)))} /><small>First-order actuator lag. 0 keeps an instantaneous acceleration response.</small></label></div>
    <div className="setup-card metric-selection"><span className="experiments-kicker">METRICS TO SAVE</span>{METRIC_CATEGORIES.map((category) => <label key={category}><input type="checkbox" checked={selectedMetrics.includes(category)} onChange={(event) => setSelectedMetrics((current) => event.target.checked ? [...current, category] : current.filter((item) => item !== category))} />{category.replace(/_/g, ' ')}</label>)}<label><input type="checkbox" checked={retainRawTimeSeries} onChange={(event) => setRetainRawTimeSeries(event.target.checked)} />RAW TIME SERIES</label></div>
    <div className="setup-note">Settings remain unchanged when moving between Setup and Runner. The complete map and initial-state snapshots are stored with every run.</div>
  </section>;
}
