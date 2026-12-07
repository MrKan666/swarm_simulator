import type { DroneState } from '../Drone';
import type { Vector2 } from '../../types/simulation';
import { add, limit, magnitude, multiply, normalize, subtract, zero } from '../vector';
import type { CollisionAvoidanceStrategy, LocalControlConfig } from './types';

export class SimplePredictiveAvoidance implements CollisionAvoidanceStrategy {
  compute(drone: DroneState, neighbors: DroneState[], config: LocalControlConfig): Vector2 {
    let steering = zero();
    for (const neighbor of neighbors) {
      const relativePosition = subtract(neighbor.position, drone.position);
      const relativeVelocity = subtract(neighbor.velocity, drone.velocity);
      const relativeSpeedSquared = relativeVelocity.x ** 2 + relativeVelocity.y ** 2;
      if (relativeSpeedSquared <= 1e-8) continue;
      const rawTime = -(relativePosition.x * relativeVelocity.x + relativePosition.y * relativeVelocity.y) / relativeSpeedSquared;
      if (rawTime < 0 || rawTime > config.collisionTimeHorizon) continue;
      const predicted = add(relativePosition, multiply(relativeVelocity, rawTime));
      const predictedDistance = magnitude(predicted);
      if (predictedDistance >= config.collisionSafetyDistance) continue;
      const strength = Math.max(0, Math.min(1, (config.collisionSafetyDistance - predictedDistance) / config.collisionSafetyDistance));
      let away = multiply(normalize(predicted), -1);
      if (magnitude(away) <= 1e-8) {
        const side = drone.id < neighbor.id ? 1 : -1;
        away = normalize({ x: -relativeVelocity.y * side, y: relativeVelocity.x * side });
      }
      steering = add(steering, multiply(away, strength * config.maxPredictiveAvoidanceAcceleration));
    }
    return limit(steering, config.maxPredictiveAvoidanceAcceleration);
  }
}

export const simplePredictiveAvoidance = new SimplePredictiveAvoidance();
