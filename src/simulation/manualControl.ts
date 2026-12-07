import type { DroneState } from './Drone';
import type { SimulationParameters, Vector2 } from '../types/simulation';
import { add, divide, magnitude, multiply, normalize, subtract, zero } from './vector';

export const ARRIVAL_RADIUS = 2;
export const STOP_RADIUS = 0.2;

export function calculateSelectionCentroid(drones: DroneState[]): Vector2 {
  if (!drones.length) return zero();
  return divide(drones.reduce((sum, drone) => add(sum, drone.position), zero()), drones.length);
}

export function createSingleDroneTarget(target: Vector2): Vector2 {
  return { ...target };
}

export function createGroupTargets(drones: DroneState[], destination: Vector2): Map<number, Vector2> {
  const centroid = calculateSelectionCentroid(drones);
  return new Map(drones.map((drone) => [
    drone.id,
    add(destination, subtract(drone.position, centroid)),
  ]));
}

export function calculateArriveSteering(
  drone: DroneState,
  target: Vector2,
  parameters: SimulationParameters,
): Vector2 {
  const offset = subtract(target, drone.position);
  const targetDistance = magnitude(offset);
  if (targetDistance <= STOP_RADIUS) return multiply(drone.velocity, -1);

  const arrivalScale = Math.min(1, targetDistance / ARRIVAL_RADIUS);
  const requestedSpeed = Math.min(parameters.desiredSpeed, parameters.maxSpeed) * arrivalScale;
  const desiredVelocity = multiply(normalize(offset), requestedSpeed);
  return subtract(desiredVelocity, drone.velocity);
}

export function calculateManualSteering(
  drone: DroneState,
  parameters: SimulationParameters,
): Vector2 {
  if (!drone.manualTarget) return multiply(drone.velocity, -1);
  return calculateArriveSteering(drone, drone.manualTarget, parameters);
}
