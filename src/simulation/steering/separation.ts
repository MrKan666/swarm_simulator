import type { DroneState } from '../Drone';
import type { Vector2 } from '../../types/simulation';
import { add, distance, limit, subtract, zero } from '../vector';
import { computeRepulsion } from './repulsion';

export function computeSeparation(
  drone: DroneState,
  neighbors: DroneState[],
  separationRadius: number,
  maximumAcceleration: number,
): Vector2 {
  let steering = zero();
  for (const neighbor of neighbors) {
    const gap = distance(drone.position, neighbor.position);
    if (gap <= 1e-8) continue;
    steering = add(steering, computeRepulsion(
      subtract(drone.position, neighbor.position),
      gap,
      separationRadius,
      maximumAcceleration,
    ));
  }
  return limit(steering, maximumAcceleration);
}
