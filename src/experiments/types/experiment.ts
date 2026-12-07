import type { ExperimentMap } from '../maps/mapTypes';
import type { SteeringDebugComponents } from '../../simulation/steering/types';
import type { Vector2 } from '../../types/simulation';

export type ExperimentAlgorithm = 'BOIDS' | 'COUZIN';
export type ExperimentControlMode = 'AUTONOMOUS' | 'HUMAN_SWARM_LEASH';
/** Continuous normalized goal command. Research grids belong in manifests, not the engine. */
export type SharedCommand = number;
export type BottleneckPhase = 'APPROACH' | 'ENTRY' | 'TRANSIT' | 'REFORMATION' | 'COMPLETED';
export type ActiveBottleneckPhase = Exclude<BottleneckPhase, 'COMPLETED'>;
export type ExperimentRunStatus = 'READY' | 'RUNNING' | 'PAUSED' | 'COMPLETED' | 'TIMEOUT' | 'STOPPED' | 'FAILED';
export type MetricCategory = 'TASK' | 'FLOW' | 'SPEED' | 'DISTANCE' | 'DENSITY' | 'COLLISIONS' | 'COLLECTIVE_BEHAVIOR' | 'CONNECTIVITY' | 'SENSING' | 'HUMAN_INTERACTION';

export interface BoidsExperimentParameters {
  maxSpeed: number;
  maxAcceleration: number;
  sensingRange: number;
  communicationRange: number;
  separationDistance: number;
  /** Required free gap between a drone body and a static obstacle surface. */
  obstacleClearance: number;
  /** Additional free space between 0.44 m diameter drone bodies, in metres. */
  collisionDistance: number;
  separationWeight: number;
  alignmentWeight: number;
  cohesionWeight: number;
}

export interface HumanLeashParameters {
  stiffness: number;
  damping: number;
  influenceWeight: number;
  interventionForceThreshold: number;
}

export interface ResponseLagScenario {
  enabled: boolean;
  nominalLag: number;
  affectedFraction: number;
  degradedLag: number;
  changeTime: number;
  recoveryTime?: number;
  /** Optional independent seed for deterministic affected-subset selection. */
  subsetSeed?: number;
  /** Optional explicit affected subset; when present it takes precedence over affectedFraction. */
  affectedDroneIds?: number[];
}

/** Optional assignments keep phase semantics out of map geometry. */
export interface PhaseZoneAssignment {
  approachZoneId?: string;
  entryZoneId?: string;
  transitZoneId?: string;
  reformationZoneId?: string;
}

export interface ExperimentMission {
  goalZoneId: string;
  phaseZones: PhaseZoneAssignment;
}

/** Thresholds remain optional until a study defines its recovery criterion. */
export interface ReformationCondition {
  alignmentThreshold?: number;
  largestComponentPercentThreshold?: number;
  stabilityDuration?: number;
}

export interface ExperimentConfig {
  id: string;
  name: string;
  mapId: string;
  mapSnapshot: ExperimentMap;
  algorithm: ExperimentAlgorithm;
  seed: number;
  droneCount: number;
  durationLimit: number;
  parameters: BoidsExperimentParameters;
  sharedCommand: SharedCommand;
  humanAccelerationScale: number;
  spawnWarmupDuration: number;
  responseLag: ResponseLagScenario;
  mission: ExperimentMission;
  controlMode: ExperimentControlMode;
  humanLeash?: HumanLeashParameters;
  reformationCondition?: ReformationCondition;
  goalCompletionTarget: number;
  noProgressTimeout?: number;
  metricsSamplingHz: number;
  selectedMetrics: MetricCategory[];
  retainRawTimeSeries: boolean;
}

export interface InitialDroneState {
  droneId: number;
  position: { x: number; y: number };
  velocity: { x: number; y: number };
}

export interface InitialStateSnapshot {
  seed: number;
  drones: InitialDroneState[];
  spawnZoneId: string;
  generatorVersion: number;
}

export interface PhaseTiming {
  approachStart: number;
  entryStart?: number;
  transitStart?: number;
  reformationStart?: number;
  completedAt?: number;
}

export interface DroneExperimentState {
  droneId: number;
  routeWaypointIndex: number;
  enteredBottleneckAt?: number;
  exitedBottleneckAt?: number;
  reachedGoalAt?: number;
  distanceTraveled: number;
  averageSpeed?: number;
  maximumObservedSpeed: number;
}

export interface ExperimentRuntimeState {
  experimentId: string;
  currentPhase: BottleneckPhase;
  phaseTiming: PhaseTiming;
  drones: Record<number, DroneExperimentState>;
}

export interface HumanInteractionMetrics {
  interventionTime: number;
  averageLeashDistance: number;
  maxLeashDistance: number;
  averageGuidanceForce: number;
  peakGuidanceForce: number;
  handleTravelDistance: number;
}

export interface ExperimentPhaseMetrics {
  duration?: number;
  averageSpeed?: number;
  maximumObservedSpeed?: number;
  minimumInterDroneDistance?: number;
  averagePairwiseDistance?: number;
  averageNearestNeighborDistance?: number;
  timeBelowSeparationDistance?: number;
  timeBelowCollisionDistance?: number;
  averageAlignment?: number;
  swarmSpread?: number;
  speedVariance?: number;
  meanLongitudinalSpeed?: number;
  longitudinalSpread?: number;
  lateralSpread?: number;
  crowding?: number;
  meanProgress?: number;
  fragmentation?: number;
  averageCommunicationDegree?: number;
  averageSensingDegree?: number;
  averageConnectedComponents?: number;
  minimumLargestComponentPercent?: number;
  collisions?: number;
  realCollisions?: number;
  averageDensity?: number;
  peakDensity?: number;
  averageOccupancy?: number;
  peakOccupancy?: number;
  entryRate?: number;
  averageWaitingTime?: number;
  jamDuration?: number;
  human?: HumanInteractionMetrics;
}

export interface ZoneSummaryMetrics {
  entered: number;
  exited: number;
  averageTraversalTime?: number;
  medianTraversalTime?: number;
  maxTraversalTime?: number;
  averageSpeed?: number;
  minimumAverageSpeed?: number;
  peakSpeed?: number;
  averageOccupancy?: number;
  maxOccupancy?: number;
  averageDensity?: number;
  peakDensity?: number;
  throughput?: number;
  averageThroughput?: number;
  peakThroughput?: number;
  collisions?: number;
}

export interface ExperimentSummaryMetrics {
  completionTime?: number;
  timeTo50Percent?: number;
  timeTo90Percent?: number;
  timeTo100Percent?: number;
  dronesReachedGoal: number;
  goalCompletionPercent: number;
  totalCollisions: number;
  droneCollisions: number;
  realDroneCollisions: number;
  separationViolations: number;
  wallCollisions: number;
  averageSwarmSpeed: number;
  maximumObservedSpeed: number;
  minimumAverageSpeed: number;
  minimumInterDroneDistance: number;
  averagePairwiseDistance: number;
  averageNearestNeighborDistance: number;
  timeBelowSeparationDistance: number;
  timeBelowCollisionDistance: number;
  averageAlignment: number;
  averageSpeedVariance: number;
  averageMeanLongitudinalSpeed: number;
  averageLongitudinalSpread: number;
  averageLateralSpread: number;
  averageCrowding: number;
  averageProgress: number;
  averageFragmentation: number;
  totalDistanceTraveled: number;
  initialSpawnDensity: number;
  globalFreeAreaDensity: number;
  averageObservedZoneDensity: number;
  peakObservedZoneDensity: number;
  collisionEventsPerDrone: number;
  collisionEventsPerMeter: number;
  separationEventsPerDrone: number;
  averageNormalizedSpeed: number;
  averageNormalizedSpeedVariance: number;
  averageNormalizedMeanLongitudinalSpeed: number;
  averageNormalizedMinimumInterDroneDistance: number;
  averageNormalizedAverageNearestNeighborDistance: number;
  averageNormalizedLongitudinalSpread: number;
  averageNormalizedLateralSpread: number;
  averageCommunicationDegree: number;
  averageSensingDegree: number;
  maxConnectedComponents: number;
  minimumLargestComponentPercent: number;
  reformationTime?: number;
  algebraicConnectivity?: number;
  humanInteraction?: HumanInteractionMetrics;
  zones: Record<string, ZoneSummaryMetrics>;
}

export interface HumanInteractionTimePoint {
  handlePosition: { x: number; y: number };
  centroidPosition: { x: number; y: number };
  leashDistance: number;
  guidanceForce: number;
  interventionActive: boolean;
}

export interface ExperimentTimePoint {
  time: number;
  phase: BottleneckPhase;
  goalReachedCount: number;
  connectedComponents: number;
  isolatedDrones: number;
  largestComponentPercent: number;
  averageCommunicationDegree: number;
  averageSensingDegree: number;
  alignment: number;
  collisionCount: number;
  realCollisionCount: number;
  separationViolationCount: number;
  wallCollisionCount: number;
  swarmSpread?: number;
  averageSwarmSpeed: number;
  speedVariance: number;
  meanLongitudinalSpeed: number;
  longitudinalSpread: number;
  lateralSpread: number;
  crowding: number;
  meanProgress: number;
  /** Fraction outside the largest sensing-connected component: 1 - L_sense / N. */
  fragmentation: number;
  normalizedAverageSpeed: number;
  normalizedSpeedVariance: number;
  normalizedMeanLongitudinalSpeed: number;
  normalizedMinimumInterDroneDistance: number;
  normalizedAverageNearestNeighborDistance: number;
  normalizedLongitudinalSpread: number;
  normalizedLateralSpread: number;
  currentCommand: SharedCommand;
  previousCommand: SharedCommand;
  maximumObservedSpeed: number;
  minimumInterDroneDistance: number;
  averagePairwiseDistance: number;
  averageNearestNeighborDistance: number;
  zoneOccupancy: Record<string, number>;
  averageZoneSpeed: Record<string, number>;
  dronePositions: Array<{ droneId: number; x: number; y: number }>;
  human?: HumanInteractionTimePoint;
}

export interface ExperimentResult {
  experimentId: string;
  status: Exclude<ExperimentRunStatus, 'READY' | 'RUNNING' | 'PAUSED'>;
  startedAt?: string;
  simulationDuration: number;
  phaseTiming: PhaseTiming;
  droneStates: DroneExperimentState[];
  phases: Record<Lowercase<ActiveBottleneckPhase>, ExperimentPhaseMetrics>;
  summary: ExperimentSummaryMetrics;
  timeSeries: ExperimentTimePoint[];
}

export interface ExperimentLiveMetrics {
  simulationTime: number;
  phase: BottleneckPhase;
  reachedGoal: number;
  goalCompletionPercent: number;
  averageSwarmSpeed: number;
  speedVariance: number;
  meanLongitudinalSpeed: number;
  longitudinalSpread: number;
  lateralSpread: number;
  crowding: number;
  meanProgress: number;
  /** Fraction outside the largest sensing-connected component: 1 - L_sense / N. */
  fragmentation: number;
  normalizedAverageSpeed: number;
  normalizedSpeedVariance: number;
  normalizedMeanLongitudinalSpeed: number;
  normalizedMinimumInterDroneDistance: number;
  normalizedAverageNearestNeighborDistance: number;
  normalizedLongitudinalSpread: number;
  normalizedLateralSpread: number;
  previousCommand: SharedCommand;
  maximumObservedSpeed: number;
  minimumInterDroneDistance: number;
  averagePairwiseDistance: number;
  averageNearestNeighborDistance: number;
  alignment: number;
  connectedComponents: number;
  isolatedDrones: number;
  largestComponentPercent: number;
  averageCommunicationDegree: number;
  averageSensingDegree: number;
  collisions: number;
  realCollisions: number;
  totalCollisions: number;
  activeDroneContacts: number;
  activeRealContacts: number;
  activeSeparationViolations: number;
  activeWallContacts: number;
  separationViolations: number;
  wallCollisions: number;
  humanForce: number;
  leashDistance: number;
  sharedCommand: SharedCommand;
  averageAcceleration: number;
  peakAcceleration: number;
  averageCohesionRequest: number;
  activeCohesionDrones: number;
}

export interface ScientificProvenance {
  schemaVersion: number;
  appVersion: string;
  algorithmVersion: string;
  generatorVersion: number;
  mapHash: string;
  configHash: string;
  createdAt: string;
  fixedTimeStep: number;
  metricsSamplingHz: number;
  userAgent: string;
  wallClockDuration: number;
  finishReason: string;
  warnings: string[];
}

export interface StoredExperimentRun {
  id: string;
  campaignId?: string;
  pairId?: string;
  conditionId?: string;
  repetition?: number;
  config: ExperimentConfig;
  initialState: InitialStateSnapshot;
  status: ExperimentResult['status'];
  result: ExperimentResult;
  liveSummary: ExperimentLiveMetrics;
  provenance: ScientificProvenance;
}

export type CampaignStatus = 'DRAFT' | 'RUNNING' | 'PAUSED' | 'COMPLETED' | 'CANCELLED' | 'FAILED';

export interface ExperimentCampaign {
  id: string;
  name: string;
  status: CampaignStatus;
  createdAt: string;
  updatedAt: string;
  totalRuns: number;
  completedRuns: number;
  failedRuns: number;
  runIds: string[];
  parameterGrid: {
    mapIds: string[];
    droneCounts: number[];
    desiredSpeeds: number[];
    maxAccelerations: number[];
    sharedCommands: SharedCommand[];
    separationDistances: number[];
    separationWeights: number[];
    sensingRanges: number[];
    communicationRanges: number[];
    collisionDistances: number[];
    obstacleClearances: number[];
    alignmentWeights: number[];
    cohesionWeights: number[];
    nominalLags: number[];
    degradedLags: number[];
    affectedFractions: number[];
    changeTimes: number[];
    recoveryTimes: Array<number | null>;
    seeds: number[];
    repetitions: number;
    pairedComparison: boolean;
  };
}

export interface SnapshotSteeringDebugComponentsV1 extends Omit<SteeringDebugComponents, 'nearestDroneDistance' | 'nearestObstacleDistance'> {
  nearestDroneDistance: number | null;
  nearestObstacleDistance: number | null;
}

export interface ExperimentSnapshotDroneV1 {
  id: number;
  position: Vector2;
  velocity: Vector2;
  acceleration: Vector2;
  controlDebug?: SnapshotSteeringDebugComponentsV1;
}

export interface SnapshotAccumulatorV1 {
  samples: number;
  speedSum: number;
  alignmentSum: number;
  communicationDegreeSum: number;
  sensingDegreeSum: number;
  maxComponents: number;
  minLargestPercent: number;
  maxObservedSpeed: number;
  minAverageSpeed: number | null;
  minDistance: number | null;
  pairwiseSum: number;
  nearestSum: number;
  pairwiseSamples: number;
  nearestSamples: number;
  timeBelowSeparationDistance: number;
  timeBelowCollisionDistance: number;
}

export interface SnapshotExperimentTimePointV1 extends Omit<ExperimentTimePoint,
  'normalizedMinimumInterDroneDistance' | 'normalizedAverageNearestNeighborDistance' |
  'minimumInterDroneDistance' | 'averagePairwiseDistance' | 'averageNearestNeighborDistance'> {
  normalizedMinimumInterDroneDistance: number | null;
  normalizedAverageNearestNeighborDistance: number | null;
  minimumInterDroneDistance: number | null;
  averagePairwiseDistance: number | null;
  averageNearestNeighborDistance: number | null;
}

/** Complete JSON-safe runtime state for an exact same-implementation continuation. */
export interface ExperimentSnapshotV1 {
  version: 1;
  configFingerprint: string;
  mapFingerprint: string;
  initialState: InitialStateSnapshot;
  status: ExperimentRunStatus;
  phase: BottleneckPhase;
  simulationTime: number;
  drones: ExperimentSnapshotDroneV1[];
  droneStates: DroneExperimentState[];
  reachedDroneIds: number[];
  goalParkingTargets: Array<[number, Vector2]>;
  affectedResponseLagDroneIds: number[];
  currentSharedCommand: SharedCommand;
  previousSharedCommand: SharedCommand;
  activeContacts: string[];
  currentDroneContacts: string[];
  activeRealContacts: string[];
  currentRealContacts: string[];
  activeSeparationViolations: string[];
  wallContacts: string[];
  nextWallContacts: string[];
  collisionCount: number;
  realCollisionCount: number;
  separationViolationCount: number;
  wallCollisionCount: number;
  collisionFlashes: Array<{ kind: 'DRONE' | 'WALL'; position: Vector2; startedAt: number; expiresAt: number }>;
  lastProgressTime: number;
  sampleAccumulator: number;
  phaseTiming: PhaseTiming;
  thresholds: Partial<Record<50 | 90 | 100, number>>;
  accumulator: SnapshotAccumulatorV1;
  timeSeries: SnapshotExperimentTimePointV1[];
  handle: Vector2;
  previousHandle: Vector2;
  handleVelocity: Vector2;
  humanHandleActive: boolean;
  humanSamples: number;
  humanMetrics: HumanInteractionMetrics;
}
