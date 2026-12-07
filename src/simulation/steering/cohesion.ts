import type { DroneState } from '../Drone';
import type { Vector2 } from '../../types/simulation';
import { add, divide, magnitude, multiply, normalize, subtract, zero } from '../vector';

export function computeCohesion(
  drone: DroneState,
  neighbors: DroneState[],
  maximumAcceleration: number,
  deadZone = 0,
): Vector2 {
  if (!neighbors.length) return zero();
  const centroid = divide(neighbors.reduce((sum, neighbor) => add(sum, neighbor.position), zero()), neighbors.length);
  const offset = subtract(centroid, drone.position);
  const offsetDistance = magnitude(offset);
  if (offsetDistance <= deadZone) return zero();
  const ramp = Math.max(0, Math.min(1, (offsetDistance - deadZone) / Math.max(deadZone, 1e-6)));
  return multiply(normalize(offset), maximumAcceleration * ramp);
}
