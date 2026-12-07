import type { ExperimentMap, MapObjectType, MapRectangle, RouteWaypoint } from './mapTypes';

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;
const isFiniteNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

function parseRectangle(value: unknown, expected: readonly MapObjectType[], collection: string): MapRectangle {
  if (!isRecord(value) || typeof value.id !== 'string' || typeof value.type !== 'string' || !expected.includes(value.type as MapObjectType)) {
    throw new Error(`${collection} contains an object with an invalid id or type.`);
  }
  if (!isFiniteNumber(value.x) || !isFiniteNumber(value.y) || !isFiniteNumber(value.width) || !isFiniteNumber(value.height)) {
    throw new Error(`${value.id} must contain numeric x, y, width, and height values.`);
  }
  if (value.width <= 0 || value.height <= 0) throw new Error(`${value.id} must have positive width and height.`);
  if (value.type === 'measurement' && typeof value.name !== 'string') throw new Error(`${value.id} must have a measurement zone name.`);
  return {
    id: value.id,
    type: value.type as MapObjectType,
    x: value.x,
    y: value.y,
    width: value.width,
    height: value.height,
    ...(typeof value.name === 'string' ? { name: value.name } : {}),
  };
}

function parseCollection(value: unknown, expected: readonly MapObjectType[], name: string): MapRectangle[] {
  if (!Array.isArray(value)) throw new Error(`${name} must be an array.`);
  return value.map((object) => parseRectangle(object, expected, name));
}

function parseRoute(value: unknown): { waypoints: RouteWaypoint[] } | undefined {
  if (value === undefined) return undefined;
  if (!isRecord(value) || !Array.isArray(value.waypoints)) throw new Error('route must contain a waypoints array.');
  return { waypoints: value.waypoints.map((waypoint, index) => {
    if (!isRecord(waypoint) || typeof waypoint.id !== 'string' || !isFiniteNumber(waypoint.x) || !isFiniteNumber(waypoint.y)) throw new Error(`Route waypoint ${index + 1} is invalid.`);
    return { id: waypoint.id, x: waypoint.x, y: waypoint.y, order: isFiniteNumber(waypoint.order) ? waypoint.order : index, ...(isFiniteNumber(waypoint.passageWidth) ? { passageWidth: waypoint.passageWidth } : {}) };
  }) };
}

export function parseExperimentMap(text: string): ExperimentMap {
  let value: unknown;
  try { value = JSON.parse(text); } catch { throw new Error('The selected file is not valid JSON.'); }
  if (!isRecord(value)) throw new Error('Map JSON must contain an object.');
  if (value.version !== 1) throw new Error('Unsupported map version. Expected version 1.');
  if (typeof value.id !== 'string' || !value.id.trim() || typeof value.name !== 'string' || !value.name.trim()) {
    throw new Error('Map is missing a valid id or name.');
  }
  if (!isRecord(value.world) || !isFiniteNumber(value.world.width) || !isFiniteNumber(value.world.height) || value.world.unit !== 'm') {
    throw new Error('World must contain numeric width and height values and use metres.');
  }
  if (value.world.width <= 0 || value.world.height <= 0) throw new Error('World width and height must be greater than 0.');
  if (!isRecord(value.grid) || !isFiniteNumber(value.grid.size) || value.grid.size <= 0) throw new Error('Grid size must be a positive number.');

  return {
    version: 1,
    id: value.id,
    name: value.name,
    description: typeof value.description === 'string' ? value.description : '',
    world: { width: value.world.width, height: value.world.height, unit: 'm' },
    grid: { size: value.grid.size },
    obstacles: parseCollection(value.obstacles, ['rectangle', 'wall'], 'obstacles'),
    spawnZones: parseCollection(value.spawnZones, ['spawn'], 'spawnZones'),
    goalZones: parseCollection(value.goalZones, ['goal'], 'goalZones'),
    measurementZones: parseCollection(value.measurementZones, ['measurement'], 'measurementZones'),
    ...(parseRoute(value.route) ? { route: parseRoute(value.route) } : {}),
    ...(typeof value.createdAt === 'string' ? { createdAt: value.createdAt } : {}),
    ...(typeof value.updatedAt === 'string' ? { updatedAt: value.updatedAt } : {}),
  };
}

export function serializeExperimentMap(map: ExperimentMap): string { return JSON.stringify(map, null, 2); }
