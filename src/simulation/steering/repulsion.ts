import type { Vector2 } from '../../types/simulation';
import { multiply, normalize, zero } from '../vector';

/** Shared bounded force law for dynamic agents and static obstacle surfaces. */
export function computeRepulsion(
  relativeVector: Vector2,
  distance: number,
  safeDistance: number,
  maxAcceleration: number,
): Vector2 {
  if (safeDistance <= 0 || distance >= safeDistance) return zero();
  const strength = Math.max(0, Math.min(1, (safeDistance - Math.max(0, distance)) / safeDistance));
  return multiply(normalize(relativeVector), strength * Math.max(0, maxAcceleration));
}
