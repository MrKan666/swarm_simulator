import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createServer } from 'vite';

const server = await createServer({ server: { middlewareMode: true }, appType: 'custom', logLevel: 'silent' });

try {
  const { ExperimentEngine, EXPERIMENT_FIXED_DT } = await server.ssrLoadModule('/src/experiments/engine/ExperimentEngine.ts');
  const { buildCommunicationGraph, buildSensingGraph } = await server.ssrLoadModule('/src/simulation/graph.ts');
  const { DRONE_BODY_DIAMETER, DRONE_BODY_RADIUS } = await server.ssrLoadModule('/src/types/simulation.ts');
  const { CIRCLE_RECTANGLE_EPSILON, circleRectangleGeometry } = await server.ssrLoadModule('/src/simulation/collision/circleRectangle.ts');

  const outputDirectory = resolve(process.cwd(), 'geometry_validation');
  await mkdir(outputDirectory, { recursive: true });
  const clone = structuredClone;
  const magnitude = (vector) => Math.hypot(vector.x, vector.y);
  const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  const mean = (values) => values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : 0;
  const limited = (vector, maximum) => { const length = magnitude(vector); return length > maximum && length > 0 ? { x: vector.x * maximum / length, y: vector.y * maximum / length } : vector; };
  const csv = (rows) => {
    const headers = [...new Set(rows.flatMap((row) => Object.keys(row)))];
    const cell = (value) => `"${String(value ?? '').replaceAll('"', '""')}"`;
    return [headers.map(cell).join(','), ...rows.map((row) => headers.map((key) => cell(row[key])).join(','))].join('\n');
  };
  const saveCsv = (name, rows) => writeFile(resolve(outputDirectory, name), `${csv(rows)}\n`);

  const production = {
    maxSpeed: 3, maxAcceleration: 2, sensingRange: 5, communicationRange: 2,
    separationDistance: 1.5, obstacleClearance: 1, collisionDistance: 0.25,
    separationWeight: 1, alignmentWeight: 1, cohesionWeight: 1, sharedCommand: 1,
  };

  const makeMap = ({ id, width = 50, height = 20, obstacles = [], goal = { x: 40, y: 8, width: 6, height: 4 }, waypoints = [], zones = [] }) => ({
    version: 1, id, name: id, description: 'Deterministic geometry diagnostic',
    world: { width, height, unit: 'm' }, grid: { size: 1 }, obstacles,
    spawnZones: [{ id: `${id}-spawn`, type: 'spawn', x: 2, y: 2, width: 8, height: Math.max(1, height - 4) }],
    goalZones: [{ id: `${id}-goal`, type: 'goal', ...goal }], measurementZones: zones,
    route: { waypoints },
  });

  const makeConfig = ({ id, map, droneCount, durationLimit = 20, parameters = {}, sharedCommand = 1, warmup = 0.01 }) => ({
    id, name: id, mapId: map.id, mapSnapshot: clone(map), algorithm: 'BOIDS', seed: 321,
    droneCount, durationLimit,
    parameters: { ...production, ...parameters },
    sharedCommand, humanAccelerationScale: 1.2, spawnWarmupDuration: warmup,
    responseLag: { enabled: false, nominalLag: 0, affectedFraction: 0, degradedLag: 0, changeTime: 0 },
    mission: { goalZoneId: map.goalZones[0].id, phaseZones: {} }, controlMode: 'AUTONOMOUS',
    goalCompletionTarget: 100, metricsSamplingHz: 10, selectedMetrics: [], retainRawTimeSeries: true,
  });

  const initialState = (map, drones) => ({
    seed: 321, spawnZoneId: map.spawnZones[0].id, generatorVersion: 2,
    drones: drones.map((drone, index) => ({ droneId: index, position: { ...drone.position }, velocity: { ...drone.velocity } })),
  });

  const droneState = (id, position) => ({
    id, position: { ...position }, velocity: { x: 0, y: 0 }, acceleration: { x: 0, y: 0 },
    sensingNeighbors: [], communicationNeighbors: [], componentId: id, controlMode: 'AUTONOMOUS',
    manualNavigationState: 'IDLE', trail: [],
  });

  // Signed physical clearance for an exact circle versus an axis-aligned rectangle.
  // Positive is free space, zero tangent, negative is penetration depth.
  const circleWallClearance = (position, wall) => {
    const xMin = wall.x; const xMax = wall.x + wall.width;
    const yMin = wall.y; const yMax = wall.y + wall.height;
    const inside = position.x >= xMin && position.x <= xMax && position.y >= yMin && position.y <= yMax;
    if (inside) {
      const depthToFace = Math.min(position.x - xMin, xMax - position.x, position.y - yMin, yMax - position.y);
      return -(depthToFace + DRONE_BODY_RADIUS);
    }
    const nearestX = Math.max(xMin, Math.min(position.x, xMax));
    const nearestY = Math.max(yMin, Math.min(position.y, yMax));
    return Math.hypot(position.x - nearestX, position.y - nearestY) - DRONE_BODY_RADIUS;
  };
  const minimumWallClearance = (engine) => engine.config.mapSnapshot.obstacles.length
    ? Math.min(...engine.drones.flatMap((drone) => engine.config.mapSnapshot.obstacles.map((wall) => circleWallClearance(drone.position, wall))))
    : Infinity;
  const minimumBodyClearance = (engine) => {
    let minimum = Infinity;
    for (let left = 0; left < engine.drones.length; left += 1) for (let right = left + 1; right < engine.drones.length; right += 1) {
      minimum = Math.min(minimum, distance(engine.drones[left].position, engine.drones[right].position) - DRONE_BODY_DIAMETER);
    }
    return minimum;
  };
  const componentMagnitude = (drone, key) => magnitude(drone.controlDebug?.[key] ?? { x: 0, y: 0 });

  // Part A: research fragmentation is the fraction outside the largest sensing component.
  const graphCase = (name, positions, sensingRange = 5, communicationRange = 2) => {
    const drones = positions.map((position, index) => droneState(index, position));
    const sensing = buildSensingGraph(drones, sensingRange);
    const communication = buildCommunicationGraph(drones, communicationRange);
    const sensingComponents = (awaitComponents(sensing.adjacency));
    const largestCommunication = Math.max(0, ...communication.components.map((component) => component.length));
    const largestSensing = Math.max(0, ...sensingComponents.map((component) => component.length));
    const map = makeMap({ id: `fragmentation-${name}`, obstacles: [] });
    const config = makeConfig({ id: `fragmentation-${name}`, map, droneCount: positions.length, parameters: { sensingRange, communicationRange, maxSpeed: 0, maxAcceleration: 0 } });
    const engine = new ExperimentEngine(config, initialState(map, positions.map((position) => ({ position, velocity: { x: 0, y: 0 } }))));
    const live = engine.getLiveMetrics();
    return {
      case: name, robots: positions.length, sensingRange, communicationRange,
      sensingEdges: sensing.edges.length, sensingComponents: sensingComponents.length, sensingLargest: largestSensing,
      communicationEdges: communication.edges.length, communicationComponents: communication.components.length,
      communicationLargest: largestCommunication,
      legacyCommunicationComponentFormula: positions.length > 1 ? (communication.components.length - 1) / (positions.length - 1) : 0,
      researchSensingFormula: positions.length > 1 ? 1 - largestSensing / positions.length : 0,
      actualProductionFragmentation: live.fragmentation,
    };
  };
  function awaitComponents(adjacency) {
    const visited = new Set(); const components = [];
    for (let origin = 0; origin < adjacency.length; origin += 1) {
      if (visited.has(origin)) continue;
      const component = []; const stack = [origin]; visited.add(origin);
      while (stack.length) {
        const current = stack.pop(); component.push(current);
        for (const neighbor of adjacency[current]) if (!visited.has(neighbor)) { visited.add(neighbor); stack.push(neighbor); }
      }
      components.push(component);
    }
    return components;
  }

  const fragmentationRows = [
    graphCase('F1-spacing-3m-sensing-chain', Array.from({ length: 7 }, (_, index) => ({ x: 10, y: 1 + index * 3 }))),
    graphCase('F2-components-4-and-3', [
      { x: 5, y: 2 }, { x: 5, y: 5 }, { x: 5, y: 8 }, { x: 5, y: 11 },
      { x: 20, y: 2 }, { x: 20, y: 5 }, { x: 20, y: 8 },
    ]),
    graphCase('F3-components-6-3-1', [
      ...Array.from({ length: 6 }, (_, index) => ({ x: 3, y: 1 + index * 3 })),
      ...Array.from({ length: 3 }, (_, index) => ({ x: 18, y: 1 + index * 3 })),
      { x: 35, y: 10 },
    ]),
    graphCase('F4-all-sensing-isolated', Array.from({ length: 7 }, (_, index) => ({ x: 3 + index * 6, y: 10 }))),
    graphCase('F5-one-robot', [{ x: 10, y: 10 }]),
    graphCase('F6-fully-connected-group', [{ x: 10, y: 10 }, { x: 11, y: 10 }, { x: 12, y: 10 }, { x: 13, y: 10 }]),
  ];
  for (const row of fragmentationRows) assert(Math.abs(row.actualProductionFragmentation - row.researchSensingFormula) < 1e-12, `${row.case}: production metric must equal 1 - largest sensing component / N`);
  assert.deepEqual(fragmentationRows[0], {
    ...fragmentationRows[0], sensingEdges: 6, sensingComponents: 1, sensingLargest: 7,
    communicationEdges: 0, communicationComponents: 7, communicationLargest: 1,
  });
  assert.equal(fragmentationRows[0].actualProductionFragmentation, 0);
  assert(Math.abs(fragmentationRows[1].actualProductionFragmentation - 3 / 7) < 1e-12);
  assert(Math.abs(fragmentationRows[2].actualProductionFragmentation - 0.4) < 1e-12);
  assert(Math.abs(fragmentationRows[3].actualProductionFragmentation - 6 / 7) < 1e-12);
  assert.equal(fragmentationRows[4].actualProductionFragmentation, 0);
  assert.equal(fragmentationRows[5].actualProductionFragmentation, 0);

  // Direct geometry probes against the production wall resolver.
  const geometryWall = { id: 'geometry-wall', type: 'wall', x: 10, y: 5, width: 4, height: 10 };
  const geometryMap = makeMap({ id: 'circle-wall-geometry', obstacles: [geometryWall] });
  const cornerTangentOffset = DRONE_BODY_RADIUS / Math.sqrt(2);
  const cornerPenetratingOffset = (DRONE_BODY_RADIUS - 0.01) / Math.sqrt(2);
  const geometryCases = [
    { name: 'G1-outside-face', position: { x: 9.70, y: 10 }, expectedExact: 'free', expectedContact: false },
    { name: 'G2-tangent-face', position: { x: 9.78, y: 10 }, expectedExact: 'tangent', expectedContact: true },
    { name: 'G3-penetrating-face', position: { x: 9.79, y: 10 }, expectedExact: 'penetrating', expectedContact: true },
    { name: 'G4-centre-inside-solid', position: { x: 12, y: 10 }, expectedExact: 'penetrating', expectedContact: true },
    { name: 'G5-free-near-corner', position: { x: 9.80, y: 4.80 }, expectedExact: 'free', expectedContact: false },
    { name: 'G6-tangent-corner', position: { x: 10 - cornerTangentOffset, y: 5 - cornerTangentOffset }, expectedExact: 'tangent', expectedContact: true },
    { name: 'G7-penetrating-corner', position: { x: 10 - cornerPenetratingOffset, y: 5 - cornerPenetratingOffset }, expectedExact: 'penetrating', expectedContact: true },
  ];
  const geometryRows = geometryCases.map((item) => {
    const config = makeConfig({ id: `geometry-${item.name}`, map: geometryMap, droneCount: 1, durationLimit: 0.1, parameters: { maxSpeed: 0, maxAcceleration: 0 } });
    const engine = new ExperimentEngine(config, initialState(geometryMap, [{ position: item.position, velocity: { x: 0, y: 0 } }]));
    const initialClearance = circleWallClearance(item.position, geometryWall);
    const productionGeometry = circleRectangleGeometry(item.position, DRONE_BODY_RADIUS, geometryWall);
    const positionBlocked = engine.positionBlocked(item.position);
    engine.start(); engine.step();
    const finalClearance = circleWallClearance(engine.drones[0].position, geometryWall);
    return {
      case: item.name, expectedExact: item.expectedExact, initialX: item.position.x, initialY: item.position.y,
      initialExactClearance: initialClearance, productionContactCount: engine.wallCollisionCount,
      productionCorrectedX: engine.drones[0].position.x, productionCorrectedY: engine.drones[0].position.y,
      finalExactClearance: finalClearance,
      exactContactInitially: initialClearance <= 1e-12,
      productionContact: engine.wallCollisionCount > 0,
      productionGeometryClearance: productionGeometry.clearance,
      productionNormalX: productionGeometry.normal.x, productionNormalY: productionGeometry.normal.y,
      positionBlocked, agreesWithExactCircle: (engine.wallCollisionCount > 0) === item.expectedContact,
    };
  });
  for (const item of geometryCases) {
    const row = geometryRows.find((candidate) => candidate.case === item.name);
    assert.equal(row.productionContact, item.expectedContact, `${item.name}: contact classification`);
    assert.equal(row.positionBlocked, item.expectedContact, `${item.name}: positionBlocked classification`);
    assert.equal(row.agreesWithExactCircle, true, `${item.name}: exact geometry agreement`);
    if (item.expectedExact === 'penetrating') assert(Math.abs(row.finalExactClearance) <= CIRCLE_RECTANGLE_EPSILON, `${item.name}: correction must end tangent`);
  }
  const freeCorner = geometryRows.find((row) => row.case === 'G5-free-near-corner');
  assert(Math.abs(freeCorner.initialExactClearance - (Math.hypot(0.2, 0.2) - DRONE_BODY_RADIUS)) < 1e-12);
  assert.equal(freeCorner.productionCorrectedX, 9.8); assert.equal(freeCorner.productionCorrectedY, 4.8);
  const cornerCorrection = geometryRows.find((row) => row.case === 'G7-penetrating-corner');
  assert(Math.abs(cornerCorrection.productionCorrectedX - (10 - cornerTangentOffset)) < 1e-12);
  assert(Math.abs(cornerCorrection.productionCorrectedY - (5 - cornerTangentOffset)) < 1e-12);

  // G8: diagonal fly-by crosses the old expanded-AABB corner while remaining physically clear.
  const flyByConfig = makeConfig({ id: 'geometry-G8-corner-fly-by', map: geometryMap, droneCount: 1, durationLimit: 4, parameters: { maxSpeed: 1, maxAcceleration: 0 } });
  const flyBy = new ExperimentEngine(flyByConfig, initialState(geometryMap, [{ position: { x: 8.5, y: 6.1 }, velocity: { x: 0.5, y: -0.5 } }]));
  flyBy.start(); let flyByMinimumClearance = minimumWallClearance(flyBy);
  while (flyBy.status === 'RUNNING') { flyBy.step(); flyByMinimumClearance = Math.min(flyByMinimumClearance, minimumWallClearance(flyBy)); }
  geometryRows.push({
    case: 'G8-positive-clearance-corner-fly-by', expectedExact: 'free throughout', initialX: 8.5, initialY: 6.1,
    initialExactClearance: circleWallClearance({ x: 8.5, y: 6.1 }, geometryWall), productionContactCount: flyBy.wallCollisionCount,
    productionCorrectedX: flyBy.drones[0].position.x, productionCorrectedY: flyBy.drones[0].position.y,
    finalExactClearance: circleWallClearance(flyBy.drones[0].position, geometryWall), exactContactInitially: false,
    productionContact: flyBy.wallCollisionCount > 0, productionGeometryClearance: '', productionNormalX: '', productionNormalY: '',
    positionBlocked: false, agreesWithExactCircle: flyBy.wallCollisionCount === 0, minimumFlyByClearance: flyByMinimumClearance,
  });
  assert(flyByMinimumClearance > 0); assert.equal(flyBy.wallCollisionCount, 0);

  const passageMap = (gap, prefix = 'passage') => {
    const centerY = 10; const corridorStart = 20; const corridorEnd = 30;
    const lowerHeight = centerY - gap / 2;
    return makeMap({
      id: `${prefix}-${gap}`, obstacles: [
        { id: `${prefix}-${gap}-lower`, type: 'wall', x: corridorStart, y: 0, width: corridorEnd - corridorStart, height: lowerHeight },
        { id: `${prefix}-${gap}-upper`, type: 'wall', x: corridorStart, y: centerY + gap / 2, width: corridorEnd - corridorStart, height: 20 - (centerY + gap / 2) },
      ],
      goal: { x: 40, y: 8, width: 6, height: 4 },
      waypoints: [
        { id: `${prefix}-${gap}-entry`, x: corridorStart, y: centerY, order: 0, passageWidth: gap },
        { id: `${prefix}-${gap}-exit`, x: corridorEnd, y: centerY, order: 1, passageWidth: gap },
      ],
      zones: [{ id: `${prefix}-${gap}-transit`, type: 'measurement', name: 'Transit', x: corridorStart, y: lowerHeight, width: corridorEnd - corridorStart, height: gap }],
    });
  };

  const runSinglePassage = (gap) => {
    const map = passageMap(gap, 'single-passage');
    const config = makeConfig({ id: `single-passage-${gap}`, map, droneCount: 1, durationLimit: 25 });
    const engine = new ExperimentEngine(config, initialState(map, [{ position: { x: 5, y: 10 }, velocity: { x: 1, y: 0 } }]));
    engine.start();
    let minimumClearance = minimumWallClearance(engine); let maximumPenetration = 0; let maximumAvoidance = 0;
    let maximumPathDeviation = 0; let firstPassTime = null;
    while (engine.status === 'RUNNING') {
      engine.step();
      const clearance = minimumWallClearance(engine);
      minimumClearance = Math.min(minimumClearance, clearance);
      maximumPenetration = Math.max(maximumPenetration, Math.max(0, -clearance));
      maximumAvoidance = Math.max(maximumAvoidance, componentMagnitude(engine.drones[0], 'obstacleRepulsion'));
      maximumPathDeviation = Math.max(maximumPathDeviation, Math.abs(engine.drones[0].position.y - 10));
      if (firstPassTime === null && engine.drones[0].position.x > 30 + DRONE_BODY_RADIUS) firstPassTime = engine.simulationTime;
    }
    const live = engine.getLiveMetrics();
    return {
      gap, physicalCategory: gap < DRONE_BODY_DIAMETER ? 'IMPOSSIBLE' : gap === DRONE_BODY_DIAMETER ? 'ZERO-CLEARANCE' : gap < 1 ? 'TIGHT' : 'PASSABLE',
      reachedOtherSide: firstPassTime !== null, firstPassTime, reachedGoal: live.goalCompletionPercent === 100,
      minimumBodyWallClearance: minimumClearance, maximumPhysicalPenetration: maximumPenetration,
      wallContactEvents: engine.wallCollisionCount, maximumObstacleAvoidance: maximumAvoidance,
      maximumPathDeviation, status: engine.status,
    };
  };
  const passageRows = [0.40, 0.43, 0.44, 0.45, 0.50, 0.60, 1.00, 2.00].map(runSinglePassage);
  for (const row of passageRows.filter((item) => item.gap < DRONE_BODY_DIAMETER)) {
    assert(!(row.reachedOtherSide && row.maximumPhysicalPenetration <= 1e-9), `gap ${row.gap}: impossible traversal must not be reported without physical penetration`);
  }

  const angleMap = makeMap({
    id: 'angle-speed-obstacle', width: 60, height: 60,
    obstacles: [{ id: 'angle-wall', type: 'wall', x: 30, y: 20, width: 4, height: 20 }],
    goal: { x: 48, y: 2, width: 8, height: 56 }, waypoints: [],
  });
  const approaches = [
    { name: 'perpendicular', start: { x: 10, y: 30 }, angle: 0 },
    { name: 'shallow-10deg', start: { x: 10, y: 17 }, angle: 10 },
    { name: 'angle-30deg', start: { x: 10, y: 13 }, angle: 30 },
    { name: 'angle-45deg', start: { x: 10, y: 8 }, angle: 45 },
    { name: 'corner-grazing', start: { x: 10, y: 19.85 }, angle: 0 },
  ];
  const speeds = [{ name: 'low', value: 0.5 }, { name: 'medium', value: 1.5 }, { name: 'high', value: 3 }];
  const angleRows = [];
  for (const approach of approaches) for (const speed of speeds) {
    const radians = approach.angle * Math.PI / 180;
    const direction = { x: Math.cos(radians), y: Math.sin(radians) };
    const goalY = Math.max(2.5, Math.min(57.5, approach.start.y + (52 - approach.start.x) * Math.tan(radians)));
    const map = clone(angleMap); map.id = `angle-${approach.name}-${speed.name}`; map.goalZones[0] = { ...map.goalZones[0], id: `${map.id}-goal`, x: 50, y: goalY - 2, width: 6, height: 4 }; map.spawnZones[0].id = `${map.id}-spawn`;
    const config = makeConfig({ id: map.id, map, droneCount: 1, durationLimit: 18 });
    const engine = new ExperimentEngine(config, initialState(map, [{ position: approach.start, velocity: { x: direction.x * speed.value, y: direction.y * speed.value } }]));
    engine.start();
    let firstAvoidanceTime = null; let clearanceAtFirstAvoidance = null; let minimumClearance = minimumWallClearance(engine);
    let maximumPenetration = 0; let maximumAvoidance = 0; let maximumDeviation = 0;
    while (engine.status === 'RUNNING') {
      const beforeTime = engine.simulationTime; const beforeClearance = minimumWallClearance(engine);
      engine.step();
      const request = componentMagnitude(engine.drones[0], 'obstacleRepulsion');
      if (firstAvoidanceTime === null && request > 1e-9) { firstAvoidanceTime = beforeTime; clearanceAtFirstAvoidance = beforeClearance; }
      maximumAvoidance = Math.max(maximumAvoidance, request);
      const clearance = minimumWallClearance(engine); minimumClearance = Math.min(minimumClearance, clearance);
      maximumPenetration = Math.max(maximumPenetration, Math.max(0, -clearance));
      const displacement = { x: engine.drones[0].position.x - approach.start.x, y: engine.drones[0].position.y - approach.start.y };
      maximumDeviation = Math.max(maximumDeviation, Math.abs(displacement.x * direction.y - displacement.y * direction.x));
    }
    angleRows.push({
      approach: approach.name, angleDegrees: approach.angle, speedLabel: speed.name, initialSpeed: speed.value,
      firstAvoidanceTime, clearanceAtFirstAvoidance, minimumBodyWallClearance: minimumClearance,
      wallContactEvents: engine.wallCollisionCount, maximumPhysicalPenetration: maximumPenetration,
      reachedGoal: engine.getLiveMetrics().goalCompletionPercent === 100, deflected: maximumDeviation > 0.05,
      maximumPathDeviation: maximumDeviation, maximumObstacleAvoidance: maximumAvoidance, status: engine.status,
    });
  }

  const pressureMap = makeMap({
    id: 'swarm-pressure-wall', width: 60, height: 60,
    obstacles: [{ id: 'pressure-wall', type: 'wall', x: 30, y: 5, width: 4, height: 50 }],
    goal: { x: 50, y: 25, width: 7, height: 10 }, waypoints: [],
  });
  const runPressure = (count) => {
    const rows = count === 8 ? 2 : 4; const columns = count / rows;
    const drones = [];
    for (let column = 0; column < columns; column += 1) for (let row = 0; row < rows; row += 1) {
      drones.push({ position: { x: 27 - column * 0.75, y: 30 + (row - (rows - 1) / 2) * 0.75 }, velocity: { x: 1.5, y: 0 } });
    }
    const frontIds = drones.map((_, index) => index).filter((index) => Math.abs(drones[index].position.x - 27) < 1e-9);
    const config = makeConfig({ id: `swarm-pressure-${count}`, map: pressureMap, droneCount: count, durationLimit: 15 });
    const engine = new ExperimentEngine(config, initialState(pressureMap, drones)); engine.start();
    let minimumFrontClearance = Infinity; let minimumAllClearance = Infinity; let maximumPenetration = 0;
    let maximumObstacleRequest = 0; let maximumSeparationRequest = 0; let maximumFinalAcceleration = 0;
    let maximumNearWall = 0; let maximumRearForwardFractionUnderPressure = 0;
    const wallContactDrones = new Set(); let wallContactTimeSteps = 0; let maximumSimultaneousWallContacts = 0; let firstWallContactTime = null;
    let hardCorrectionDroneSteps = 0;
    while (engine.status === 'RUNNING') {
      const before = engine.drones.map((drone) => ({ position: { ...drone.position }, velocity: { ...drone.velocity } }));
      engine.step();
      for (let index = 0; index < engine.drones.length; index += 1) {
        const acceleration = engine.drones[index].acceleration;
        const rawVelocity = limited({ x: before[index].velocity.x + acceleration.x * EXPERIMENT_FIXED_DT, y: before[index].velocity.y + acceleration.y * EXPERIMENT_FIXED_DT }, production.maxSpeed);
        const rawPosition = { x: before[index].position.x + rawVelocity.x * EXPERIMENT_FIXED_DT, y: before[index].position.y + rawVelocity.y * EXPERIMENT_FIXED_DT };
        if (Math.min(...pressureMap.obstacles.map((wall) => circleWallClearance(rawPosition, wall))) < -CIRCLE_RECTANGLE_EPSILON) hardCorrectionDroneSteps += 1;
      }
      const wall = pressureMap.obstacles[0];
      const frontClearance = Math.min(...frontIds.map((id) => circleWallClearance(engine.drones[id].position, wall)));
      const allClearance = minimumWallClearance(engine);
      minimumFrontClearance = Math.min(minimumFrontClearance, frontClearance); minimumAllClearance = Math.min(minimumAllClearance, allClearance);
      maximumPenetration = Math.max(maximumPenetration, Math.max(0, -allClearance));
      maximumObstacleRequest = Math.max(maximumObstacleRequest, ...engine.drones.map((drone) => componentMagnitude(drone, 'obstacleRepulsion')));
      maximumSeparationRequest = Math.max(maximumSeparationRequest, ...engine.drones.map((drone) => componentMagnitude(drone, 'droneRepulsion')));
      maximumFinalAcceleration = Math.max(maximumFinalAcceleration, ...engine.drones.map((drone) => componentMagnitude(drone, 'finalAcceleration')));
      maximumNearWall = Math.max(maximumNearWall, engine.drones.filter((drone) => drone.position.x > 27).length);
      if (frontClearance < production.obstacleClearance) {
        const rear = engine.drones.filter((drone) => !frontIds.includes(drone.id));
        maximumRearForwardFractionUnderPressure = Math.max(maximumRearForwardFractionUnderPressure, rear.filter((drone) => drone.velocity.x > 0).length / Math.max(1, rear.length));
      }
      const activeWallContacts = engine.getCollisionVisualState().activeWallDroneIds;
      if (activeWallContacts.size) {
        firstWallContactTime ??= engine.simulationTime; wallContactTimeSteps += 1;
        maximumSimultaneousWallContacts = Math.max(maximumSimultaneousWallContacts, activeWallContacts.size);
        for (const id of activeWallContacts) wallContactDrones.add(id);
      }
    }
    return {
      robots: count, rows, columns, minimumFrontBodyWallClearance: minimumFrontClearance,
      minimumAnyBodyWallClearance: minimumAllClearance, maximumPhysicalPenetration: maximumPenetration,
      wallContactEvents: engine.wallCollisionCount, realRobotContactEvents: engine.realCollisionCount,
      uniqueWallContactDrones: wallContactDrones.size, firstWallContactTime,
      wallContactDuration: wallContactTimeSteps * EXPERIMENT_FIXED_DT, maximumSimultaneousWallContacts,
      hardCorrectionDroneSteps,
      maximumObstacleRequest, maximumSeparationRequest, maximumFinalAcceleration, maximumRobotsNearWall: maximumNearWall,
      maximumRearForwardFractionUnderPressure, finalMeanX: mean(engine.drones.map((drone) => drone.position.x)), status: engine.status,
    };
  };
  const pressureRows = [8, 16].map(runPressure);

  const runBottleneck = (gap, category) => {
    const map = passageMap(gap, 'swarm-bottleneck');
    const drones = Array.from({ length: 8 }, (_, index) => ({
      position: { x: 5 + Math.floor(index / 2) * 0.8, y: 9.6 + (index % 2) * 0.8 }, velocity: { x: 0.8, y: 0 },
    }));
    const config = makeConfig({ id: `swarm-bottleneck-${gap}`, map, droneCount: drones.length, durationLimit: 35 });
    const engine = new ExperimentEngine(config, initialState(map, drones)); engine.start();
    const passed = new Set(); let firstPassTime = null; let minimumWall = minimumWallClearance(engine); let minimumBody = minimumBodyClearance(engine);
    let maximumPenetration = 0; let maximumInside = 0; let maximumCongestion = 0;
    const wallContactDrones = new Set(); let wallContactTimeSteps = 0; let maximumSimultaneousWallContacts = 0;
    let hardCorrectionDroneSteps = 0; let firstWallContactTime = null; let firstWallContactClearance = null;
    while (engine.status === 'RUNNING') {
      const before = engine.drones.map((drone) => ({ position: { ...drone.position }, velocity: { ...drone.velocity } }));
      engine.step();
      for (let index = 0; index < engine.drones.length; index += 1) {
        const acceleration = engine.drones[index].acceleration;
        const rawVelocity = limited({ x: before[index].velocity.x + acceleration.x * EXPERIMENT_FIXED_DT, y: before[index].velocity.y + acceleration.y * EXPERIMENT_FIXED_DT }, production.maxSpeed);
        const rawPosition = { x: before[index].position.x + rawVelocity.x * EXPERIMENT_FIXED_DT, y: before[index].position.y + rawVelocity.y * EXPERIMENT_FIXED_DT };
        if (Math.min(...map.obstacles.map((wall) => circleWallClearance(rawPosition, wall))) < -CIRCLE_RECTANGLE_EPSILON) hardCorrectionDroneSteps += 1;
      }
      const wallClearance = minimumWallClearance(engine); minimumWall = Math.min(minimumWall, wallClearance);
      minimumBody = Math.min(minimumBody, minimumBodyClearance(engine)); maximumPenetration = Math.max(maximumPenetration, Math.max(0, -wallClearance));
      for (const drone of engine.drones) if (drone.position.x > 30 + DRONE_BODY_RADIUS) {
        if (firstPassTime === null) firstPassTime = engine.simulationTime; passed.add(drone.id);
      }
      maximumInside = Math.max(maximumInside, engine.drones.filter((drone) => drone.position.x >= 20 && drone.position.x <= 30).length);
      maximumCongestion = Math.max(maximumCongestion, engine.drones.filter((drone) => drone.position.x >= 17 && drone.position.x < 20).length);
      const activeWallContacts = engine.getCollisionVisualState().activeWallDroneIds;
      if (activeWallContacts.size) {
        if (firstWallContactTime === null) { firstWallContactTime = engine.simulationTime; firstWallContactClearance = wallClearance; }
        wallContactTimeSteps += 1; maximumSimultaneousWallContacts = Math.max(maximumSimultaneousWallContacts, activeWallContacts.size);
        for (const id of activeWallContacts) wallContactDrones.add(id);
      }
    }
    const reached = engine.getLiveMetrics().reachedGoal;
    return {
      category, gap, robots: drones.length, passedOtherSide: passed.size, passedFraction: passed.size / drones.length,
      reachedGoal: reached, reachedGoalFraction: reached / drones.length, firstSuccessfulPassTime: firstPassTime,
      wallContactEvents: engine.wallCollisionCount, realRobotContactEvents: engine.realCollisionCount,
      uniqueWallContactDrones: wallContactDrones.size, firstWallContactTime, firstWallContactClearance,
      wallContactDuration: wallContactTimeSteps * EXPERIMENT_FIXED_DT,
      maximumSimultaneousWallContacts, hardCorrectionDroneSteps,
      minimumBodyWallClearance: minimumWall, maximumPhysicalPenetration: maximumPenetration,
      minimumBodyBodyClearance: minimumBody, maximumCongestionAtEntrance: maximumCongestion,
      maximumSimultaneouslyInside: maximumInside, impossibleGapIncorrectlyTraversed: gap < DRONE_BODY_DIAMETER && passed.size > 0,
      status: engine.status,
    };
  };
  const bottleneckRows = [
    runBottleneck(0.40, 'IMPOSSIBLE'), runBottleneck(0.50, 'TIGHT'), runBottleneck(2.00, 'NORMAL'),
  ];

  const summary = {
    runtime: { node: process.version, dt: EXPERIMENT_FIXED_DT },
    constants: { robotRadius: DRONE_BODY_RADIUS, robotDiameter: DRONE_BODY_DIAMETER, circleRectangleEpsilon: CIRCLE_RECTANGLE_EPSILON, ...production },
    fragmentation: fragmentationRows,
    geometry: geometryRows,
    passageWidths: passageRows,
    angleSpeed: angleRows,
    swarmPressure: pressureRows,
    bottleneck: bottleneckRows,
  };
  await Promise.all([
    saveCsv('fragmentation_cases.csv', fragmentationRows), saveCsv('circle_wall_cases.csv', geometryRows),
    saveCsv('passage_widths.csv', passageRows), saveCsv('obstacle_angle_speed.csv', angleRows),
    saveCsv('swarm_pressure.csv', pressureRows), saveCsv('bottleneck.csv', bottleneckRows),
    writeFile(resolve(outputDirectory, 'summary.json'), `${JSON.stringify(summary, null, 2)}\n`),
  ]);
  console.log(`Metrics and obstacle validation data written to ${outputDirectory}`);
} finally {
  await server.close();
}
