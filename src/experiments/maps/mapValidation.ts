import { allMapObjects, orderedWaypoints, type ExperimentMap, type MapRectangle } from './mapTypes';

export interface MapValidation { errors: string[]; warnings: string[] }

const intersects = (a: MapRectangle, b: MapRectangle) => a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;

export function validateMap(map: ExperimentMap): MapValidation {
  const errors: string[] = [];
  const warnings: string[] = [];
  if (!(map.world.width > 0)) errors.push('World width must be greater than 0.');
  if (!(map.world.height > 0)) errors.push('World height must be greater than 0.');
  if (!map.spawnZones.length) errors.push('At least one Spawn Zone is required.');
  if (!map.goalZones.length) errors.push('At least one Goal Zone is required.');
  for (const object of allMapObjects(map)) {
    if (object.width <= 0 || object.height <= 0) errors.push(`${object.id} must have positive width and height.`);
    if (object.x < 0 || object.y < 0 || object.x + object.width > map.world.width || object.y + object.height > map.world.height) warnings.push(`${object.id} extends outside the world.`);
  }
  for (const zone of [...map.spawnZones, ...map.goalZones]) {
    if (map.obstacles.some((obstacle) => intersects(zone, obstacle))) warnings.push(`${zone.id} intersects an obstacle.`);
  }
  const waypoints = orderedWaypoints(map);
  if ((map.id.startsWith('research-') || map.world.width >= 150) && waypoints.length < 2) warnings.push('Research maps should contain at least two route waypoints.');
  for (const waypoint of waypoints) {
    if (waypoint.x < 0 || waypoint.y < 0 || waypoint.x > map.world.width || waypoint.y > map.world.height) warnings.push(`${waypoint.id} extends outside the world.`);
    if (map.obstacles.some((obstacle) => waypoint.x >= obstacle.x && waypoint.x <= obstacle.x + obstacle.width && waypoint.y >= obstacle.y && waypoint.y <= obstacle.y + obstacle.height)) warnings.push(`${waypoint.id} is inside a wall or obstacle.`);
  }
  return { errors, warnings };
}
