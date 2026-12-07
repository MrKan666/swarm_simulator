import type { DroneState } from '../Drone';
import { add, limit, multiply, subtract } from '../vector';

export function integrateDrone(drone: DroneState, requestedAcceleration: DroneState['acceleration'], dt: number, maxAcceleration: number, maxSpeed: number, responseLag = 0): void {
  const request = limit(requestedAcceleration, maxAcceleration);
  const responseAlpha = responseLag > 1e-8 ? 1 - Math.exp(-dt / responseLag) : 1;
  drone.acceleration = limit(add(drone.acceleration, multiply(subtract(request, drone.acceleration), responseAlpha)), maxAcceleration);
  drone.velocity = limit(add(drone.velocity, multiply(drone.acceleration, dt)), maxSpeed);
  drone.position = add(drone.position, multiply(drone.velocity, dt));
}
