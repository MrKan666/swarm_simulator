import type { DroneState } from '../../simulation/Drone';
import { CIRCLE_RECTANGLE_EPSILON, circleRectangleGeometry } from '../../simulation/collision/circleRectangle';
import { computeLocalControl } from '../../simulation/control/localSwarmController';
import { integrateDrone } from '../../simulation/dynamics/integrateDrone';
import { buildCommunicationGraph, buildSensingGraph, findConnectedComponents } from '../../simulation/graph';
import { add, distance, divide, dot, limit, magnitude, multiply, normalize, subtract, zero } from '../../simulation/vector';
import { collisionCenterDistance, DRONE_BODY_DIAMETER, DRONE_BODY_RADIUS, type SimulationParameters, type Vector2 } from '../../types/simulation';
import type { MapRectangle, RouteWaypoint } from '../maps/mapTypes';
import { orderedWaypoints } from '../maps/mapTypes';
import { checkpointCrossing, checkpointLine, closestPointOnCheckpoint } from '../route/checkpointGeometry';
import { projectOnRoute } from '../route/routeGeometry';
import { experimentConfigCompatibilityFingerprint, stableCompatibilityFingerprint } from './hash';
import type {
  BottleneckPhase,
  DroneExperimentState,
  ExperimentConfig,
  ExperimentLiveMetrics,
  ExperimentResult,
  ExperimentSnapshotV1,
  ExperimentTimePoint,
  HumanInteractionMetrics,
  InitialStateSnapshot,
  SnapshotAccumulatorV1,
  SnapshotExperimentTimePointV1,
  SnapshotSteeringDebugComponentsV1,
  SharedCommand,
} from '../types/experiment';
import { zoneCenter } from './steering';

export const EXPERIMENT_FIXED_DT = 0.1;
const COLLISION_FLASH_DURATION = 0.8;

export interface CollisionFlash {
  kind: 'DRONE' | 'WALL';
  position: Vector2;
  startedAt: number;
  expiresAt: number;
}

interface Accumulator {
  samples: number;
  speedSum: number;
  alignmentSum: number;
  communicationDegreeSum: number;
  sensingDegreeSum: number;
  maxComponents: number;
  minLargestPercent: number;
  maxObservedSpeed: number;
  minAverageSpeed: number;
  minDistance: number;
  pairwiseSum: number;
  nearestSum: number;
  pairwiseSamples: number;
  nearestSamples: number;
  timeBelowSeparationDistance: number;
  timeBelowCollisionDistance: number;
}

const inside = (point: Vector2, zone?: MapRectangle) => Boolean(zone && point.x >= zone.x && point.x <= zone.x + zone.width && point.y >= zone.y && point.y <= zone.y + zone.height);
const emptyHuman = (): HumanInteractionMetrics => ({ interventionTime: 0, averageLeashDistance: 0, maxLeashDistance: 0, averageGuidanceForce: 0, peakGuidanceForce: 0, handleTravelDistance: 0 });
const finiteOrNull = (value: number): number | null => Number.isFinite(value) ? value : null;
const nullToNaN = (value: number | null): number => value === null ? Number.NaN : value;
const nullToInfinity = (value: number | null): number => value === null ? Number.POSITIVE_INFINITY : value;

function snapshotDebug(debug: DroneState['controlDebug']): SnapshotSteeringDebugComponentsV1 | undefined {
  if (!debug) return undefined;
  return {
    ...structuredClone(debug),
    nearestDroneDistance: finiteOrNull(debug.nearestDroneDistance),
    nearestObstacleDistance: finiteOrNull(debug.nearestObstacleDistance),
  };
}

function restoreDebug(debug?: SnapshotSteeringDebugComponentsV1): DroneState['controlDebug'] {
  if (!debug) return undefined;
  return {
    ...structuredClone(debug),
    nearestDroneDistance: nullToInfinity(debug.nearestDroneDistance),
    nearestObstacleDistance: nullToInfinity(debug.nearestObstacleDistance),
  };
}

function snapshotTimePoint(point: ExperimentTimePoint): SnapshotExperimentTimePointV1 {
  return {
    ...structuredClone(point),
    normalizedMinimumInterDroneDistance: finiteOrNull(point.normalizedMinimumInterDroneDistance),
    normalizedAverageNearestNeighborDistance: finiteOrNull(point.normalizedAverageNearestNeighborDistance),
    minimumInterDroneDistance: finiteOrNull(point.minimumInterDroneDistance),
    averagePairwiseDistance: finiteOrNull(point.averagePairwiseDistance),
    averageNearestNeighborDistance: finiteOrNull(point.averageNearestNeighborDistance),
  };
}

function restoreTimePoint(point: SnapshotExperimentTimePointV1): ExperimentTimePoint {
  return {
    ...structuredClone(point),
    normalizedMinimumInterDroneDistance: nullToNaN(point.normalizedMinimumInterDroneDistance),
    normalizedAverageNearestNeighborDistance: nullToNaN(point.normalizedAverageNearestNeighborDistance),
    minimumInterDroneDistance: nullToNaN(point.minimumInterDroneDistance),
    averagePairwiseDistance: nullToNaN(point.averagePairwiseDistance),
    averageNearestNeighborDistance: nullToNaN(point.averageNearestNeighborDistance),
  };
}

function snapshotAccumulator(accumulator: Accumulator): SnapshotAccumulatorV1 {
  return { ...accumulator, minAverageSpeed: finiteOrNull(accumulator.minAverageSpeed), minDistance: finiteOrNull(accumulator.minDistance) };
}

function restoreAccumulator(accumulator: SnapshotAccumulatorV1): Accumulator {
  return { ...accumulator, minAverageSpeed: nullToInfinity(accumulator.minAverageSpeed), minDistance: nullToInfinity(accumulator.minDistance) };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function requireFinite(value: unknown, label: string): asserts value is number {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(`Invalid experiment snapshot: ${label} must be a finite number.`);
}

function requireFiniteOrNull(value: unknown, label: string): void {
  if (value !== null) requireFinite(value, label);
}

function requireVector(value: unknown, label: string): asserts value is Vector2 {
  if (!isRecord(value)) throw new Error(`Invalid experiment snapshot: ${label} is missing.`);
  requireFinite(value.x, `${label}.x`);
  requireFinite(value.y, `${label}.y`);
}

function validateIdList(ids: unknown, droneCount: number, label: string): void {
  if (!Array.isArray(ids) || ids.some((id) => !Number.isInteger(id) || id < 0 || id >= droneCount) || new Set(ids).size !== ids.length) {
    throw new Error(`Invalid experiment snapshot: ${label} contains invalid or duplicated drone IDs.`);
  }
}

function validateExperimentSnapshot(config: ExperimentConfig, value: unknown): asserts value is ExperimentSnapshotV1 {
  if (!isRecord(value)) throw new Error('Invalid experiment snapshot: expected an object.');
  if (value.version !== 1) throw new Error(`Unsupported experiment snapshot version: ${String(value.version)}. Expected version 1.`);
  const expectedConfig = experimentConfigCompatibilityFingerprint(config);
  const expectedMap = stableCompatibilityFingerprint(config.mapSnapshot);
  if (value.configFingerprint !== expectedConfig) throw new Error('Incompatible experiment snapshot: experiment configuration does not match.');
  if (value.mapFingerprint !== expectedMap) throw new Error('Incompatible experiment snapshot: map does not match.');
  if (!isRecord(value.initialState) || !Array.isArray(value.initialState.drones)) throw new Error('Invalid experiment snapshot: initialState is missing.');
  if (!Array.isArray(value.drones) || !Array.isArray(value.droneStates)) throw new Error('Invalid experiment snapshot: drone runtime state is missing.');
  if (value.drones.length !== config.droneCount || value.droneStates.length !== config.droneCount || value.initialState.drones.length !== config.droneCount) {
    throw new Error(`Invalid experiment snapshot: drone count mismatch; expected ${config.droneCount}.`);
  }
  const validateDroneCollection = (items: unknown[], label: string) => {
    const ids: number[] = [];
    for (const [index, item] of items.entries()) {
      if (!isRecord(item) || !Number.isInteger(item.id)) throw new Error(`Invalid experiment snapshot: ${label}[${index}].id is invalid.`);
      ids.push(item.id as number);
      if (label === 'drones') {
        requireVector(item.position, `${label}[${index}].position`);
        requireVector(item.velocity, `${label}[${index}].velocity`);
        requireVector(item.acceleration, `${label}[${index}].acceleration`);
      }
    }
    validateIdList(ids, config.droneCount, label);
  };
  validateDroneCollection(value.drones, 'drones');
  const runtimeStateIds = value.droneStates.map((item) => isRecord(item) ? item.droneId : undefined);
  validateIdList(runtimeStateIds, config.droneCount, 'droneStates');
  const initialIds = value.initialState.drones.map((item) => isRecord(item) ? item.droneId : undefined);
  validateIdList(initialIds, config.droneCount, 'initialState.drones');
  for (const [index, item] of value.initialState.drones.entries()) {
    if (!isRecord(item)) throw new Error(`Invalid experiment snapshot: initialState.drones[${index}] is invalid.`);
    requireVector(item.position, `initialState.drones[${index}].position`);
    requireVector(item.velocity, `initialState.drones[${index}].velocity`);
  }
  for (const [index, item] of value.droneStates.entries()) {
    if (!isRecord(item)) throw new Error(`Invalid experiment snapshot: droneStates[${index}] is invalid.`);
    for (const key of ['routeWaypointIndex', 'distanceTraveled', 'maximumObservedSpeed'] as const) requireFinite(item[key], `droneStates[${index}].${key}`);
    for (const key of ['enteredBottleneckAt', 'exitedBottleneckAt', 'reachedGoalAt', 'averageSpeed'] as const) if (item[key] !== undefined) requireFinite(item[key], `droneStates[${index}].${key}`);
  }
  for (const key of ['simulationTime', 'collisionCount', 'realCollisionCount', 'separationViolationCount', 'wallCollisionCount', 'lastProgressTime', 'sampleAccumulator', 'humanSamples'] as const) requireFinite(value[key], key);
  requireFinite(value.currentSharedCommand, 'currentSharedCommand');
  requireFinite(value.previousSharedCommand, 'previousSharedCommand');
  requireVector(value.handle, 'handle');
  requireVector(value.previousHandle, 'previousHandle');
  requireVector(value.handleVelocity, 'handleVelocity');
  if (!Array.isArray(value.timeSeries) || !isRecord(value.accumulator) || !isRecord(value.phaseTiming) || !isRecord(value.thresholds)) throw new Error('Invalid experiment snapshot: measurement state is missing.');
  for (const [index, point] of value.timeSeries.entries()) {
    if (!isRecord(point)) throw new Error(`Invalid experiment snapshot: timeSeries[${index}] is invalid.`);
    requireFinite(point.time, `timeSeries[${index}].time`);
    for (const key of ['normalizedMinimumInterDroneDistance', 'normalizedAverageNearestNeighborDistance', 'minimumInterDroneDistance', 'averagePairwiseDistance', 'averageNearestNeighborDistance'] as const) requireFiniteOrNull(point[key], `timeSeries[${index}].${key}`);
  }
  for (const key of ['samples', 'speedSum', 'alignmentSum', 'communicationDegreeSum', 'sensingDegreeSum', 'maxComponents', 'minLargestPercent', 'maxObservedSpeed', 'pairwiseSum', 'nearestSum', 'pairwiseSamples', 'nearestSamples', 'timeBelowSeparationDistance', 'timeBelowCollisionDistance'] as const) requireFinite(value.accumulator[key], `accumulator.${key}`);
  requireFiniteOrNull(value.accumulator.minAverageSpeed, 'accumulator.minAverageSpeed');
  requireFiniteOrNull(value.accumulator.minDistance, 'accumulator.minDistance');
  for (const key of ['approachStart', 'entryStart', 'transitStart', 'reformationStart', 'completedAt'] as const) if (value.phaseTiming[key] !== undefined) requireFinite(value.phaseTiming[key], `phaseTiming.${key}`);
  for (const key of ['50', '90', '100'] as const) if (value.thresholds[key] !== undefined) requireFinite(value.thresholds[key], `thresholds.${key}`);
  validateIdList(value.reachedDroneIds, config.droneCount, 'reachedDroneIds');
  validateIdList(value.affectedResponseLagDroneIds, config.droneCount, 'affectedResponseLagDroneIds');
  if (!Array.isArray(value.goalParkingTargets)) throw new Error('Invalid experiment snapshot: goalParkingTargets is missing.');
  for (const [index, target] of value.goalParkingTargets.entries()) {
    if (!Array.isArray(target) || target.length !== 2 || !Number.isInteger(target[0]) || target[0] < 0 || target[0] >= config.droneCount) throw new Error(`Invalid experiment snapshot: goalParkingTargets[${index}] has an invalid drone ID.`);
    requireVector(target[1], `goalParkingTargets[${index}][1]`);
  }
  if (new Set(value.goalParkingTargets.map((target) => target[0])).size !== value.goalParkingTargets.length) throw new Error('Invalid experiment snapshot: goalParkingTargets contains duplicated drone IDs.');
  for (const key of ['activeContacts', 'currentDroneContacts', 'activeRealContacts', 'currentRealContacts', 'activeSeparationViolations', 'wallContacts', 'nextWallContacts'] as const) {
    if (!Array.isArray(value[key]) || value[key].some((item) => typeof item !== 'string')) throw new Error(`Invalid experiment snapshot: ${key} must be a string array.`);
    if (new Set(value[key]).size !== value[key].length) throw new Error(`Invalid experiment snapshot: ${key} contains duplicates.`);
  }
  if (!Array.isArray(value.collisionFlashes)) throw new Error('Invalid experiment snapshot: collisionFlashes is missing.');
  for (const [index, flash] of value.collisionFlashes.entries()) {
    if (!isRecord(flash) || (flash.kind !== 'DRONE' && flash.kind !== 'WALL')) throw new Error(`Invalid experiment snapshot: collisionFlashes[${index}] is invalid.`);
    requireVector(flash.position, `collisionFlashes[${index}].position`);
    requireFinite(flash.startedAt, `collisionFlashes[${index}].startedAt`);
    requireFinite(flash.expiresAt, `collisionFlashes[${index}].expiresAt`);
  }
  if (!isRecord(value.humanMetrics)) throw new Error('Invalid experiment snapshot: humanMetrics is missing.');
  for (const key of ['interventionTime', 'averageLeashDistance', 'maxLeashDistance', 'averageGuidanceForce', 'peakGuidanceForce', 'handleTravelDistance'] as const) requireFinite(value.humanMetrics[key], `humanMetrics.${key}`);
  const statuses = ['READY', 'RUNNING', 'PAUSED', 'COMPLETED', 'TIMEOUT', 'STOPPED', 'FAILED'];
  const phases = ['APPROACH', 'ENTRY', 'TRANSIT', 'REFORMATION', 'COMPLETED'];
  if (!statuses.includes(String(value.status))) throw new Error(`Invalid experiment snapshot: unsupported status ${String(value.status)}.`);
  if (!phases.includes(String(value.phase))) throw new Error(`Invalid experiment snapshot: unsupported phase ${String(value.phase)}.`);
}

export class ExperimentEngine {
  readonly config: ExperimentConfig;
  readonly initialState: InitialStateSnapshot;
  readonly drones: DroneState[];
  status: 'READY' | 'RUNNING' | 'PAUSED' | 'COMPLETED' | 'TIMEOUT' | 'STOPPED' | 'FAILED' = 'READY';
  phase: BottleneckPhase = 'APPROACH';
  simulationTime = 0;
  collisionCount = 0;
  realCollisionCount = 0;
  separationViolationCount = 0;
  wallCollisionCount = 0;
  timeSeries: ExperimentTimePoint[] = [];
  droneStates: DroneExperimentState[];
  handle: Vector2;
  handleVelocity = zero();
  humanHandleActive = false;
  private previousHandle: Vector2;
  private reached = new Set<number>();
  private goalParkingTargets = new Map<number, Vector2>();
  private affectedResponseLag = new Set<number>();
  private currentSharedCommand: SharedCommand;
  private previousSharedCommand: SharedCommand;
  private activeContacts = new Set<string>();
  private currentDroneContacts = new Set<string>();
  private activeRealContacts = new Set<string>();
  private currentRealContacts = new Set<string>();
  private activeSeparationViolations = new Set<string>();
  private wallContacts = new Set<string>();
  private nextWallContacts = new Set<string>();
  private collisionFlashes: CollisionFlash[] = [];
  private lastProgressTime = 0;
  private sampleAccumulator = 0;
  private humanSamples = 0;
  private humanMetrics = emptyHuman();
  private phaseTiming = { approachStart: 0 } as ExperimentResult['phaseTiming'];
  private thresholds: Partial<Record<50 | 90 | 100, number>> = {};
  private accumulator: Accumulator = { samples: 0, speedSum: 0, alignmentSum: 0, communicationDegreeSum: 0, sensingDegreeSum: 0, maxComponents: 0, minLargestPercent: 100, maxObservedSpeed: 0, minAverageSpeed: Infinity, minDistance: Infinity, pairwiseSum: 0, nearestSum: 0, pairwiseSamples: 0, nearestSamples: 0, timeBelowSeparationDistance: 0, timeBelowCollisionDistance: 0 };

  constructor(config: ExperimentConfig, initialState: InitialStateSnapshot) {
    this.config = structuredClone(config);
    this.initialState = structuredClone(initialState);
    this.currentSharedCommand = config.sharedCommand;
    this.previousSharedCommand = config.sharedCommand;
    this.drones = initialState.drones.map((state) => ({ id: state.droneId, position: { ...state.position }, velocity: { ...state.velocity }, acceleration: zero(), sensingNeighbors: [], communicationNeighbors: [], componentId: state.droneId, controlMode: 'AUTONOMOUS', manualNavigationState: 'IDLE', trail: [{ ...state.position }] }));
    this.droneStates = this.drones.map((drone) => ({ droneId: drone.id, routeWaypointIndex: 0, distanceTraveled: 0, maximumObservedSpeed: magnitude(drone.velocity) }));
    const explicitAffected = this.config.responseLag?.affectedDroneIds;
    if (explicitAffected) this.affectedResponseLag = new Set(explicitAffected);
    else {
      const affectedCount = Math.round(this.drones.length * Math.max(0, Math.min(1, this.config.responseLag?.affectedFraction ?? 0)));
      const subsetSeed = this.config.responseLag?.subsetSeed ?? this.config.seed;
      const ranked = this.drones.map((drone) => ({ id: drone.id, score: this.seededScore(drone.id, subsetSeed) })).sort((left, right) => left.score - right.score);
      this.affectedResponseLag = new Set(ranked.slice(0, affectedCount).map((item) => item.id));
    }
    const spawn = this.config.mapSnapshot.spawnZones.find((zone) => zone.id === initialState.spawnZoneId) ?? this.config.mapSnapshot.spawnZones[0];
    this.handle = spawn ? zoneCenter(spawn) : { x: 0, y: 0 };
    this.previousHandle = { ...this.handle };
    this.sample();
  }

  start(): void { if (this.status === 'READY' || this.status === 'PAUSED') this.status = 'RUNNING'; }
  pause(): void { if (this.status === 'RUNNING') this.status = 'PAUSED'; }
  stop(): void { if (this.status === 'RUNNING' || this.status === 'PAUSED') this.status = 'STOPPED'; }
  setSharedCommand(command: SharedCommand): void {
    if (command === this.currentSharedCommand) return;
    this.currentSharedCommand = command;
  }
  setHumanHandle(position: Vector2): void {
    this.humanHandleActive = true;
    this.previousHandle = { ...this.handle };
    this.handle = { x: Math.max(0, Math.min(this.config.mapSnapshot.world.width, position.x)), y: Math.max(0, Math.min(this.config.mapSnapshot.world.height, position.y)) };
    this.handleVelocity = divide(subtract(this.handle, this.previousHandle), EXPERIMENT_FIXED_DT);
    this.humanMetrics.handleTravelDistance += distance(this.handle, this.previousHandle);
  }

  snapshot(): ExperimentSnapshotV1 {
    const snapshot: ExperimentSnapshotV1 = {
      version: 1,
      configFingerprint: experimentConfigCompatibilityFingerprint(this.config),
      mapFingerprint: stableCompatibilityFingerprint(this.config.mapSnapshot),
      initialState: structuredClone(this.initialState),
      status: this.status,
      phase: this.phase,
      simulationTime: this.simulationTime,
      drones: this.drones.map((drone) => ({
        id: drone.id,
        position: { ...drone.position },
        velocity: { ...drone.velocity },
        acceleration: { ...drone.acceleration },
        ...(drone.controlDebug ? { controlDebug: snapshotDebug(drone.controlDebug) } : {}),
      })),
      droneStates: structuredClone(this.droneStates),
      reachedDroneIds: [...this.reached],
      goalParkingTargets: [...this.goalParkingTargets.entries()].map(([id, target]) => [id, { ...target }]),
      affectedResponseLagDroneIds: [...this.affectedResponseLag],
      currentSharedCommand: this.currentSharedCommand,
      previousSharedCommand: this.previousSharedCommand,
      activeContacts: [...this.activeContacts],
      currentDroneContacts: [...this.currentDroneContacts],
      activeRealContacts: [...this.activeRealContacts],
      currentRealContacts: [...this.currentRealContacts],
      activeSeparationViolations: [...this.activeSeparationViolations],
      wallContacts: [...this.wallContacts],
      nextWallContacts: [...this.nextWallContacts],
      collisionCount: this.collisionCount,
      realCollisionCount: this.realCollisionCount,
      separationViolationCount: this.separationViolationCount,
      wallCollisionCount: this.wallCollisionCount,
      collisionFlashes: structuredClone(this.collisionFlashes),
      lastProgressTime: this.lastProgressTime,
      sampleAccumulator: this.sampleAccumulator,
      phaseTiming: structuredClone(this.phaseTiming),
      thresholds: structuredClone(this.thresholds),
      accumulator: snapshotAccumulator(this.accumulator),
      timeSeries: this.timeSeries.map(snapshotTimePoint),
      handle: { ...this.handle },
      previousHandle: { ...this.previousHandle },
      handleVelocity: { ...this.handleVelocity },
      humanHandleActive: this.humanHandleActive,
      humanSamples: this.humanSamples,
      humanMetrics: structuredClone(this.humanMetrics),
    };
    return structuredClone(snapshot);
  }

  static fromSnapshot(config: ExperimentConfig, snapshot: ExperimentSnapshotV1): ExperimentEngine {
    validateExperimentSnapshot(config, snapshot);
    const state = structuredClone(snapshot);
    const engine = new ExperimentEngine(config, state.initialState);
    engine.status = state.status;
    engine.phase = state.phase;
    engine.simulationTime = state.simulationTime;
    engine.drones.splice(0, engine.drones.length, ...state.drones.map((drone) => ({
      id: drone.id,
      position: { ...drone.position },
      velocity: { ...drone.velocity },
      acceleration: { ...drone.acceleration },
      sensingNeighbors: [],
      communicationNeighbors: [],
      componentId: drone.id,
      controlMode: 'AUTONOMOUS' as const,
      manualNavigationState: 'IDLE' as const,
      trail: [],
      ...(drone.controlDebug ? { controlDebug: restoreDebug(drone.controlDebug) } : {}),
    })));
    engine.droneStates = structuredClone(state.droneStates);
    engine.reached = new Set(state.reachedDroneIds);
    engine.goalParkingTargets = new Map(state.goalParkingTargets.map(([id, target]) => [id, { ...target }]));
    engine.affectedResponseLag = new Set(state.affectedResponseLagDroneIds);
    engine.currentSharedCommand = state.currentSharedCommand;
    engine.previousSharedCommand = state.previousSharedCommand;
    engine.activeContacts = new Set(state.activeContacts);
    engine.currentDroneContacts = new Set(state.currentDroneContacts);
    engine.activeRealContacts = new Set(state.activeRealContacts);
    engine.currentRealContacts = new Set(state.currentRealContacts);
    engine.activeSeparationViolations = new Set(state.activeSeparationViolations);
    engine.wallContacts = new Set(state.wallContacts);
    engine.nextWallContacts = new Set(state.nextWallContacts);
    engine.collisionCount = state.collisionCount;
    engine.realCollisionCount = state.realCollisionCount;
    engine.separationViolationCount = state.separationViolationCount;
    engine.wallCollisionCount = state.wallCollisionCount;
    engine.collisionFlashes = structuredClone(state.collisionFlashes);
    engine.lastProgressTime = state.lastProgressTime;
    engine.sampleAccumulator = state.sampleAccumulator;
    engine.phaseTiming = structuredClone(state.phaseTiming);
    engine.thresholds = structuredClone(state.thresholds);
    engine.accumulator = restoreAccumulator(state.accumulator);
    engine.timeSeries = state.timeSeries.map(restoreTimePoint);
    engine.handle = { ...state.handle };
    engine.previousHandle = { ...state.previousHandle };
    engine.handleVelocity = { ...state.handleVelocity };
    engine.humanHandleActive = state.humanHandleActive;
    engine.humanSamples = state.humanSamples;
    engine.humanMetrics = structuredClone(state.humanMetrics);
    return engine;
  }

  step(): void {
    if (this.status !== 'RUNNING') return;
    const parameters = this.simulationParameters();
    const sensing = buildSensingGraph(this.drones, parameters.sensingRange);
    const goal = this.config.mapSnapshot.goalZones.find((zone) => zone.id === this.config.mission.goalZoneId) ?? this.config.mapSnapshot.goalZones[0];
    if (!goal) { this.status = 'FAILED'; return; }
    const obstacles = this.config.mapSnapshot.obstacles;
    const warmup = this.smoothstep(Math.min(1, this.simulationTime / Math.max(1e-6, this.config.spawnWarmupDuration ?? 0.8)));
    const accelerations = this.drones.map((drone, index) => {
      const neighbors = (sensing.adjacency[index] ?? []).map((id) => this.drones[id]);
      const navigation = this.navigationTarget(drone, goal);
      const control = computeLocalControl(drone, neighbors, obstacles, navigation.target, this.localControlConfig(goal, warmup, navigation.final));
      drone.controlDebug = control.debugComponents;
      return limit(control.acceleration, parameters.maxAcceleration);
    });
    this.nextWallContacts.clear();
    const previousPositions = this.drones.map((drone) => ({ ...drone.position }));
    this.drones.forEach((drone, index) => {
      const previousPosition = previousPositions[index];
      integrateDrone(drone, accelerations[index], EXPERIMENT_FIXED_DT, parameters.maxAcceleration, parameters.maxSpeed, this.responseLagFor(drone.id));
      this.applyWorldBoundary(drone);
      this.resolveWalls(drone);
      const state = this.droneStates[drone.id];
      state.distanceTraveled += distance(previousPosition, drone.position);
      state.maximumObservedSpeed = Math.max(state.maximumObservedSpeed, magnitude(drone.velocity));
      this.checkInvariants(drone, parameters);
    });
    this.simulationTime += EXPERIMENT_FIXED_DT;
    // Register safety events on the unconstrained integrated state, then apply
    // a deterministic positional separation constraint before sampling.
    this.updateCollisions();
    this.resolveDroneSeparation();
    for (const drone of this.drones) { drone.velocity = limit(drone.velocity, parameters.maxSpeed); this.checkInvariants(drone, parameters); }
    for (const key of this.wallContacts) if (this.nearPreviousWallContact(key)) this.nextWallContacts.add(key);
    this.wallContacts = new Set(this.nextWallContacts);
    this.drones.forEach((drone, index) => this.advanceRouteProgress(drone, previousPositions[index]));
    this.updateDroneProgress(goal);
    this.updatePhase();
    this.sampleAccumulator += EXPERIMENT_FIXED_DT;
    if (this.sampleAccumulator + 1e-9 >= 1 / this.config.metricsSamplingHz) { this.sampleAccumulator = 0; this.sample(); }
    const completion = this.drones.length ? this.reached.size / this.drones.length * 100 : 0;
    if (completion >= this.config.goalCompletionTarget) { this.phase = 'COMPLETED'; this.phaseTiming.completedAt = this.simulationTime; this.status = 'COMPLETED'; }
    else if (this.simulationTime >= this.config.durationLimit) this.status = 'TIMEOUT';
    else if (this.config.noProgressTimeout && this.simulationTime - this.lastProgressTime >= this.config.noProgressTimeout) this.status = 'TIMEOUT';
    this.handleVelocity = zero();
  }

  getLiveMetrics(): ExperimentLiveMetrics {
    const last = this.timeSeries[this.timeSeries.length - 1] ?? this.makeTimePoint();
    const accelerations = this.drones.map((drone) => magnitude(drone.acceleration));
    const cohesionRequests = this.drones.map((drone) => magnitude(drone.controlDebug?.cohesion ?? zero()));
    return { simulationTime: this.simulationTime, phase: this.phase, reachedGoal: this.reached.size, goalCompletionPercent: this.drones.length ? this.reached.size / this.drones.length * 100 : 0, averageSwarmSpeed: last.averageSwarmSpeed, speedVariance: last.speedVariance, meanLongitudinalSpeed: last.meanLongitudinalSpeed, longitudinalSpread: last.longitudinalSpread, lateralSpread: last.lateralSpread, crowding: last.crowding, meanProgress: last.meanProgress, fragmentation: last.fragmentation, normalizedAverageSpeed: last.normalizedAverageSpeed, normalizedSpeedVariance: last.normalizedSpeedVariance, normalizedMeanLongitudinalSpeed: last.normalizedMeanLongitudinalSpeed, normalizedMinimumInterDroneDistance: last.normalizedMinimumInterDroneDistance, normalizedAverageNearestNeighborDistance: last.normalizedAverageNearestNeighborDistance, normalizedLongitudinalSpread: last.normalizedLongitudinalSpread, normalizedLateralSpread: last.normalizedLateralSpread, previousCommand: last.previousCommand, maximumObservedSpeed: last.maximumObservedSpeed, minimumInterDroneDistance: last.minimumInterDroneDistance, averagePairwiseDistance: last.averagePairwiseDistance, averageNearestNeighborDistance: last.averageNearestNeighborDistance, alignment: last.alignment, connectedComponents: last.connectedComponents, isolatedDrones: last.isolatedDrones, largestComponentPercent: last.largestComponentPercent, averageCommunicationDegree: last.averageCommunicationDegree, averageSensingDegree: last.averageSensingDegree, collisions: this.collisionCount, realCollisions: this.realCollisionCount, totalCollisions: this.collisionCount + this.wallCollisionCount, activeDroneContacts: this.currentDroneContacts.size, activeRealContacts: this.currentRealContacts.size, activeSeparationViolations: this.activeSeparationViolations.size, activeWallContacts: this.nextWallContacts.size, separationViolations: this.separationViolationCount, wallCollisions: this.wallCollisionCount, humanForce: 0, leashDistance: 0, sharedCommand: this.currentSharedCommand, averageAcceleration: accelerations.reduce((sum, value) => sum + value, 0) / Math.max(1, accelerations.length), peakAcceleration: Math.max(0, ...accelerations), averageCohesionRequest: cohesionRequests.reduce((sum, value) => sum + value, 0) / Math.max(1, cohesionRequests.length), activeCohesionDrones: cohesionRequests.filter((value) => value > 1e-6).length };
  }

  getCollisionVisualState(): { activeDroneIds: Set<number>; activeRealDroneIds: Set<number>; activeWallDroneIds: Set<number>; flashes: CollisionFlash[] } {
    const activeDroneIds = new Set<number>();
    for (const key of this.currentDroneContacts) {
      const [left, right] = key.split(':').map(Number);
      activeDroneIds.add(left); activeDroneIds.add(right);
    }
    const activeRealDroneIds = new Set<number>();
    for (const key of this.currentRealContacts) {
      const [left, right] = key.split(':').map(Number);
      activeRealDroneIds.add(left); activeRealDroneIds.add(right);
    }
    const activeWallDroneIds = new Set<number>();
    for (const key of this.nextWallContacts) activeWallDroneIds.add(Number(key.slice(0, key.indexOf(':'))));
    return {
      activeDroneIds,
      activeRealDroneIds,
      activeWallDroneIds,
      flashes: this.collisionFlashes.filter((flash) => flash.expiresAt >= this.simulationTime).map((flash) => ({ ...flash, position: { ...flash.position } })),
    };
  }

  getGoalParkingTarget(droneId: number): Vector2 | undefined {
    const target = this.goalParkingTargets.get(droneId);
    return target ? { ...target } : undefined;
  }

  createResult(): ExperimentResult {
    const live = this.getLiveMetrics(); const samples = Math.max(1, this.accumulator.samples);
    const droneStates = this.droneStates.map((state) => ({ ...state, averageSpeed: state.distanceTraveled / Math.max(EXPERIMENT_FIXED_DT, state.reachedGoalAt ?? this.simulationTime) }));
    const totalDistanceTraveled = droneStates.reduce((sum, state) => sum + state.distanceTraveled, 0);
    const spawn = this.config.mapSnapshot.spawnZones.find((zone) => zone.id === this.initialState.spawnZoneId) ?? this.config.mapSnapshot.spawnZones[0];
    const spawnArea = spawn ? spawn.width * spawn.height : 0;
    const worldArea = this.config.mapSnapshot.world.width * this.config.mapSnapshot.world.height;
    const obstacleArea = this.config.mapSnapshot.obstacles.reduce((sum, obstacle) => sum + obstacle.width * obstacle.height, 0);
    const freeArea = Math.max(1e-8, worldArea - obstacleArea);
    const zoneDensities = this.timeSeries.flatMap((point) => this.config.mapSnapshot.measurementZones.map((zone) => (point.zoneOccupancy[zone.id] ?? 0) / Math.max(1e-8, zone.width * zone.height)));
    const averageFinite = (selector: (point: ExperimentTimePoint) => number) => {
      const values = this.timeSeries.map(selector).filter(Number.isFinite);
      return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : 0;
    };
    return { experimentId: this.config.id, status: this.status === 'FAILED' ? 'FAILED' : this.status === 'TIMEOUT' ? 'TIMEOUT' : this.status === 'COMPLETED' ? 'COMPLETED' : 'STOPPED', simulationDuration: this.simulationTime, phaseTiming: { ...this.phaseTiming }, droneStates, phases: { approach: this.phaseMetrics('APPROACH'), entry: this.phaseMetrics('ENTRY'), transit: this.phaseMetrics('TRANSIT'), reformation: this.phaseMetrics('REFORMATION') }, summary: { completionTime: this.status === 'COMPLETED' ? this.simulationTime : undefined, timeTo50Percent: this.thresholds[50], timeTo90Percent: this.thresholds[90], timeTo100Percent: this.thresholds[100], dronesReachedGoal: this.reached.size, goalCompletionPercent: live.goalCompletionPercent, totalCollisions: this.collisionCount + this.wallCollisionCount, droneCollisions: this.collisionCount, realDroneCollisions: this.realCollisionCount, separationViolations: this.separationViolationCount, wallCollisions: this.wallCollisionCount, averageSwarmSpeed: this.accumulator.speedSum / samples, maximumObservedSpeed: this.accumulator.maxObservedSpeed, minimumAverageSpeed: Number.isFinite(this.accumulator.minAverageSpeed) ? this.accumulator.minAverageSpeed : 0, minimumInterDroneDistance: Number.isFinite(this.accumulator.minDistance) ? this.accumulator.minDistance : 0, averagePairwiseDistance: this.accumulator.pairwiseSum / Math.max(1, this.accumulator.pairwiseSamples), averageNearestNeighborDistance: this.accumulator.nearestSum / Math.max(1, this.accumulator.nearestSamples), timeBelowSeparationDistance: this.accumulator.timeBelowSeparationDistance, timeBelowCollisionDistance: this.accumulator.timeBelowCollisionDistance, averageAlignment: this.accumulator.alignmentSum / samples, averageSpeedVariance: averageFinite((point) => point.speedVariance), averageMeanLongitudinalSpeed: averageFinite((point) => point.meanLongitudinalSpeed), averageLongitudinalSpread: averageFinite((point) => point.longitudinalSpread), averageLateralSpread: averageFinite((point) => point.lateralSpread), averageCrowding: averageFinite((point) => point.crowding), averageProgress: averageFinite((point) => point.meanProgress), averageFragmentation: averageFinite((point) => point.fragmentation), totalDistanceTraveled, initialSpawnDensity: spawnArea > 0 ? this.drones.length / spawnArea : 0, globalFreeAreaDensity: this.drones.length / freeArea, averageObservedZoneDensity: zoneDensities.length ? zoneDensities.reduce((sum, value) => sum + value, 0) / zoneDensities.length : 0, peakObservedZoneDensity: Math.max(0, ...zoneDensities), collisionEventsPerDrone: this.collisionCount / Math.max(1, this.drones.length), collisionEventsPerMeter: this.collisionCount / Math.max(1e-8, totalDistanceTraveled), separationEventsPerDrone: this.separationViolationCount / Math.max(1, this.drones.length), averageNormalizedSpeed: averageFinite((point) => point.normalizedAverageSpeed), averageNormalizedSpeedVariance: averageFinite((point) => point.normalizedSpeedVariance), averageNormalizedMeanLongitudinalSpeed: averageFinite((point) => point.normalizedMeanLongitudinalSpeed), averageNormalizedMinimumInterDroneDistance: averageFinite((point) => point.normalizedMinimumInterDroneDistance), averageNormalizedAverageNearestNeighborDistance: averageFinite((point) => point.normalizedAverageNearestNeighborDistance), averageNormalizedLongitudinalSpread: averageFinite((point) => point.normalizedLongitudinalSpread), averageNormalizedLateralSpread: averageFinite((point) => point.normalizedLateralSpread), averageCommunicationDegree: this.accumulator.communicationDegreeSum / samples, averageSensingDegree: this.accumulator.sensingDegreeSum / samples, maxConnectedComponents: this.accumulator.maxComponents, minimumLargestComponentPercent: this.accumulator.minLargestPercent, humanInteraction: this.config.controlMode === 'HUMAN_SWARM_LEASH' && this.humanHandleActive ? this.finalHumanMetrics() : undefined, zones: this.zoneMetrics() }, timeSeries: this.config.retainRawTimeSeries ? structuredClone(this.timeSeries) : [] };
  }

  private simulationParameters(): SimulationParameters { const p = this.config.parameters; return { droneCount: this.config.droneCount, desiredSpeed: p.maxSpeed, maxSpeed: p.maxSpeed, maxAcceleration: p.maxAcceleration, timeScale: 1, seed: this.config.seed, communicationRange: p.communicationRange, sensingRange: p.sensingRange, separationDistance: p.separationDistance, collisionDistance: p.collisionDistance, separation: { enabled: true, weight: p.separationWeight }, alignment: { enabled: true, weight: p.alignmentWeight }, cohesion: { enabled: true, weight: p.cohesionWeight }, boundaryMode: 'repulsion' }; }
  private localControlConfig(goal: MapRectangle, warmup: number, arrivalEnabled: boolean) {
    const parameters = this.config.parameters;
    // The navigation target is already placed inside the rectangular goal.
    // A small stop radius avoids braking outside a large destination area.
    const stopRadius = Math.max(DRONE_BODY_RADIUS, 0.35);
    return {
      maxAcceleration: parameters.maxAcceleration,
      maxSpeed: parameters.maxSpeed,
      droneRadius: DRONE_BODY_RADIUS,
      separationRadius: parameters.separationDistance,
      collisionSafetyDistance: Math.max(collisionCenterDistance(parameters.collisionDistance), parameters.separationDistance),
      obstacleClearance: parameters.obstacleClearance ?? 1,
      sensingRange: parameters.sensingRange,
      collisionTimeHorizon: 2,
      maxObstacleAcceleration: parameters.maxAcceleration,
      maxPredictiveAvoidanceAcceleration: parameters.maxAcceleration,
      maxSeparationAcceleration: Math.min(parameters.maxAcceleration, parameters.separationWeight),
      goalAcceleration: Math.min(parameters.maxAcceleration, this.config.humanAccelerationScale ?? 1.2),
      maxAlignmentAcceleration: Math.min(parameters.maxAcceleration, Math.max(0, parameters.alignmentWeight)),
      maxCohesionAcceleration: Math.min(parameters.maxAcceleration, Math.max(0, parameters.cohesionWeight)),
      arrivalRadius: stopRadius + Math.min(6, Math.min(goal.width, goal.height) * 0.4),
      stopRadius,
      humanInput: warmup * this.currentSharedCommand,
      arrivalEnabled,
    };
  }
  private routeOrigin(): Vector2 {
    const spawn = this.config.mapSnapshot.spawnZones.find((zone) => zone.id === this.initialState.spawnZoneId) ?? this.config.mapSnapshot.spawnZones[0];
    return spawn ? zoneCenter(spawn) : (this.initialState.drones[0]?.position ?? { x: 0, y: 0 });
  }
  private metricRoute(): RouteWaypoint[] {
    const goal = this.config.mapSnapshot.goalZones.find((zone) => zone.id === this.config.mission.goalZoneId) ?? this.config.mapSnapshot.goalZones[0];
    const route: RouteWaypoint[] = [{ id: 'metric-route-origin', ...this.routeOrigin(), order: -1 }, ...orderedWaypoints(this.config.mapSnapshot)];
    if (goal) route.push({ id: 'metric-route-goal', ...zoneCenter(goal), order: route.length });
    return route;
  }
  private navigationTarget(drone: DroneState, goal: MapRectangle): { target: Vector2; final: boolean } {
    const state = this.droneStates[drone.id];
    const waypoints = orderedWaypoints(this.config.mapSnapshot);
    if (state.routeWaypointIndex < waypoints.length) {
      const line = checkpointLine(waypoints, state.routeWaypointIndex, this.routeOrigin());
      if (line) return { target: closestPointOnCheckpoint(drone.position, line, DRONE_BODY_RADIUS), final: false };
    }
    const insetX = Math.min(DRONE_BODY_RADIUS, goal.width / 2);
    const insetY = Math.min(DRONE_BODY_RADIUS, goal.height / 2);
    const minX = goal.x + insetX; const maxX = goal.x + goal.width - insetX;
    const minY = goal.y + insetY; const maxY = goal.y + goal.height - insetY;
    const parkingTarget = this.goalParkingTargets.get(drone.id);
    if (parkingTarget) return { target: parkingTarget, final: true };

    // Before crossing the destination boundary, keep moving toward its far
    // side instead of braking at the entrance. The actual parking slot is
    // assigned in arrival order as soon as the drone reaches the goal.
    const direction = this.goalEntryDirection(goal);
    const target = { x: Math.max(minX, Math.min(maxX, drone.position.x)), y: Math.max(minY, Math.min(maxY, drone.position.y)) };
    if (Math.abs(direction.x) >= Math.abs(direction.y)) target.x = direction.x >= 0 ? maxX : minX;
    else target.y = direction.y >= 0 ? maxY : minY;
    return { target, final: true };
  }
  private goalEntryDirection(goal: MapRectangle): Vector2 {
    const waypoints = orderedWaypoints(this.config.mapSnapshot);
    const source = waypoints[waypoints.length - 1] ?? this.routeOrigin();
    return normalize(subtract(zoneCenter(goal), source));
  }
  private parkingAxis(minimum: number, maximum: number, spacing: number): number[] {
    const range = Math.max(0, maximum - minimum);
    const count = Math.max(1, Math.floor(range / Math.max(spacing, 1e-6)) + 1);
    if (count === 1) return [(minimum + maximum) / 2];
    return Array.from({ length: count }, (_, index) => minimum + range * index / (count - 1));
  }
  private goalParkingSlots(goal: MapRectangle, spacing: number): Vector2[] {
    const minX = goal.x + Math.min(DRONE_BODY_RADIUS, goal.width / 2); const maxX = goal.x + goal.width - Math.min(DRONE_BODY_RADIUS, goal.width / 2);
    const minY = goal.y + Math.min(DRONE_BODY_RADIUS, goal.height / 2); const maxY = goal.y + goal.height - Math.min(DRONE_BODY_RADIUS, goal.height / 2);
    return this.parkingAxis(minX, maxX, spacing).flatMap((x) => this.parkingAxis(minY, maxY, spacing).map((y) => ({ x, y })));
  }
  private assignGoalParkingTarget(drone: DroneState, goal: MapRectangle): void {
    if (this.goalParkingTargets.has(drone.id)) return;
    const desiredSpacing = Math.max(collisionCenterDistance(this.config.parameters.collisionDistance), this.config.parameters.separationDistance);
    let slots = this.goalParkingSlots(goal, desiredSpacing);
    if (slots.length < this.drones.length) slots = this.goalParkingSlots(goal, collisionCenterDistance(this.config.parameters.collisionDistance) * 1.05);
    const direction = this.goalEntryDirection(goal); const perpendicular = { x: -direction.y, y: direction.x };
    const used = [...this.goalParkingTargets.values()];
    const available = slots.filter((slot) => !used.some((target) => distance(slot, target) < 1e-6));
    available.sort((left, right) => {
      const depthDifference = (right.x * direction.x + right.y * direction.y) - (left.x * direction.x + left.y * direction.y);
      if (Math.abs(depthDifference) > 1e-6) return depthDifference;
      const leftOffset = Math.abs((left.x - drone.position.x) * perpendicular.x + (left.y - drone.position.y) * perpendicular.y);
      const rightOffset = Math.abs((right.x - drone.position.x) * perpendicular.x + (right.y - drone.position.y) * perpendicular.y);
      return leftOffset - rightOffset;
    });
    this.goalParkingTargets.set(drone.id, { ...(available[0] ?? zoneCenter(goal)) });
  }
  private advanceRouteProgress(drone: DroneState, previousPosition: Vector2): void {
    const state = this.droneStates[drone.id];
    const waypoints = orderedWaypoints(this.config.mapSnapshot);
    const line = checkpointLine(waypoints, state.routeWaypointIndex, this.routeOrigin());
    if (!line) return;
    const crossing = checkpointCrossing(previousPosition, drone.position, line, DRONE_BODY_RADIUS);
    if (crossing && !this.positionBlocked(crossing)) state.routeWaypointIndex += 1;
  }
  private smoothstep(value: number): number { const clamped = Math.max(0, Math.min(1, value)); return clamped * clamped * (3 - 2 * clamped); }
  private seededScore(id: number, seed: number): number { let value = (id + 1) ^ (seed * 2654435761); value = Math.imul(value ^ (value >>> 16), 2246822507); value = Math.imul(value ^ (value >>> 13), 3266489909); return (value ^ (value >>> 16)) >>> 0; }
  private responseLagFor(droneId: number): number { const scenario = this.config.responseLag; if (!scenario?.enabled) return 0; if (!this.affectedResponseLag.has(droneId) || this.simulationTime < scenario.changeTime || (scenario.recoveryTime !== undefined && this.simulationTime >= scenario.recoveryTime)) return Math.max(0, scenario.nominalLag); return Math.max(0, scenario.degradedLag); }
  private checkInvariants(drone: DroneState, parameters: SimulationParameters): void { const finite = [drone.position.x, drone.position.y, drone.velocity.x, drone.velocity.y, drone.acceleration.x, drone.acceleration.y].every(Number.isFinite); if (!finite || magnitude(drone.velocity) > parameters.maxSpeed + 1e-6 || magnitude(drone.acceleration) > parameters.maxAcceleration + 1e-6) console.warn(`Experiment invariant violation for drone ${drone.id}.`); }
  private resolveWalls(drone: DroneState): void {
    for (const wall of this.config.mapSnapshot.obstacles) {
      const geometry = circleRectangleGeometry(drone.position, DRONE_BODY_RADIUS, wall);
      if (!geometry.contact) continue;
      if (geometry.penetrationDepth > 0) drone.position = geometry.correctedCenter;
      const inwardSpeed = dot(drone.velocity, geometry.normal);
      if (inwardSpeed < 0) drone.velocity = subtract(drone.velocity, multiply(geometry.normal, inwardSpeed));
      const key = `${drone.id}:${wall.id}`;
      const isNewContact = !this.wallContacts.has(key) && !this.nextWallContacts.has(key);
      this.nextWallContacts.add(key);
      if (isNewContact) this.wallCollisionCount += 1;
    }
  }
  private applyWorldBoundary(drone: DroneState): void { const w = this.config.mapSnapshot.world; if (drone.position.x < DRONE_BODY_RADIUS && drone.velocity.x < 0) drone.velocity.x = 0; if (drone.position.x > w.width - DRONE_BODY_RADIUS && drone.velocity.x > 0) drone.velocity.x = 0; if (drone.position.y < DRONE_BODY_RADIUS && drone.velocity.y < 0) drone.velocity.y = 0; if (drone.position.y > w.height - DRONE_BODY_RADIUS && drone.velocity.y > 0) drone.velocity.y = 0; drone.position.x = Math.max(DRONE_BODY_RADIUS, Math.min(w.width - DRONE_BODY_RADIUS, drone.position.x)); drone.position.y = Math.max(DRONE_BODY_RADIUS, Math.min(w.height - DRONE_BODY_RADIUS, drone.position.y)); }
  private nearPreviousWallContact(key: string): boolean { const separator = key.indexOf(':'); const drone = this.drones[Number(key.slice(0, separator))]; const wall = this.config.mapSnapshot.obstacles.find((item) => item.id === key.slice(separator + 1)); return Boolean(drone && wall && circleRectangleGeometry(drone.position, DRONE_BODY_RADIUS, wall).clearance <= CIRCLE_RECTANGLE_EPSILON); }
  private updateDroneProgress(goal: MapRectangle): void { const transit = this.zoneFor('transitZoneId'); for (const drone of this.drones) { const state = this.droneStates[drone.id]; const inTransit = inside(drone.position, transit); if (inTransit && state.enteredBottleneckAt === undefined) state.enteredBottleneckAt = this.simulationTime; if (!inTransit && state.enteredBottleneckAt !== undefined && state.exitedBottleneckAt === undefined) state.exitedBottleneckAt = this.simulationTime; const bodyTouchesGoal = drone.position.x >= goal.x - DRONE_BODY_RADIUS && drone.position.x <= goal.x + goal.width + DRONE_BODY_RADIUS && drone.position.y >= goal.y - DRONE_BODY_RADIUS && drone.position.y <= goal.y + goal.height + DRONE_BODY_RADIUS; if (!this.reached.has(drone.id) && bodyTouchesGoal) { this.reached.add(drone.id); this.assignGoalParkingTarget(drone, goal); state.reachedGoalAt = this.simulationTime; this.lastProgressTime = this.simulationTime; const percent = this.reached.size / this.drones.length * 100; for (const threshold of [50, 90, 100] as const) if (percent >= threshold && this.thresholds[threshold] === undefined) this.thresholds[threshold] = this.simulationTime; } } }
  private zoneFor(key: keyof ExperimentConfig['mission']['phaseZones']): MapRectangle | undefined { const id = this.config.mission.phaseZones[key]; return this.config.mapSnapshot.measurementZones.find((zone) => zone.id === id); }
  private updatePhase(): void { const entered = this.droneStates.filter((state) => state.enteredBottleneckAt !== undefined).length; const exited = this.droneStates.filter((state) => state.exitedBottleneckAt !== undefined).length; const insideTransit = this.drones.some((drone) => inside(drone.position, this.zoneFor('transitZoneId'))); let next: BottleneckPhase = 'APPROACH'; if (exited > 0 && !insideTransit) next = 'REFORMATION'; else if (insideTransit) next = 'TRANSIT'; else if (entered > 0) next = 'ENTRY'; if (next !== this.phase) { this.phase = next; if (next === 'ENTRY') this.phaseTiming.entryStart ??= this.simulationTime; if (next === 'TRANSIT') this.phaseTiming.transitStart ??= this.simulationTime; if (next === 'REFORMATION') this.phaseTiming.reformationStart ??= this.simulationTime; } }
  private updateCollisions(): void { const current = new Set<string>(); const episodes = new Set(this.activeContacts); const realCurrent = new Set<string>(); const realEpisodes = new Set(this.activeRealContacts); const separation = new Set<string>(); const collisionThreshold = collisionCenterDistance(this.config.parameters.collisionDistance); const releaseThreshold = collisionThreshold + 0.05; const realThreshold = DRONE_BODY_RADIUS * 2; const realReleaseThreshold = realThreshold + 0.02; const separationThreshold = this.config.parameters.separationDistance; for (let i = 0; i < this.drones.length; i += 1) for (let j = i + 1; j < this.drones.length; j += 1) { const gap = distance(this.drones[i].position, this.drones[j].position); const key = `${i}:${j}`; if (gap < separationThreshold) { separation.add(key); if (!this.activeSeparationViolations.has(key)) this.separationViolationCount += 1; } if (gap < collisionThreshold) { current.add(key); if (!episodes.has(key)) this.collisionCount += 1; episodes.add(key); } else if (gap > releaseThreshold) episodes.delete(key); if (gap <= realThreshold) { realCurrent.add(key); if (!realEpisodes.has(key)) { this.realCollisionCount += 1; this.recordCollisionFlash('DRONE', multiply(add(this.drones[i].position, this.drones[j].position), 0.5)); } realEpisodes.add(key); } else if (gap > realReleaseThreshold) realEpisodes.delete(key); } this.currentDroneContacts = current; this.activeContacts = episodes; this.currentRealContacts = realCurrent; this.activeRealContacts = realEpisodes; this.activeSeparationViolations = separation; this.collisionFlashes = this.collisionFlashes.filter((flash) => flash.expiresAt >= this.simulationTime); }
  private recordCollisionFlash(kind: CollisionFlash['kind'], position: Vector2): void { this.collisionFlashes.push({ kind, position: { ...position }, startedAt: this.simulationTime, expiresAt: this.simulationTime + COLLISION_FLASH_DURATION }); }
  private resolveDroneSeparation(): void {
    const desired = collisionCenterDistance(this.config.parameters.collisionDistance);
    for (let iteration = 0; iteration < 4; iteration += 1) {
      for (let left = 0; left < this.drones.length; left += 1) {
        for (let right = left + 1; right < this.drones.length; right += 1) {
          const a = this.drones[left]; const b = this.drones[right]; const delta = subtract(b.position, a.position); const gap = magnitude(delta);
          if (gap >= desired) continue;
          const normal = gap > 1e-8 ? divide(delta, gap) : normalize({ x: ((left + right) % 2 ? 1 : -1), y: ((left * 31 + right) % 2 ? 1 : -1) });
          const correction = multiply(normal, Math.min(0.025, (desired - gap) * 0.5));
          const proposedA = subtract(a.position, correction); const proposedB = add(b.position, correction); const blockA = this.positionBlocked(proposedA); const blockB = this.positionBlocked(proposedB);
          if (!blockA && !blockB) { a.position = proposedA; b.position = proposedB; }
          else if (blockA && !blockB) b.position = add(b.position, multiply(correction, 2));
          else if (!blockA && blockB) a.position = subtract(a.position, multiply(correction, 2));
          const closingSpeed = (b.velocity.x - a.velocity.x) * normal.x + (b.velocity.y - a.velocity.y) * normal.y;
          if (closingSpeed < 0) { const impulse = multiply(normal, closingSpeed * 0.5); a.velocity = add(a.velocity, impulse); b.velocity = subtract(b.velocity, impulse); }
          this.applyWorldBoundary(a); this.applyWorldBoundary(b); this.resolveWalls(a); this.resolveWalls(b);
        }
      }
    }
  }
  private positionBlocked(position: Vector2): boolean { const world = this.config.mapSnapshot.world; if (position.x < DRONE_BODY_RADIUS || position.y < DRONE_BODY_RADIUS || position.x > world.width - DRONE_BODY_RADIUS || position.y > world.height - DRONE_BODY_RADIUS) return true; return this.config.mapSnapshot.obstacles.some((wall) => circleRectangleGeometry(position, DRONE_BODY_RADIUS, wall).contact); }
  private makeTimePoint(): ExperimentTimePoint {
    const drones = this.drones;
    const sensing = buildSensingGraph(drones, this.config.parameters.sensingRange);
    const sensingComponents = findConnectedComponents(sensing.adjacency);
    const communication = buildCommunicationGraph(drones, this.config.parameters.communicationRange);
    const speeds = drones.map((drone) => magnitude(drone.velocity));
    const crowdCounts = drones.map(() => 0);
    const crowdingRadius = DRONE_BODY_DIAMETER * 3;
    let min = Infinity; let pairSum = 0; let pairs = 0; let nearestSum = 0;
    for (let i = 0; i < drones.length; i += 1) {
      let nearest = Infinity;
      for (let j = i + 1; j < drones.length; j += 1) {
        const gap = distance(drones[i].position, drones[j].position);
        min = Math.min(min, gap); nearest = Math.min(nearest, gap); pairSum += gap; pairs += 1;
        if (gap <= crowdingRadius) { crowdCounts[i] += 1; crowdCounts[j] += 1; }
      }
      for (let j = 0; j < i; j += 1) nearest = Math.min(nearest, distance(drones[i].position, drones[j].position));
      if (Number.isFinite(nearest)) nearestSum += nearest;
    }
    const heading = drones.reduce((sum, drone) => add(sum, normalize(drone.velocity)), zero());
    const largest = communication.components.reduce((value, component) => Math.max(value, component.length), 0);
    const centroid = divide(drones.reduce((sum, drone) => add(sum, drone.position), zero()), Math.max(1, drones.length));
    const avgSpeed = speeds.reduce((a, b) => a + b, 0) / Math.max(1, speeds.length);
    const speedVariance = speeds.reduce((sum, speed) => sum + (speed - avgSpeed) ** 2, 0) / Math.max(1, speeds.length);
    const metricRoute = this.metricRoute();
    const projections = drones.map((drone) => projectOnRoute(drone.position, metricRoute));
    const longitudinalVelocities = drones.map((drone, index) => projections[index] ? dot(drone.velocity, projections[index]!.tangent) : 0);
    const longitudinalPositions = projections.map((projection) => projection?.progress ?? 0);
    const lateralPositions = drones.map((drone, index) => {
      const projection = projections[index];
      if (!projection) return 0;
      const normal = { x: -projection.tangent.y, y: projection.tangent.x };
      return dot(subtract(drone.position, projection.point), normal);
    });
    const average = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / Math.max(1, values.length);
    const standardDeviation = (values: number[]) => { const centre = average(values); return Math.sqrt(average(values.map((value) => (value - centre) ** 2))); };
    const meanLongitudinalSpeed = average(longitudinalVelocities);
    const longitudinalSpread = standardDeviation(longitudinalPositions);
    const lateralSpread = standardDeviation(lateralPositions);
    const meanProgress = average(projections.map((projection) => projection && projection.totalLength > 1e-8 ? projection.progress / projection.totalLength : 0));
    const crowding = average(crowdCounts);
    const largestSensingComponent = sensingComponents.reduce((value, component) => Math.max(value, component.length), 0);
    const fragmentation = drones.length > 1 ? 1 - largestSensingComponent / drones.length : 0;
    const nearest = drones.length > 1 ? nearestSum / drones.length : Number.NaN;
    const nominalSpeed = Math.max(1e-8, this.config.parameters.maxSpeed);
    const normalizedMinimumDistance = Number.isFinite(min) ? min / DRONE_BODY_DIAMETER : Number.NaN;
    const normalizedNearest = Number.isFinite(nearest) ? nearest / DRONE_BODY_DIAMETER : Number.NaN;
    return {
      time: this.simulationTime, phase: this.phase, goalReachedCount: this.reached.size,
      connectedComponents: communication.components.length,
      isolatedDrones: communication.adjacency.filter((neighbors) => neighbors.length === 0).length,
      largestComponentPercent: drones.length ? largest / drones.length * 100 : 100,
      averageCommunicationDegree: communication.adjacency.reduce((sum, list) => sum + list.length, 0) / Math.max(1, drones.length),
      averageSensingDegree: sensing.adjacency.reduce((sum, list) => sum + list.length, 0) / Math.max(1, drones.length),
      alignment: drones.length ? magnitude(heading) / drones.length : 1,
      collisionCount: this.collisionCount + this.wallCollisionCount,
      realCollisionCount: this.realCollisionCount,
      separationViolationCount: this.separationViolationCount,
      wallCollisionCount: this.wallCollisionCount,
      swarmSpread: Math.sqrt(drones.reduce((sum, drone) => sum + distance(drone.position, centroid) ** 2, 0) / Math.max(1, drones.length)),
      averageSwarmSpeed: avgSpeed, speedVariance, meanLongitudinalSpeed, longitudinalSpread, lateralSpread, crowding, meanProgress, fragmentation,
      normalizedAverageSpeed: avgSpeed / nominalSpeed,
      normalizedSpeedVariance: speedVariance / nominalSpeed ** 2,
      normalizedMeanLongitudinalSpeed: meanLongitudinalSpeed / nominalSpeed,
      normalizedMinimumInterDroneDistance: normalizedMinimumDistance,
      normalizedAverageNearestNeighborDistance: normalizedNearest,
      normalizedLongitudinalSpread: longitudinalSpread / DRONE_BODY_DIAMETER,
      normalizedLateralSpread: lateralSpread / DRONE_BODY_DIAMETER,
      currentCommand: this.currentSharedCommand,
      previousCommand: this.previousSharedCommand,
      maximumObservedSpeed: Math.max(0, ...speeds),
      minimumInterDroneDistance: Number.isFinite(min) ? min : Number.NaN,
      averagePairwiseDistance: pairs ? pairSum / pairs : Number.NaN,
      averageNearestNeighborDistance: nearest,
      zoneOccupancy: Object.fromEntries(this.config.mapSnapshot.measurementZones.map((zone) => [zone.id, drones.filter((drone) => inside(drone.position, zone)).length])),
      averageZoneSpeed: Object.fromEntries(this.config.mapSnapshot.measurementZones.map((zone) => { const members = drones.filter((drone) => inside(drone.position, zone)); return [zone.id, members.length ? members.reduce((sum, drone) => sum + magnitude(drone.velocity), 0) / members.length : 0]; })),
      dronePositions: drones.map((drone) => ({ droneId: drone.id, x: drone.position.x, y: drone.position.y })),
    };
  }
  private sample(): void { const point = this.makeTimePoint(); this.timeSeries.push(point); this.previousSharedCommand = this.currentSharedCommand; const a = this.accumulator; a.samples += 1; a.speedSum += point.averageSwarmSpeed; a.alignmentSum += point.alignment; a.communicationDegreeSum += point.averageCommunicationDegree; a.sensingDegreeSum += point.averageSensingDegree; a.maxComponents = Math.max(a.maxComponents, point.connectedComponents); a.minLargestPercent = Math.min(a.minLargestPercent, point.largestComponentPercent); a.maxObservedSpeed = Math.max(a.maxObservedSpeed, point.maximumObservedSpeed); a.minAverageSpeed = Math.min(a.minAverageSpeed, point.averageSwarmSpeed); if (Number.isFinite(point.minimumInterDroneDistance)) { a.minDistance = Math.min(a.minDistance, point.minimumInterDroneDistance); if (point.minimumInterDroneDistance < this.config.parameters.separationDistance) a.timeBelowSeparationDistance += 1 / this.config.metricsSamplingHz; if (point.minimumInterDroneDistance < collisionCenterDistance(this.config.parameters.collisionDistance)) a.timeBelowCollisionDistance += 1 / this.config.metricsSamplingHz; } if (Number.isFinite(point.averagePairwiseDistance)) { a.pairwiseSum += point.averagePairwiseDistance; a.pairwiseSamples += 1; } if (Number.isFinite(point.averageNearestNeighborDistance)) { a.nearestSum += point.averageNearestNeighborDistance; a.nearestSamples += 1; } }
  private phaseMetrics(phase: Exclude<BottleneckPhase, 'COMPLETED'>): ExperimentResult['phases']['approach'] {
    const points = this.timeSeries.filter((point) => point.phase === phase);
    if (!points.length) return {};
    const average = (selector: (point: ExperimentTimePoint) => number) => points.reduce((sum, point) => sum + selector(point), 0) / points.length;
    return {
      duration: points.length / this.config.metricsSamplingHz,
      averageSpeed: average((point) => point.averageSwarmSpeed),
      maximumObservedSpeed: Math.max(...points.map((point) => point.maximumObservedSpeed)),
      minimumInterDroneDistance: Math.min(...points.map((point) => point.minimumInterDroneDistance).filter(Number.isFinite)),
      averagePairwiseDistance: average((point) => Number.isFinite(point.averagePairwiseDistance) ? point.averagePairwiseDistance : 0),
      averageNearestNeighborDistance: average((point) => Number.isFinite(point.averageNearestNeighborDistance) ? point.averageNearestNeighborDistance : 0),
      timeBelowSeparationDistance: points.filter((point) => point.minimumInterDroneDistance < this.config.parameters.separationDistance).length / this.config.metricsSamplingHz,
      timeBelowCollisionDistance: points.filter((point) => point.minimumInterDroneDistance < collisionCenterDistance(this.config.parameters.collisionDistance)).length / this.config.metricsSamplingHz,
      averageAlignment: average((point) => point.alignment),
      swarmSpread: average((point) => point.swarmSpread ?? 0),
      speedVariance: average((point) => point.speedVariance),
      meanLongitudinalSpeed: average((point) => point.meanLongitudinalSpeed),
      longitudinalSpread: average((point) => point.longitudinalSpread),
      lateralSpread: average((point) => point.lateralSpread),
      crowding: average((point) => point.crowding),
      meanProgress: average((point) => point.meanProgress),
      fragmentation: average((point) => point.fragmentation),
      averageCommunicationDegree: average((point) => point.averageCommunicationDegree),
      averageSensingDegree: average((point) => point.averageSensingDegree),
      averageConnectedComponents: average((point) => point.connectedComponents),
      minimumLargestComponentPercent: Math.min(...points.map((point) => point.largestComponentPercent)),
      collisions: points[points.length - 1].collisionCount - points[0].collisionCount,
      realCollisions: points[points.length - 1].realCollisionCount - points[0].realCollisionCount,
    };
  }
  private zoneMetrics(): ExperimentResult['summary']['zones'] {
    return Object.fromEntries(this.config.mapSnapshot.measurementZones.map((zone) => {
      const occupancy = this.timeSeries.map((point) => point.zoneOccupancy[zone.id] ?? 0);
      const speeds = this.timeSeries.map((point) => point.averageZoneSpeed[zone.id] ?? 0).filter((speed, index) => occupancy[index] > 0);
      const traversals = this.droneStates.filter((state) => state.enteredBottleneckAt !== undefined && state.exitedBottleneckAt !== undefined).map((state) => state.exitedBottleneckAt! - state.enteredBottleneckAt!);
      const sorted = [...traversals].sort((a, b) => a - b);
      return [zone.id, {
        entered: this.droneStates.filter((state) => state.enteredBottleneckAt !== undefined).length,
        exited: this.droneStates.filter((state) => state.exitedBottleneckAt !== undefined).length,
        averageTraversalTime: traversals.length ? traversals.reduce((sum, value) => sum + value, 0) / traversals.length : undefined,
        medianTraversalTime: sorted.length ? sorted[Math.floor(sorted.length / 2)] : undefined,
        maxTraversalTime: traversals.length ? Math.max(...traversals) : undefined,
        averageSpeed: speeds.length ? speeds.reduce((sum, value) => sum + value, 0) / speeds.length : undefined,
        peakSpeed: speeds.length ? Math.max(...speeds) : undefined,
        averageOccupancy: occupancy.length ? occupancy.reduce((sum, value) => sum + value, 0) / occupancy.length : 0,
        maxOccupancy: occupancy.length ? Math.max(...occupancy) : 0,
        averageDensity: occupancy.length ? occupancy.reduce((sum, value) => sum + value / Math.max(1e-8, zone.width * zone.height), 0) / occupancy.length : 0,
        peakDensity: occupancy.length ? Math.max(...occupancy) / Math.max(1e-8, zone.width * zone.height) : 0,
      }];
    }));
  }
  private updateHumanMetrics(leashDistance: number, force: number, threshold: number): void { this.humanSamples += 1; this.humanMetrics.averageLeashDistance += leashDistance; this.humanMetrics.maxLeashDistance = Math.max(this.humanMetrics.maxLeashDistance, leashDistance); this.humanMetrics.averageGuidanceForce += force; this.humanMetrics.peakGuidanceForce = Math.max(this.humanMetrics.peakGuidanceForce, force); if (force > threshold) this.humanMetrics.interventionTime += EXPERIMENT_FIXED_DT; }
  private finalHumanMetrics(): HumanInteractionMetrics { const value = { ...this.humanMetrics }; value.averageLeashDistance /= Math.max(1, this.humanSamples); value.averageGuidanceForce /= Math.max(1, this.humanSamples); return value; }
}
