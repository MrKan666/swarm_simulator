import type { DroneState } from '../Drone';
import type { Vector2 } from '../../types/simulation';
import { add, distance, magnitude, zero } from '../vector';
import { addWithinAccelerationBudget } from '../steering/accelerationBudget';
import { computeAlignment } from '../steering/alignment';
import { computeCohesion } from '../steering/cohesion';
import { computeGoalDrive } from '../steering/goalDrive';
import { computeObstacleAvoidance } from '../steering/obstacleAvoidance';
import { computeSeparation } from '../steering/separation';
import type { AxisAlignedObstacle, LocalControlConfig, LocalControlResult } from '../steering/types';

export function computeLocalControl(
  drone: DroneState,
  neighbors: DroneState[],
  obstacles: AxisAlignedObstacle[],
  globalGoal: Vector2,
  config: LocalControlConfig,
): LocalControlResult {
  const obstacle = computeObstacleAvoidance(drone, obstacles, globalGoal, config);
  const separation = computeSeparation(drone, neighbors, config.separationRadius, config.maxSeparationAcceleration);
  const goal = computeGoalDrive(
    drone,
    globalGoal,
    config.goalAcceleration,
    config.humanInput,
    config.arrivalEnabled === false ? 0 : config.arrivalRadius,
    config.arrivalEnabled === false ? -1 : config.stopRadius,
  );
  const alignment = computeAlignment(drone, neighbors, config.maxAlignmentAcceleration);
  // Cohesion must not compress an already dense local group. Inside the
  // separation radius it yields completely to the safety behaviours above it.
  const cohesion = computeCohesion(drone, neighbors, config.maxCohesionAcceleration, config.separationRadius);

  // Wall and body safety keep priority. Navigation and the two non-safety
  // flocking rules are then blended as one local command. Adding them one by
  // one made the first term consume the entire acceleration budget and could
  // silently discard cohesion.
  let acceleration = zero();
  for (const requested of [obstacle.acceleration, separation]) {
    acceleration = addWithinAccelerationBudget(acceleration, requested, config.maxAcceleration);
  }
  const flockingGuidance = add(add(goal.acceleration, alignment), cohesion);
  acceleration = addWithinAccelerationBudget(acceleration, flockingGuidance, config.maxAcceleration);

  return {
    acceleration,
    reachedGoal: goal.reachedGoal,
    debugComponents: {
      obstacleRepulsion: obstacle.acceleration,
      predictiveAvoidance: zero(),
      droneRepulsion: separation,
      goalDrive: goal.acceleration,
      alignment,
      cohesion,
      finalAcceleration: acceleration,
      velocity: { ...drone.velocity },
      neighborCount: neighbors.length,
      nearestDroneDistance: neighbors.reduce((nearest, neighbor) => Math.min(nearest, distance(drone.position, neighbor.position)), Infinity),
      nearestObstacleDistance: obstacle.nearestDistance,
      distanceToGoal: goal.distanceToGoal,
    },
  };
}

export const steeringMagnitude = magnitude;
