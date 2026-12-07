import { useCallback, useEffect, useRef, useState } from 'react';
import { ExperimentEngine, EXPERIMENT_FIXED_DT } from '../engine/ExperimentEngine';
import { experimentConfigHash, stableHash } from '../engine/hash';
import { createInitialState } from '../engine/initialState';
import { saveExperimentRun, saveRunRecording } from '../storage/runStorage';
import type { ExperimentConfig, ExperimentLiveMetrics, StoredExperimentRun } from '../types/experiment';
import { orderedWaypoints } from '../maps/mapTypes';
import { checkpointLine } from '../route/checkpointGeometry';
import { DRONE_BODY_RADIUS } from '../../types/simulation';

interface RunnerView {
  sensingRange: boolean;
  localLinks: boolean;
  linkDistances: boolean;
  velocityVectors: boolean;
  meterGrid: boolean;
  checkpoints: boolean;
  collisions: boolean;
}

type WakeStatus = 'INACTIVE' | 'ACTIVE' | 'UNAVAILABLE' | 'LOST';
type WakeLockSentinelLike = { released: boolean; release: () => Promise<void>; addEventListener: (type: 'release', listener: () => void) => void };

const format = (value: number, digits = 2) => Number.isFinite(value) ? value.toFixed(digits) : '—';
const mapViewport = (canvasWidth: number, canvasHeight: number, worldWidth: number, worldHeight: number) => {
  const scale = Math.min(canvasWidth / worldWidth, canvasHeight / worldHeight);
  const width = worldWidth * scale;
  const height = worldHeight * scale;
  return { scale, width, height, offsetX: (canvasWidth - width) / 2, offsetY: (canvasHeight - height) / 2 };
};

export function ExperimentRunner({ config, onSaved }: { config: ExperimentConfig | null; onSaved?: () => void }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const engineRef = useRef<ExperimentEngine | null>(null);
  const frameRef = useRef(0);
  const wakeRef = useRef<WakeLockSentinelLike | null>(null);
  const savedRef = useRef(false);
  const wallStartRef = useRef(0);
  const savedRunIdRef = useRef<string | null>(null);
  const [, setRevision] = useState(0);
  const [generation, setGeneration] = useState(0);
  const [speed, setSpeed] = useState(1);
  const [record, setRecord] = useState(false);
  const [recordingUrl, setRecordingUrl] = useState<string | null>(null);
  const [wakeStatus, setWakeStatus] = useState<WakeStatus>('INACTIVE');
  const [message, setMessage] = useState('Ready.');
  const [debugSteering, setDebugSteering] = useState(false);
  const [selectedDroneId, setSelectedDroneId] = useState<number | null>(null);
  const [view, setView] = useState<RunnerView>({ sensingRange: false, localLinks: true, linkDistances: false, velocityVectors: true, meterGrid: true, checkpoints: true, collisions: true });

  const reset = useCallback(() => {
    if (!config) return;
    cancelAnimationFrame(frameRef.current);
    engineRef.current = new ExperimentEngine(config, createInitialState(config));
    savedRef.current = false;
    wallStartRef.current = 0;
    savedRunIdRef.current = null;
    setMessage('Ready.');
    setRevision((value) => value + 1);
    setGeneration((value) => value + 1);
  }, [config]);

  useEffect(() => { reset(); return () => cancelAnimationFrame(frameRef.current); }, [reset]);

  const requestWakeLock = async () => {
    const wakeLock = (navigator as Navigator & { wakeLock?: { request: (type: 'screen') => Promise<WakeLockSentinelLike> } }).wakeLock;
    if (!wakeLock) { setWakeStatus('UNAVAILABLE'); return; }
    try { wakeRef.current = await wakeLock.request('screen'); setWakeStatus('ACTIVE'); wakeRef.current.addEventListener('release', () => setWakeStatus('LOST')); } catch { setWakeStatus('UNAVAILABLE'); }
  };
  const releaseWakeLock = async () => { await wakeRef.current?.release().catch(() => undefined); wakeRef.current = null; setWakeStatus('INACTIVE'); };

  const persist = useCallback(async (engine: ExperimentEngine) => {
    if (savedRef.current || !config) return;
    savedRef.current = true;
    const runId = `run-${crypto.randomUUID()}`;
    savedRunIdRef.current = runId;
    const result = engine.createResult();
    const run: StoredExperimentRun = { id: runId, config: structuredClone(config), initialState: structuredClone(engine.initialState), status: result.status, result, liveSummary: engine.getLiveMetrics(), provenance: { schemaVersion: 3, appVersion: '0.1.0', algorithmVersion: 'waypoint-flocking-6-factorial-campaigns', generatorVersion: engine.initialState.generatorVersion, mapHash: await stableHash(config.mapSnapshot), configHash: await experimentConfigHash(config), createdAt: new Date().toISOString(), fixedTimeStep: EXPERIMENT_FIXED_DT, metricsSamplingHz: config.metricsSamplingHz, userAgent: navigator.userAgent, wallClockDuration: wallStartRef.current ? (performance.now() - wallStartRef.current) / 1000 : 0, finishReason: result.status, warnings: [] } };
    await saveExperimentRun(run); setMessage(`Result saved: ${run.id}`); onSaved?.();
  }, [config, onSaved]);

  useEffect(() => {
    const engine = engineRef.current; const canvas = canvasRef.current; if (!engine || !canvas) return;
    let previous = performance.now(); let accumulator = 0; let lastUi = 0; let recorder: MediaRecorder | null = null; const chunks: Blob[] = [];
    if (engine.status === 'RUNNING' && record && 'MediaRecorder' in window) { const stream = canvas.captureStream(30); recorder = new MediaRecorder(stream, { mimeType: MediaRecorder.isTypeSupported('video/webm;codecs=vp9') ? 'video/webm;codecs=vp9' : 'video/webm', videoBitsPerSecond: 2_000_000 }); recorder.ondataavailable = (event) => { if (event.data.size) chunks.push(event.data); }; recorder.onstop = () => { const blob = new Blob(chunks, { type: 'video/webm' }); if (recordingUrl) URL.revokeObjectURL(recordingUrl); setRecordingUrl(URL.createObjectURL(blob)); const runId = savedRunIdRef.current; if (runId) void saveRunRecording(runId, blob).then(() => setMessage(`Result and recording saved: ${runId}`)).catch((error: Error) => setMessage(error.message)); }; recorder.start(); }
    const loop = (now: number) => { const elapsed = Math.min(0.25, (now - previous) / 1000); previous = now; if (engine.status === 'RUNNING') { accumulator += elapsed * speed; while (accumulator >= EXPERIMENT_FIXED_DT && engine.status === 'RUNNING') { engine.step(); accumulator -= EXPERIMENT_FIXED_DT; } } drawRunner(canvas, engine, debugSteering, selectedDroneId, view); if (now - lastUi > 100) { lastUi = now; setRevision((value) => value + 1); } if (['COMPLETED', 'TIMEOUT', 'STOPPED', 'FAILED'].includes(engine.status)) { recorder?.stop(); void releaseWakeLock(); void persist(engine); return; } frameRef.current = requestAnimationFrame(loop); };
    frameRef.current = requestAnimationFrame(loop);
    return () => { cancelAnimationFrame(frameRef.current); if (recorder?.state === 'recording') recorder.stop(); };
  }, [speed, record, persist, recordingUrl, generation, debugSteering, selectedDroneId, view]);

  const engine = engineRef.current; const metrics: ExperimentLiveMetrics | null = engine?.getLiveMetrics() ?? null;
  const start = () => { if (!engine) return; if (!wallStartRef.current) wallStartRef.current = performance.now(); engine.start(); void requestWakeLock(); setMessage('Experiment running.'); setRevision((value) => value + 1); setGeneration((value) => value + 1); };
  const pause = () => { engine?.pause(); setMessage('Paused.'); void releaseWakeLock(); setRevision((value) => value + 1); };
  const stop = () => { engine?.stop(); setRevision((value) => value + 1); };
  const selectDebugDrone = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (!engine || !debugSteering) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const world = config!.mapSnapshot.world;
    const viewport = mapViewport(rect.width, rect.height, world.width, world.height);
    const canvasX = event.clientX - rect.left; const canvasY = event.clientY - rect.top;
    if (canvasX < viewport.offsetX || canvasX > viewport.offsetX + viewport.width || canvasY < viewport.offsetY || canvasY > viewport.offsetY + viewport.height) return;
    const point = { x: (canvasX - viewport.offsetX) / viewport.scale, y: world.height - (canvasY - viewport.offsetY) / viewport.scale };
    const nearest = engine.drones.reduce<{ id: number; distance: number } | null>((best, drone) => { const gap = Math.hypot(drone.position.x - point.x, drone.position.y - point.y); return !best || gap < best.distance ? { id: drone.id, distance: gap } : best; }, null);
    if (nearest && nearest.distance <= 2) setSelectedDroneId(nearest.id);
  };

  if (!config || !engine || !metrics) return <section className="experiment-placeholder"><h2>Configure an experiment first.</h2><p>Open Experiment Setup and choose a valid map and mission.</p></section>;
  const selectedDebug = selectedDroneId === null ? null : engine.drones[selectedDroneId]?.controlDebug;
  const debugMagnitude = (vector?: { x: number; y: number }) => vector ? Math.hypot(vector.x, vector.y) : 0;
  const collisionThreshold = 0.44 + config.parameters.collisionDistance;
  const realCollisionThreshold = 0.44;
  const separationAuthority = Math.min(config.parameters.maxAcceleration, config.parameters.separationWeight);
  const separationStoppingDistance = config.parameters.maxSpeed ** 2 / (2 * Math.max(1e-6, separationAuthority));
  const toggle = (key: keyof RunnerView) => setView((current) => ({ ...current, [key]: !current[key] }));
  return <section className="runner-page">
    <div className="runner-toolbar">
      <button onClick={start} disabled={engine.status === 'RUNNING' || ['COMPLETED', 'TIMEOUT', 'STOPPED', 'FAILED'].includes(engine.status)}>{engine.status === 'PAUSED' ? 'RESUME' : 'START'}</button>
      <button onClick={pause} disabled={engine.status !== 'RUNNING'}>PAUSE</button><button onClick={stop} disabled={!['RUNNING', 'PAUSED'].includes(engine.status)}>STOP</button><button onClick={reset}>RESET</button>
      <label>Speed<select value={speed} onChange={(event) => setSpeed(Number(event.target.value))}><option value="1">1×</option><option value="2">2×</option><option value="5">5×</option><option value="20">20×</option></select></label>
      <label><input type="checkbox" checked={record} disabled={engine.status !== 'READY'} onChange={(event) => setRecord(event.target.checked)} /> Record WebM</label>
      <label><input type="checkbox" checked={debugSteering} onChange={(event) => { setDebugSteering(event.target.checked); if (!event.target.checked) setSelectedDroneId(null); }} /> Debug</label>
      <span className={`wake-status ${wakeStatus.toLowerCase()}`}>WAKE LOCK {wakeStatus}</span>{recordingUrl && <a href={recordingUrl} download={`${config.id}.webm`}>DOWNLOAD RECORDING</a>}
    </div>
    <div className="runner-toolbar runner-view-controls">{([['sensingRange', 'Sensing'], ['localLinks', 'Links'], ['linkDistances', 'Distances'], ['velocityVectors', 'Velocity'], ['meterGrid', '1 m grid'], ['checkpoints', 'Checkpoints'], ['collisions', 'Collisions']] as Array<[keyof RunnerView, string]>).map(([key, label]) => <label key={key}><input type="checkbox" checked={view[key]} onChange={() => toggle(key)} /> {label}</label>)}</div>
    <div className="runner-main"><div className="runner-canvas-wrap"><canvas ref={canvasRef} onPointerDown={selectDebugDrone} aria-label="Experiment runner canvas" /><div className="runner-badge">{engine.status} · {metrics.phase} · {format(metrics.simulationTime, 1)} s</div></div>
      <aside className="runner-metrics"><h3>LIVE METRICS</h3>{[['Goal', `${metrics.reachedGoal}/${config.droneCount} (${format(metrics.goalCompletionPercent, 1)}%)`], ['Route progress', `${format(metrics.meanProgress * 100, 1)}%`], ['Command current / previous', `${metrics.sharedCommand.toFixed(1)} / ${metrics.previousCommand.toFixed(1)}`], ['Avg acceleration', `${format(metrics.averageAcceleration)} m/s²`], ['Peak acceleration', `${format(metrics.peakAcceleration)} m/s²`], ['Avg cohesion request', `${format(metrics.averageCohesionRequest)} m/s²`], ['Cohesion active', `${metrics.activeCohesionDrones}/${config.droneCount}`], ['Avg speed', `${format(metrics.averageSwarmSpeed)} m/s`], ['Speed variance', `${format(metrics.speedVariance)} m²/s²`], ['Longitudinal speed', `${format(metrics.meanLongitudinalSpeed)} m/s`], ['Max observed', `${format(metrics.maximumObservedSpeed)} m/s`], ['Longitudinal spread', `${format(metrics.longitudinalSpread)} m`], ['Lateral spread', `${format(metrics.lateralSpread)} m`], ['Crowding (≤ 3D)', format(metrics.crowding)], ['Fragmentation', format(metrics.fragmentation, 3)], ['Min distance', `${format(metrics.minimumInterDroneDistance)} m`], ['Avg pairwise', `${format(metrics.averagePairwiseDistance)} m`], ['Avg nearest', `${format(metrics.averageNearestNeighborDistance)} m`], ['Normalized avg speed', format(metrics.normalizedAverageSpeed, 3)], ['Normalized speed variance', format(metrics.normalizedSpeedVariance, 3)], ['Normalized longitudinal speed', format(metrics.normalizedMeanLongitudinalSpeed, 3)], ['Min distance / body D', format(metrics.normalizedMinimumInterDroneDistance, 2)], ['Avg nearest / body D', format(metrics.normalizedAverageNearestNeighborDistance, 2)], ['Longitudinal spread / body D', format(metrics.normalizedLongitudinalSpread, 2)], ['Lateral spread / body D', format(metrics.normalizedLateralSpread, 2)], ['Alignment', format(metrics.alignment, 3)], ['Components', String(metrics.connectedComponents)], ['Isolated drones', String(metrics.isolatedDrones)], ['Largest component', `${format(metrics.largestComponentPercent, 1)}%`], ['Collision-distance events', String(metrics.collisions)], ['Real collisions', String(metrics.realCollisions)], ['Wall-contact events', String(metrics.wallCollisions)], ['Active collision-distance pairs', String(metrics.activeDroneContacts)], ['Active real contacts', String(metrics.activeRealContacts)], ['Active wall contacts', String(metrics.activeWallContacts)], ['Separation events', String(metrics.separationViolations)], ['Active separation pairs', String(metrics.activeSeparationViolations)]].map(([label, value]) => <div key={label}><span>{label}</span><strong>{value}</strong></div>)}
      <div className="collision-explanation"><strong>COLLISION LEVELS</strong><p>Below {format(collisionThreshold)} m between centres, only the two involved drone bodies turn red and one collision-distance event is counted. A bright expanding flash is reserved for real body-to-body contact at {format(realCollisionThreshold)} m or less. Wall contacts are counted separately without a collision flash. Separation starts below {format(config.parameters.separationDistance)} m.</p><small>With separation authority {format(separationAuthority)} m/s², stopping from Max Speed requires about {format(separationStoppingDistance)} m. Each continuous threshold crossing is counted once until the pair separates and re-enters it.</small></div>
      {debugSteering && <><h3>DRONE DEBUG {selectedDroneId === null ? '— click drone' : `#${selectedDroneId}`}</h3>{selectedDebug && [['Speed', debugMagnitude(selectedDebug.velocity)], ['Acceleration', debugMagnitude(selectedDebug.finalAcceleration)], ['Navigation', debugMagnitude(selectedDebug.goalDrive)], ['Separation', debugMagnitude(selectedDebug.droneRepulsion)], ['Wall safety', debugMagnitude(selectedDebug.obstacleRepulsion)], ['Alignment', debugMagnitude(selectedDebug.alignment)], ['Cohesion', debugMagnitude(selectedDebug.cohesion)], ['Neighbors', selectedDebug.neighborCount], ['Nearest drone', selectedDebug.nearestDroneDistance], ['Nearest wall', selectedDebug.nearestObstacleDistance], ['Target distance', selectedDebug.distanceToGoal]].map(([label, value]) => <div key={label}><span>{label}</span><strong>{typeof value === 'number' ? format(value) : value}</strong></div>)}</>}</aside>
    </div><footer className="runner-message">{message}</footer>
  </section>;
}

function drawRunner(canvas: HTMLCanvasElement, engine: ExperimentEngine, debugSteering: boolean, selectedDroneId: number | null, view: RunnerView): void {
  const rect = canvas.getBoundingClientRect(); const dpr = Math.min(devicePixelRatio || 1, 2);
  canvas.width = Math.round(rect.width * dpr); canvas.height = Math.round(rect.height * dpr);
  const context = canvas.getContext('2d')!; context.setTransform(dpr, 0, 0, dpr, 0, 0);
  context.fillStyle = '#050a10'; context.fillRect(0, 0, rect.width, rect.height);
  const map = engine.config.mapSnapshot;
  const viewport = mapViewport(rect.width, rect.height, map.world.width, map.world.height);
  const { scale, offsetX, offsetY } = viewport;
  const point = (value: { x: number; y: number }) => ({ x: offsetX + value.x * scale, y: offsetY + (map.world.height - value.y) * scale });
  const box = (zone: { x: number; y: number; width: number; height: number }) => ({ x: offsetX + zone.x * scale, y: offsetY + (map.world.height - zone.y - zone.height) * scale, w: zone.width * scale, h: zone.height * scale });
  context.strokeStyle = '#263d4b'; context.lineWidth = 1;
  context.strokeRect(offsetX, offsetY, viewport.width, viewport.height);
  for (const zone of map.measurementZones) {
    const b = box(zone); context.fillStyle = '#ffcf5a18'; context.fillRect(b.x, b.y, b.w, b.h);
    if (view.meterGrid) { context.strokeStyle = '#7d93a01f'; context.lineWidth = 1; for (let x = Math.ceil(zone.x); x <= zone.x + zone.width; x += 1) { const a = point({ x, y: zone.y }); const z = point({ x, y: zone.y + zone.height }); context.beginPath(); context.moveTo(a.x, a.y); context.lineTo(z.x, z.y); context.stroke(); } for (let y = Math.ceil(zone.y); y <= zone.y + zone.height; y += 1) { const a = point({ x: zone.x, y }); const z = point({ x: zone.x + zone.width, y }); context.beginPath(); context.moveTo(a.x, a.y); context.lineTo(z.x, z.y); context.stroke(); } }
    context.strokeStyle = '#ffcf5a66'; context.strokeRect(b.x, b.y, b.w, b.h);
  }
  for (const zone of map.spawnZones) { const b = box(zone); context.fillStyle = '#55e2a330'; context.fillRect(b.x, b.y, b.w, b.h); }
  for (const zone of map.goalZones) { const b = box(zone); context.fillStyle = '#59dcff30'; context.fillRect(b.x, b.y, b.w, b.h); context.strokeStyle = '#59dcff'; context.strokeRect(b.x, b.y, b.w, b.h); }
  for (const obstacle of map.obstacles) { const b = box(obstacle); context.fillStyle = '#8da0ab'; context.fillRect(b.x, b.y, b.w, b.h); }
  if (view.checkpoints) {
    const waypoints = orderedWaypoints(map); const spawn = map.spawnZones[0]; const origin = spawn ? { x: spawn.x + spawn.width / 2, y: spawn.y + spawn.height / 2 } : { x: 0, y: 0 };
    context.strokeStyle = '#ff70d2'; context.fillStyle = '#ff70d2'; context.setLineDash([7, 5]); context.beginPath(); let previous = point(origin); context.moveTo(previous.x, previous.y); for (const waypoint of waypoints) { previous = point(waypoint); context.lineTo(previous.x, previous.y); } context.stroke(); context.setLineDash([]);
    waypoints.forEach((waypoint, index) => { const line = checkpointLine(waypoints, index, origin); if (line) { const a = point(line.start); const b = point(line.end); context.beginPath(); context.moveTo(a.x, a.y); context.lineTo(b.x, b.y); context.stroke(); } const p = point(waypoint); context.beginPath(); context.arc(p.x, p.y, 6, 0, Math.PI * 2); context.fill(); context.fillStyle = '#071018'; context.font = '9px ui-monospace'; context.textAlign = 'center'; context.fillText(String(index + 1), p.x, p.y + 3); context.fillStyle = '#ff70d2'; }); context.textAlign = 'left';
  }
  if (view.localLinks || view.linkDistances) {
    for (let i = 0; i < engine.drones.length; i += 1) for (let j = i + 1; j < engine.drones.length; j += 1) { const a = engine.drones[i]; const b = engine.drones[j]; const gap = Math.hypot(a.position.x - b.position.x, a.position.y - b.position.y); if (gap > engine.config.parameters.sensingRange) continue; const pa = point(a.position); const pb = point(b.position); if (view.localLinks) { context.strokeStyle = '#59dcff35'; context.lineWidth = 1; context.beginPath(); context.moveTo(pa.x, pa.y); context.lineTo(pb.x, pb.y); context.stroke(); } if (view.linkDistances) { context.fillStyle = '#b9d5e5'; context.font = '9px ui-monospace'; context.fillText(`${gap.toFixed(1)} m`, (pa.x + pb.x) / 2, (pa.y + pb.y) / 2); } }
  }
  const collisionVisuals = engine.getCollisionVisualState();
  if (view.collisions) for (const flash of collisionVisuals.flashes.filter((item) => item.kind === 'DRONE')) {
    const progress = Math.max(0, Math.min(1, (engine.simulationTime - flash.startedAt) / Math.max(1e-6, flash.expiresAt - flash.startedAt)));
    const p = point(flash.position); context.fillStyle = `rgba(255, 245, 150, ${(1 - progress) * 0.45})`; context.strokeStyle = `rgba(255, 235, 90, ${1 - progress})`; context.lineWidth = 3;
    context.beginPath(); context.arc(p.x, p.y, (0.15 + progress * 0.55) * scale, 0, Math.PI * 2); context.fill();
    context.beginPath(); context.arc(p.x, p.y, (0.35 + progress * 1.2) * scale, 0, Math.PI * 2); context.stroke();
  }
  for (const drone of engine.drones) {
    const p = point(drone.position);
    if (view.sensingRange) { context.strokeStyle = '#55e2a326'; context.beginPath(); context.arc(p.x, p.y, engine.config.parameters.sensingRange * scale, 0, Math.PI * 2); context.stroke(); }
    if (view.velocityVectors) { const end = { x: p.x + drone.velocity.x * scale * 2, y: p.y - drone.velocity.y * scale * 2 }; const angle = Math.atan2(end.y - p.y, end.x - p.x); context.strokeStyle = '#b8f2ff'; context.beginPath(); context.moveTo(p.x, p.y); context.lineTo(end.x, end.y); context.lineTo(end.x - 5 * Math.cos(angle - Math.PI / 6), end.y - 5 * Math.sin(angle - Math.PI / 6)); context.moveTo(end.x, end.y); context.lineTo(end.x - 5 * Math.cos(angle + Math.PI / 6), end.y - 5 * Math.sin(angle + Math.PI / 6)); context.stroke(); }
    const activeDroneContact = view.collisions && collisionVisuals.activeDroneIds.has(drone.id);
    const activeWallContact = view.collisions && collisionVisuals.activeWallDroneIds.has(drone.id);
    const bodyRadius = DRONE_BODY_RADIUS * scale;
    context.beginPath(); context.arc(p.x, p.y, bodyRadius, 0, Math.PI * 2); context.fillStyle = activeDroneContact || activeWallContact ? '#ff4856' : drone.id === selectedDroneId ? '#ffffff' : '#59dcff'; context.fill();
    if (activeWallContact) { context.strokeStyle = '#ffb454'; context.lineWidth = 2; context.beginPath(); context.arc(p.x, p.y, bodyRadius + 3, 0, Math.PI * 2); context.stroke(); }
  }
  if (debugSteering && selectedDroneId !== null) { const drone = engine.drones[selectedDroneId]; const debug = drone?.controlDebug; if (drone && debug) { const colors: Array<[keyof typeof debug, string]> = [['goalDrive', '#ffe66d'], ['droneRepulsion', '#ff6b6b'], ['obstacleRepulsion', '#c56cf0'], ['alignment', '#54a0ff'], ['cohesion', '#1dd1a1'], ['finalAcceleration', '#ffffff']]; const origin = point(drone.position); for (const [key, color] of colors) { const vector = debug[key]; if (!vector || typeof vector !== 'object' || !('x' in vector)) continue; context.strokeStyle = color; context.lineWidth = key === 'finalAcceleration' ? 3 : 2; context.beginPath(); context.moveTo(origin.x, origin.y); context.lineTo(origin.x + vector.x * scale * 3, origin.y - vector.y * scale * 3); context.stroke(); } } }
}
