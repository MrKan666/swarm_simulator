import type { DroneState } from '../Drone';
import type { Vector2 } from '../../types/simulation';
import { add, dot, limit, magnitude, multiply, normalize, subtract, zero } from '../vector';
import { computeRepulsion } from './repulsion';
import type { AxisAlignedObstacle, LocalControlConfig } from './types';

export interface ObstacleRepulsionResult {
  acceleration: Vector2;
  /** Free distance between the circular body and obstacle surface. */
  nearestDistance: number;
}

interface SurfaceGeometry {
  relativeVector: Vector2;
  centerDistance: number;
}

function movingTowardPhysicalObstacle(drone: DroneState, obstacle: AxisAlignedObstacle, radius: number): boolean {
  const min = { x: obstacle.x - radius, y: obstacle.y - radius };
  const max = { x: obstacle.x + obstacle.width + radius, y: obstacle.y + obstacle.height + radius };
  let entry = -Infinity; let exit = Infinity;
  for (const axis of ['x', 'y'] as const) {
    const velocity = drone.velocity[axis];
    if (Math.abs(velocity) < 1e-9) {
      if (drone.position[axis] < min[axis] || drone.position[axis] > max[axis]) return false;
      continue;
    }
    const first = (min[axis] - drone.position[axis]) / velocity;
    const second = (max[axis] - drone.position[axis]) / velocity;
    entry = Math.max(entry, Math.min(first, second));
    exit = Math.min(exit, Math.max(first, second));
  }
  return exit >= Math.max(0, entry);
}

function nearestSurfaceGeometry(position: Vector2, obstacle: AxisAlignedObstacle): SurfaceGeometry {
  const xMin = obstacle.x;
  const xMax = obstacle.x + obstacle.width;
  const yMin = obstacle.y;
  const yMax = obstacle.y + obstacle.height;
  const inside = position.x >= xMin && position.x <= xMax && position.y >= yMin && position.y <= yMax;
  if (!inside) {
    const nearestPoint = {
      x: Math.max(xMin, Math.min(position.x, xMax)),
      y: Math.max(yMin, Math.min(position.y, yMax)),
    };
    const relativeVector = subtract(position, nearestPoint);
    return { relativeVector, centerDistance: magnitude(relativeVector) };
  }
  const faces = [
    { distance: position.x - xMin, outward: { x: -1, y: 0 } },
    { distance: xMax - position.x, outward: { x: 1, y: 0 } },
    { distance: position.y - yMin, outward: { x: 0, y: -1 } },
    { distance: yMax - position.y, outward: { x: 0, y: 1 } },
  ];
  const nearest = faces.reduce((best, candidate) => candidate.distance < best.distance ? candidate : best);
  return { relativeVector: nearest.outward, centerDistance: 0 };
}

export function computeObstacleAvoidance(
  drone: DroneState,
  obstacles: AxisAlignedObstacle[],
  _globalGoal: Vector2,
  config: LocalControlConfig,
): ObstacleRepulsionResult {
  let repulsion = zero();
  let nearestDistance = Infinity;
  for (const obstacle of obstacles) {
    const geometry = nearestSurfaceGeometry(drone.position, obstacle);
    const bodySurfaceDistance = geometry.centerDistance - config.droneRadius;
    nearestDistance = Math.min(nearestDistance, bodySurfaceDistance);
    if (bodySurfaceDistance > config.sensingRange) continue;
    repulsion = add(repulsion, computeRepulsion(
      geometry.relativeVector,
      bodySurfaceDistance,
      config.obstacleClearance,
      config.maxObstacleAcceleration,
    ));
    const outward = normalize(geometry.relativeVector);
    const closingSpeed = Math.max(0, -dot(drone.velocity, outward));
    if (closingSpeed > 0 && movingTowardPhysicalObstacle(drone, obstacle, config.droneRadius)) {
      const stoppingDistance = closingSpeed ** 2 / (2 * Math.max(1e-6, config.maxAcceleration));
      const brakingDistance = config.obstacleClearance + stoppingDistance;
      if (bodySurfaceDistance < brakingDistance) {
        const availableBrakingDistance = Math.max(1e-3, bodySurfaceDistance - config.obstacleClearance);
        const requiredNormalAcceleration = closingSpeed ** 2 / (2 * availableBrakingDistance);
        repulsion = add(repulsion, multiply(outward, Math.min(config.maxObstacleAcceleration, requiredNormalAcceleration)));
      }
    }
  }
  return { acceleration: limit(repulsion, config.maxObstacleAcceleration), nearestDistance };
}
