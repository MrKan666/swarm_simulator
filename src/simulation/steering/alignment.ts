import type { DroneState } from '../Drone';
import type { Vector2 } from '../../types/simulation';
import { add, divide, limit, subtract, zero } from '../vector';

export function computeAlignment(drone: DroneState, neighbors: DroneState[], maximumAcceleration: number): Vector2 {
  if (!neighbors.length) return zero();
  const averageVelocity = divide(neighbors.reduce((sum, neighbor) => add(sum, neighbor.velocity), zero()), neighbors.length);
  return limit(subtract(averageVelocity, drone.velocity), maximumAcceleration);
}
