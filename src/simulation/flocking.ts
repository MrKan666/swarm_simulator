import type { DroneState } from './Drone';
import type { SimulationParameters, Vector2 } from '../types/simulation';
import { add, divide, magnitude, multiply, normalize, subtract, zero } from './vector';
import { computeSeparation as computeBoundedSeparation } from './steering/separation';

export function calculateSeparation(
  drone: DroneState,
  neighbors: DroneState[],
  parameters: SimulationParameters,
): Vector2 {
  return computeBoundedSeparation(drone, neighbors, parameters.separationDistance, 1);
}

export function calculateAlignment(drone: DroneState, neighbors: DroneState[]): Vector2 {
  if (!neighbors.length) return zero();
  const averageVelocity = divide(
    neighbors.reduce((sum, neighbor) => add(sum, neighbor.velocity), zero()),
    neighbors.length,
  );
  return subtract(averageVelocity, drone.velocity);
}

export function calculateCohesion(
  drone: DroneState,
  neighbors: DroneState[],
): Vector2 {
  if (!neighbors.length) return zero();
  const center = divide(
    neighbors.reduce((sum, neighbor) => add(sum, neighbor.position), zero()),
    neighbors.length,
  );
  const offset = subtract(center, drone.position);
  return offset;
}

export function calculateFlockingAcceleration(
  drone: DroneState,
  neighbors: DroneState[],
  parameters: SimulationParameters,
): Vector2 {
  let acceleration = zero();
  if (parameters.separation.enabled) {
    acceleration = add(
      acceleration,
      multiply(calculateSeparation(drone, neighbors, parameters), parameters.separation.weight),
    );
  }
  if (parameters.alignment.enabled) {
    acceleration = add(
      acceleration,
      multiply(calculateAlignment(drone, neighbors), parameters.alignment.weight),
    );
  }
  if (parameters.cohesion.enabled) {
    acceleration = add(
      acceleration,
      multiply(
        calculateCohesion(drone, neighbors),
        parameters.cohesion.weight,
      ),
    );
  }

  // A small local speed controller keeps the group moving without adding a
  // global direction or using agents outside the sensing neighborhood.
  const speedError = parameters.desiredSpeed - magnitude(drone.velocity);
  acceleration = add(acceleration, multiply(normalize(drone.velocity), speedError * 0.65));
  return acceleration;
}
