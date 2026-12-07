import type { Vector2 } from '../../types/simulation';
import { add, multiply, normalize, subtract } from '../../simulation/vector';
import type { RouteWaypoint } from '../maps/mapTypes';

export interface CheckpointLine {
  center: Vector2;
  start: Vector2;
  end: Vector2;
  routeDirection: Vector2;
  lateralDirection: Vector2;
  width: number;
}

export function checkpointLine(
  waypoints: RouteWaypoint[],
  index: number,
  routeOrigin: Vector2,
  defaultWidth = 10,
): CheckpointLine | null {
  const waypoint = waypoints[index];
  if (!waypoint) return null;
  const previous = index > 0 ? waypoints[index - 1] : routeOrigin;
  let routeDirection = normalize(subtract(waypoint, previous));
  if (routeDirection.x === 0 && routeDirection.y === 0 && waypoints[index + 1]) routeDirection = normalize(subtract(waypoints[index + 1], waypoint));
  if (routeDirection.x === 0 && routeDirection.y === 0) routeDirection = { x: 1, y: 0 };
  const lateralDirection = { x: -routeDirection.y, y: routeDirection.x };
  const width = Math.max(0.5, waypoint.passageWidth ?? defaultWidth);
  const half = width / 2;
  return {
    center: { x: waypoint.x, y: waypoint.y }, routeDirection, lateralDirection, width,
    start: add(waypoint, multiply(lateralDirection, -half)),
    end: add(waypoint, multiply(lateralDirection, half)),
  };
}

export function closestPointOnCheckpoint(position: Vector2, line: CheckpointLine, bodyRadius = 0): Vector2 {
  const usableHalf = Math.max(0, line.width / 2 - bodyRadius);
  const offset = subtract(position, line.center);
  const lateral = Math.max(-usableHalf, Math.min(usableHalf, offset.x * line.lateralDirection.x + offset.y * line.lateralDirection.y));
  return add(line.center, multiply(line.lateralDirection, lateral));
}

export function checkpointCrossing(
  previous: Vector2,
  current: Vector2,
  line: CheckpointLine,
  bodyRadius = 0,
): Vector2 | null {
  const previousOffset = subtract(previous, line.center);
  const currentOffset = subtract(current, line.center);
  const before = previousOffset.x * line.routeDirection.x + previousOffset.y * line.routeDirection.y;
  const after = currentOffset.x * line.routeDirection.x + currentOffset.y * line.routeDirection.y;
  if (before >= 0 || after < 0 || Math.abs(after - before) < 1e-9) return null;
  const ratio = -before / (after - before);
  const crossing = add(previous, multiply(subtract(current, previous), ratio));
  const crossingOffset = subtract(crossing, line.center);
  const lateral = crossingOffset.x * line.lateralDirection.x + crossingOffset.y * line.lateralDirection.y;
  return Math.abs(lateral) <= Math.max(0, line.width / 2 - bodyRadius) ? crossing : null;
}
