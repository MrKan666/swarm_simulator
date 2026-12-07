import type { ExperimentMap, MapRectangle } from './mapTypes';

export function createBottleneckMap(gap: number): ExperimentMap {
  const lowerHeight = (60 - gap) / 2;
  const corridorStart = 25;
  const corridorEnd = 78;
  const corridorLength = corridorEnd - corridorStart;
  const objects: MapRectangle[] = [
    { id: `wall-lower-${gap}`, type: 'wall', x: corridorStart, y: 0, width: corridorLength, height: lowerHeight },
    { id: `wall-upper-${gap}`, type: 'wall', x: corridorStart, y: lowerHeight + gap, width: corridorLength, height: lowerHeight },
  ];
  return {
    version: 1, id: `builtin-bottleneck-${gap}m`, name: `Bottleneck ${gap} m`, description: `${corridorLength} m long corridor with a ${gap} m clear width`,
    world: { width: 100, height: 60, unit: 'm' }, grid: { size: 1 }, obstacles: objects,
    spawnZones: [{ id: `spawn-${gap}`, type: 'spawn', x: 3, y: 15, width: 15, height: 30 }],
    goalZones: [{ id: `goal-${gap}`, type: 'goal', x: 85, y: 15, width: 12, height: 30 }],
    measurementZones: [
      { id: `pre-${gap}`, type: 'measurement', name: 'Pre-Bottleneck', x: 18, y: 20, width: 7, height: 20 },
      { id: `bottleneck-${gap}`, type: 'measurement', name: 'Bottleneck Transit Corridor', x: corridorStart, y: lowerHeight, width: corridorLength, height: gap },
      { id: `post-${gap}`, type: 'measurement', name: 'Post-Bottleneck', x: corridorEnd, y: 20, width: 7, height: 20 },
    ],
    route: { waypoints: [
      { id: `bottleneck-entry-${gap}`, x: corridorStart, y: 30, order: 0, passageWidth: gap },
      { id: `bottleneck-exit-${gap}`, x: corridorEnd, y: 30, order: 1, passageWidth: gap },
    ] },
  };
}

export function createResearchCorridorMap(gap: number): ExperimentMap {
  const worldWidth = 200;
  const worldHeight = 40;
  const bottleneckStart = 85;
  const bottleneckLength = 15;
  const bottleneckEnd = bottleneckStart + bottleneckLength;
  const lowerHeight = (worldHeight - gap) / 2;
  const routeY = worldHeight / 2;
  return {
    version: 1,
    id: `research-corridor-bend-${gap}m`,
    name: `Corridor Bend + Bottleneck ${gap} m`,
    description: `Research corridor with compact spawn, 60 m approach, 15 m bottleneck, route bend, and long recovery area.`,
    world: { width: worldWidth, height: worldHeight, unit: 'm' },
    grid: { size: 1 },
    obstacles: [
      { id: `research-wall-lower-${gap}`, type: 'wall', x: bottleneckStart, y: 0, width: bottleneckLength, height: lowerHeight },
      { id: `research-wall-upper-${gap}`, type: 'wall', x: bottleneckStart, y: lowerHeight + gap, width: bottleneckLength, height: lowerHeight },
    ],
    spawnZones: [{ id: `research-spawn-${gap}`, type: 'spawn', x: 5, y: 16, width: 12, height: 8 }],
    goalZones: [{ id: `research-goal-${gap}`, type: 'goal', x: 183, y: 24, width: 12, height: 10 }],
    measurementZones: [
      { id: `research-approach-${gap}`, type: 'measurement', name: 'Approach Transit', x: 18, y: 8, width: 60, height: 24 },
      { id: `research-entry-${gap}`, type: 'measurement', name: 'Bottleneck Entry', x: 78, y: 8, width: 7, height: 24 },
      { id: `research-transit-${gap}`, type: 'measurement', name: 'Bottleneck Transit', x: bottleneckStart, y: lowerHeight, width: bottleneckLength, height: gap },
      { id: `research-reformation-${gap}`, type: 'measurement', name: 'Post-Bottleneck Transit', x: bottleneckEnd, y: 8, width: 83, height: 27 },
    ],
    route: { waypoints: [
      { id: `research-wp-${gap}-0`, x: 42, y: routeY, order: 0, passageWidth: 20 },
      { id: `research-wp-${gap}-1`, x: 78, y: routeY, order: 1, passageWidth: 20 },
      { id: `research-wp-${gap}-2`, x: 85, y: routeY, order: 2, passageWidth: gap },
      { id: `research-wp-${gap}-3`, x: 100, y: routeY, order: 3, passageWidth: gap },
      { id: `research-wp-${gap}-4`, x: 112, y: routeY, order: 4, passageWidth: 20 },
      { id: `research-wp-${gap}-5`, x: 145, y: 29, order: 5, passageWidth: 20 },
      { id: `research-wp-${gap}-6`, x: 176, y: 29, order: 6, passageWidth: 20 },
    ] },
  };
}

export const BUILT_IN_MAPS: ExperimentMap[] = [
  { version: 1, id: 'builtin-open-field', name: 'Open Field', description: 'Obstacle-free benchmark', world: { width: 100, height: 60, unit: 'm' }, grid: { size: 1 }, obstacles: [], spawnZones: [{ id: 'spawn-open', type: 'spawn', x: 5, y: 15, width: 20, height: 30 }], goalZones: [{ id: 'goal-open', type: 'goal', x: 75, y: 15, width: 20, height: 30 }], measurementZones: [], route: { waypoints: [{ id: 'open-midpoint', x: 50, y: 30, order: 0, passageWidth: 30 }] } },
  createBottleneckMap(2), createBottleneckMap(4), createBottleneckMap(6), createBottleneckMap(0.45),
  createResearchCorridorMap(2), createResearchCorridorMap(4), createResearchCorridorMap(6), createResearchCorridorMap(8),
];
