import { multiply, normalize, subtract } from '../../simulation/vector';
import { SeededRandom } from '../../simulation/random';
import { collisionCenterDistance, DRONE_BODY_RADIUS, type Vector2 } from '../../types/simulation';
import type { ExperimentConfig, InitialStateSnapshot } from '../types/experiment';
import { zoneCenter } from './steering';

export const INITIAL_STATE_GENERATOR_VERSION = 2;

function lattice(spawn: ExperimentConfig['mapSnapshot']['spawnZones'][number], spacing: number): Vector2[] {
  const minX = spawn.x + DRONE_BODY_RADIUS; const maxX = spawn.x + spawn.width - DRONE_BODY_RADIUS;
  const minY = spawn.y + DRONE_BODY_RADIUS; const maxY = spawn.y + spawn.height - DRONE_BODY_RADIUS;
  const rowSpacing = spacing * Math.sqrt(3) / 2;
  const positions: Vector2[] = [];
  for (let row = 0, y = minY; y <= maxY + 1e-9; row += 1, y += rowSpacing) {
    const offset = row % 2 ? spacing / 2 : 0;
    for (let x = minX + offset; x <= maxX + 1e-9; x += spacing) positions.push({ x, y });
  }
  return positions;
}

function shuffled<T>(items: T[], random: SeededRandom): T[] {
  const result = [...items];
  for (let index = result.length - 1; index > 0; index -= 1) {
    const swap = Math.floor(random.next() * (index + 1));
    [result[index], result[swap]] = [result[swap], result[index]];
  }
  return result;
}

export function createInitialState(config: ExperimentConfig): InitialStateSnapshot {
  const spawn = config.mapSnapshot.spawnZones[0];
  if (!spawn) throw new Error('Experiment map requires a Spawn Zone.');
  const random = new SeededRandom(config.seed);
  const drones: InitialStateSnapshot['drones'] = [];
  const initialSpacing = Math.max(collisionCenterDistance(config.parameters.collisionDistance) * 1.1, config.parameters.separationDistance * 0.95);
  const goal = config.mapSnapshot.goalZones.find((zone) => zone.id === config.mission.goalZoneId) ?? config.mapSnapshot.goalZones[0];
  const initialDirection = goal ? normalize(subtract(zoneCenter(goal), zoneCenter(spawn))) : { x: 1, y: 0 };
  let positions = lattice(spawn, initialSpacing);
  if (positions.length < config.droneCount) positions = lattice(spawn, collisionCenterDistance(config.parameters.collisionDistance) * 1.05);
  if (positions.length < config.droneCount) throw new Error(`Spawn Zone can safely fit only ${positions.length} drones with the configured body and collision clearance.`);
  positions = shuffled(positions, random);
  for (let droneId = 0; droneId < config.droneCount; droneId += 1) {
    const position = positions[droneId];
    const velocity = multiply(initialDirection, Math.min(0.1, config.parameters.maxSpeed * 0.05));
    drones.push({ droneId, position, velocity });
  }
  return { seed: config.seed, drones, spawnZoneId: spawn.id, generatorVersion: INITIAL_STATE_GENERATOR_VERSION };
}
