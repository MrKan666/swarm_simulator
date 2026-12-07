import type { DroneState } from '../Drone';
import type { Vector2 } from '../../types/simulation';

export interface AxisAlignedObstacle {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface LocalControlConfig {
  maxAcceleration: number;
  maxSpeed: number;
  droneRadius: number;
  separationRadius: number;
  collisionSafetyDistance: number;
  /** Required free gap between the drone body and a static surface. */
  obstacleClearance: number;
  /** Maximum distance at which static obstacles are locally perceived. */
  sensingRange: number;
  collisionTimeHorizon: number;
  maxObstacleAcceleration: number;
  maxPredictiveAvoidanceAcceleration: number;
  maxSeparationAcceleration: number;
  goalAcceleration: number;
  maxAlignmentAcceleration: number;
  maxCohesionAcceleration: number;
  arrivalRadius: number;
  stopRadius: number;
  humanInput: number;
  /** Intermediate checkpoints use full navigation; only the final area uses arrival braking. */
  arrivalEnabled?: boolean;
}

export interface SteeringDebugComponents {
  obstacleRepulsion: Vector2;
  predictiveAvoidance: Vector2;
  droneRepulsion: Vector2;
  goalDrive: Vector2;
  alignment: Vector2;
  cohesion: Vector2;
  finalAcceleration: Vector2;
  velocity: Vector2;
  neighborCount: number;
  nearestDroneDistance: number;
  nearestObstacleDistance: number;
  distanceToGoal: number;
}

export interface LocalControlResult {
  acceleration: Vector2;
  debugComponents: SteeringDebugComponents;
  reachedGoal: boolean;
}

export interface CollisionAvoidanceStrategy {
  compute(drone: DroneState, neighbors: DroneState[], config: LocalControlConfig): Vector2;
}
