import type { DroneState } from '../Drone';
import type { Vector2 } from '../../types/simulation';
import { add, distance, limit, multiply, normalize, subtract, zero } from '../vector';

export interface GoalDriveResult {
  acceleration: Vector2;
  distanceToGoal: number;
  reachedGoal: boolean;
}

export function computeGoalDrive(
  drone: DroneState,
  globalGoal: Vector2,
  goalAcceleration: number,
  humanInput: number,
  arrivalRadius: number,
  stopRadius: number,
): GoalDriveResult {
  const distanceToGoal = distance(drone.position, globalGoal);
  if (distanceToGoal <= stopRadius) {
    return { acceleration: limit(multiply(drone.velocity, -1), goalAcceleration), distanceToGoal, reachedGoal: true };
  }
  const direction = normalize(subtract(globalGoal, drone.position));
  const span = Math.max(1e-6, arrivalRadius - stopRadius);
  // Keep enough goal authority to cross a dense formation instead of finding
  // a static force equilibrium just outside the destination zone.
  const arrivalScale = distanceToGoal >= arrivalRadius ? 1 : Math.max(0.25, Math.min(1, (distanceToGoal - stopRadius) / span));
  const forward = multiply(direction, goalAcceleration * Math.max(0, humanInput) * arrivalScale);
  const arrivalBrake = distanceToGoal < arrivalRadius ? multiply(drone.velocity, -(1 - arrivalScale)) : zero();
  return { acceleration: limit(add(forward, arrivalBrake), goalAcceleration), distanceToGoal, reachedGoal: false };
}
