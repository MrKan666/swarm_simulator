import type { Vector2 } from '../../types/simulation';
import { add, distance, multiply, normalize, subtract } from '../../simulation/vector';
import type { RouteWaypoint } from '../maps/mapTypes';

export interface RouteProjection {
  progress: number;
  point: Vector2;
  tangent: Vector2;
  distance: number;
  totalLength: number;
}

const segmentLengths = (waypoints: RouteWaypoint[]) => waypoints.slice(1).map((point, index) => distance(waypoints[index], point));

export function projectOnRoute(position: Vector2, waypoints: RouteWaypoint[], minimumProgress = 0): RouteProjection | null {
  if (waypoints.length < 2) return null;
  const lengths = segmentLengths(waypoints); const totalLength = lengths.reduce((sum, value) => sum + value, 0); let accumulated = 0; let best: RouteProjection | null = null;
  for (let index = 0; index < lengths.length; index += 1) {
    const start = waypoints[index]; const delta = subtract(waypoints[index + 1], start); const length = lengths[index]; if (length <= 1e-8) continue;
    const tangent = multiply(delta, 1 / length); const raw = ((position.x - start.x) * delta.x + (position.y - start.y) * delta.y) / (length * length); const ratio = Math.max(0, Math.min(1, raw)); const point = add(start, multiply(delta, ratio)); const progress = accumulated + ratio * length; const candidate = { progress, point, tangent, distance: distance(position, point), totalLength };
    if (progress + 1e-6 >= minimumProgress && (!best || candidate.distance < best.distance)) best = candidate;
    accumulated += length;
  }
  return best ?? pointAtRouteProgress(waypoints, minimumProgress);
}

export function pointAtRouteProgress(waypoints: RouteWaypoint[], requestedProgress: number): RouteProjection | null {
  if (waypoints.length < 2) return null;
  const lengths = segmentLengths(waypoints); const totalLength = lengths.reduce((sum, value) => sum + value, 0); const target = Math.max(0, Math.min(totalLength, requestedProgress)); let accumulated = 0;
  for (let index = 0; index < lengths.length; index += 1) { const length = lengths[index]; if (target <= accumulated + length || index === lengths.length - 1) { const ratio = length > 1e-8 ? (target - accumulated) / length : 0; const start = waypoints[index]; const end = waypoints[index + 1]; const point = add(start, multiply(subtract(end, start), Math.max(0, Math.min(1, ratio)))); return { progress: target, point, tangent: normalize(subtract(end, start)), distance: 0, totalLength }; } accumulated += length; }
  return null;
}
