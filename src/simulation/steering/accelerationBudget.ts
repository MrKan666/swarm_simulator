import type { Vector2 } from '../../types/simulation';
import { add, limit, magnitude } from '../vector';

export function addWithinAccelerationBudget(
  currentAcceleration: Vector2,
  requestedAcceleration: Vector2,
  maxAcceleration: number,
): Vector2 {
  const remaining = Math.max(0, maxAcceleration - magnitude(currentAcceleration));
  if (remaining <= 0) return currentAcceleration;
  return limit(add(currentAcceleration, limit(requestedAcceleration, remaining)), maxAcceleration);
}
