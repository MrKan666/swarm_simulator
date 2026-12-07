export type MapObjectType = 'rectangle' | 'wall' | 'spawn' | 'goal' | 'measurement';

export interface MapRectangle {
  id: string;
  type: MapObjectType;
  x: number;
  y: number;
  width: number;
  height: number;
  name?: string;
}

export interface RouteWaypoint {
  id: string;
  x: number;
  y: number;
  order: number;
  /** Length of the finite checkpoint crossing line in metres. */
  passageWidth?: number;
}

export interface MapRoute {
  waypoints: RouteWaypoint[];
}

export interface ExperimentMap {
  version: 1;
  id: string;
  name: string;
  description: string;
  world: { width: number; height: number; unit: 'm' };
  grid: { size: number };
  obstacles: MapRectangle[];
  spawnZones: MapRectangle[];
  goalZones: MapRectangle[];
  measurementZones: MapRectangle[];
  route?: MapRoute;
  createdAt?: string;
  updatedAt?: string;
}

export function allMapObjects(map: ExperimentMap): MapRectangle[] {
  return [...map.obstacles, ...map.spawnZones, ...map.goalZones, ...map.measurementZones];
}

export function replaceMapObject(map: ExperimentMap, object: MapRectangle): ExperimentMap {
  const replace = (items: MapRectangle[]) => items.map((item) => item.id === object.id ? object : item);
  return {
    ...map,
    obstacles: replace(map.obstacles),
    spawnZones: replace(map.spawnZones),
    goalZones: replace(map.goalZones),
    measurementZones: replace(map.measurementZones),
  };
}

export function removeMapObject(map: ExperimentMap, id: string): ExperimentMap {
  const remove = (items: MapRectangle[]) => items.filter((item) => item.id !== id);
  return { ...map, obstacles: remove(map.obstacles), spawnZones: remove(map.spawnZones), goalZones: remove(map.goalZones), measurementZones: remove(map.measurementZones) };
}

export function appendMapObject(map: ExperimentMap, object: MapRectangle): ExperimentMap {
  if (object.type === 'spawn') return { ...map, spawnZones: [...map.spawnZones, object] };
  if (object.type === 'goal') return { ...map, goalZones: [...map.goalZones, object] };
  if (object.type === 'measurement') return { ...map, measurementZones: [...map.measurementZones, object] };
  return { ...map, obstacles: [...map.obstacles, object] };
}

export function orderedWaypoints(map: ExperimentMap): RouteWaypoint[] {
  return [...(map.route?.waypoints ?? [])].sort((left, right) => left.order - right.order);
}

export function appendWaypoint(map: ExperimentMap, waypoint: RouteWaypoint): ExperimentMap {
  return { ...map, route: { waypoints: [...(map.route?.waypoints ?? []), waypoint] } };
}

export function replaceWaypoint(map: ExperimentMap, waypoint: RouteWaypoint): ExperimentMap {
  return { ...map, route: { waypoints: (map.route?.waypoints ?? []).map((item) => item.id === waypoint.id ? waypoint : item) } };
}

export function removeWaypoint(map: ExperimentMap, id: string): ExperimentMap {
  const remaining = orderedWaypoints(map).filter((item) => item.id !== id).map((item, order) => ({ ...item, order }));
  return { ...map, route: { waypoints: remaining } };
}

export function createEmptyMap(name = 'Untitled Map'): ExperimentMap {
  const id = `map-${crypto.randomUUID()}`;
  return { version: 1, id, name, description: '', world: { width: 100, height: 60, unit: 'm' }, grid: { size: 1 }, obstacles: [], spawnZones: [], goalZones: [], measurementZones: [], route: { waypoints: [] } };
}
