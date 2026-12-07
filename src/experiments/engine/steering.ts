import type { Vector2 } from '../../types/simulation';
import { add, magnitude, multiply, subtract } from '../../simulation/vector';
import type { MapRectangle } from '../maps/mapTypes';
import type { HumanLeashParameters } from '../types/experiment';

export interface HumanGuidance {
  leashDistance: number;
  springForce: Vector2;
  dampingForce: Vector2;
  force: Vector2;
  weightedForce: Vector2;
}

export function zoneCenter(zone: MapRectangle): Vector2 {
  return { x: zone.x + zone.width / 2, y: zone.y + zone.height / 2 };
}

/** Shared spring-damper term applied equally to every active swarm member. */
export function calculateHumanGuidance(
  centroid: Vector2,
  centroidVelocity: Vector2,
  handle: Vector2,
  handleVelocity: Vector2,
  parameters: HumanLeashParameters,
): HumanGuidance {
  const offset = subtract(handle, centroid);
  const springForce = multiply(offset, parameters.stiffness);
  const dampingForce = multiply(subtract(handleVelocity, centroidVelocity), parameters.damping);
  const force = add(springForce, dampingForce);
  return {
    leashDistance: magnitude(offset),
    springForce,
    dampingForce,
    force,
    weightedForce: multiply(force, parameters.influenceWeight),
  };
}
