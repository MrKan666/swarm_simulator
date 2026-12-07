export interface Vector2 {
  x: number;
  y: number;
}

export type ControlMode = 'AUTONOMOUS' | 'MANUAL';
export type ManualNavigationState = 'IDLE' | 'MOVING' | 'ARRIVED';

export type BoundaryMode = 'repulsion' | 'bounce' | 'wrap';

export interface RuleSettings {
  enabled: boolean;
  weight: number;
}

export interface SimulationParameters {
  droneCount: number;
  desiredSpeed: number;
  maxSpeed: number;
  maxAcceleration: number;
  timeScale: number;
  seed: number;
  communicationRange: number;
  sensingRange: number;
  separationDistance: number;
  /** Additional free space between circular drone bodies, in metres. */
  collisionDistance: number;
  separation: RuleSettings;
  alignment: RuleSettings;
  cohesion: RuleSettings;
  boundaryMode: BoundaryMode;
}

export interface VisualizationSettings {
  communicationLinks: boolean;
  sensingLinks: boolean;
  showLinkDistances: boolean;
  sensingRadius: boolean;
  communicationRadius: boolean;
  velocityVectors: boolean;
  trails: boolean;
  droneIds: boolean;
  connectedComponents: boolean;
}

export interface ComponentSummary {
  id: number;
  size: number;
  percentage: number;
  color: string;
  droneIds: number[];
}

export interface HumanControlGroupSummary {
  id: number;
  droneIds: number[];
  size: number;
  color: string;
  target: Vector2 | null;
  navigationState: ManualNavigationState;
}

export interface SwarmMetrics {
  drones: number;
  manualDrones: number;
  autonomousDrones: number;
  components: number;
  largestComponentPercent: number;
  averageCommunicationNeighbors: number;
  averageSensingNeighbors: number;
  minDistance: number;
  polarization: number;
  collisions: number;
  simulationTime: number;
  componentSummaries: ComponentSummary[];
  humanControlGroups: HumanControlGroupSummary[];
}

export interface DroneInspection {
  id: number;
  position: Vector2;
  velocity: Vector2;
  speed: number;
  sensingNeighbors: number;
  communicationNeighbors: number;
  componentId: number;
  controlMode: ControlMode;
  manualGroupId: number | null;
  navigationState: ManualNavigationState;
  targetDistance: number | null;
}

export interface SelectionSummary {
  count: number;
  label: string;
  manualCount: number;
  autonomousCount: number;
  componentIds: number[];
  centroid: Vector2 | null;
  averageSpeed: number;
  target: Vector2 | null;
  targetDistance: number | null;
  navigationState: ManualNavigationState | null;
  manualGroupId: number | null;
  singleDrone: DroneInspection | null;
}

export const WORLD_WIDTH = 100;
export const WORLD_HEIGHT = 60;

/** Circular footprint used by both simulation engines. */
export const DRONE_BODY_RADIUS = 0.22;
export const DRONE_BODY_DIAMETER = DRONE_BODY_RADIUS * 2;

/** Convert the user-selected body clearance to a centre-to-centre threshold. */
export const collisionCenterDistance = (collisionClearance: number) =>
  DRONE_BODY_DIAMETER + Math.max(0, collisionClearance);

export const DEFAULT_PARAMETERS: SimulationParameters = {
  droneCount: 50,
  desiredSpeed: 1.5,
  maxSpeed: 3,
  maxAcceleration: 2,
  timeScale: 1,
  seed: 42,
  communicationRange: 2,
  sensingRange: 4,
  separationDistance: 1.5,
  collisionDistance: 0.25,
  separation: { enabled: true, weight: 1.5 },
  alignment: { enabled: true, weight: 1 },
  cohesion: { enabled: true, weight: 1 },
  boundaryMode: 'repulsion',
};

export const DEFAULT_VISUALIZATION: VisualizationSettings = {
  communicationLinks: true,
  sensingLinks: false,
  showLinkDistances: true,
  sensingRadius: false,
  communicationRadius: false,
  velocityVectors: false,
  trails: false,
  droneIds: false,
  connectedComponents: true,
};
