import type { DroneState } from './Drone';
import type { DroneInspection, HumanControlGroupSummary, ManualNavigationState, SelectionSummary, SimulationParameters, SwarmMetrics, Vector2 } from '../types/simulation';
import { collisionCenterDistance, WORLD_HEIGHT, WORLD_WIDTH } from '../types/simulation';
import { calculateFlockingAcceleration, calculateSeparation } from './flocking';
import { buildCommunicationGraph, buildSensingGraph, type CommunicationGraph, type SensingGraph } from './graph';
import { calculateSwarmMetrics } from './metrics';
import { SeededRandom } from './random';
import { add, distance, divide, limit, magnitude, multiply, zero } from './vector';
import {
  calculateManualSteering,
  calculateSelectionCentroid,
  createGroupTargets,
  createSingleDroneTarget,
  STOP_RADIUS,
} from './manualControl';
import { getHumanControlColor } from '../visualization/componentColors';

interface HumanControlGroup {
  id: number;
  droneIds: Set<number>;
  target?: Vector2;
  navigationState: ManualNavigationState;
}

const MAX_DT_SECONDS = 0.05;
const MAX_TRAIL_POINTS = 72;
const TRAIL_INTERVAL_SECONDS = 0.09;

export class SwarmSimulation {
  readonly worldWidth = WORLD_WIDTH;
  readonly worldHeight = WORLD_HEIGHT;
  drones: DroneState[] = [];
  sensingGraph: SensingGraph = { adjacency: [], edges: [] };
  communicationGraph: CommunicationGraph = { adjacency: [], edges: [], components: [] };
  parameters: SimulationParameters;
  simulationTime = 0;
  collisionCount = 0;
  private activeContacts = new Set<string>();
  private trailAccumulator = 0;
  private nextManualGroupId = 1;
  private humanControlGroups = new Map<number, HumanControlGroup>();

  constructor(parameters: SimulationParameters) {
    this.parameters = structuredClone(parameters);
    this.reset(parameters.seed);
  }

  updateParameters(parameters: SimulationParameters): void {
    this.parameters = structuredClone(parameters);
    this.rebuildNeighborhoods();
  }

  reset(seed = this.parameters.seed): void {
    this.parameters.seed = seed;
    const random = new SeededRandom(seed);
    this.drones = [];
    const spawnWidth = Math.min(this.worldWidth - 4, Math.max(14, Math.sqrt(this.parameters.droneCount) * 1.9));
    const spawnHeight = Math.min(this.worldHeight - 4, spawnWidth * 0.6);
    const spawnLeft = (this.worldWidth - spawnWidth) / 2;
    const spawnBottom = (this.worldHeight - spawnHeight) / 2;
    for (let id = 0; id < this.parameters.droneCount; id += 1) {
      let position = {
        x: random.range(spawnLeft, spawnLeft + spawnWidth),
        y: random.range(spawnBottom, spawnBottom + spawnHeight),
      };
      for (let attempt = 0; attempt < 30; attempt += 1) {
        if (this.drones.every((drone) => distance(position, drone.position) > collisionCenterDistance(this.parameters.collisionDistance))) break;
        position = {
          x: random.range(spawnLeft, spawnLeft + spawnWidth),
          y: random.range(spawnBottom, spawnBottom + spawnHeight),
        };
      }
      const angle = random.range(0, Math.PI * 2);
      const speed = this.parameters.desiredSpeed * random.range(0.85, 1.15);
      this.drones.push({
        id,
        position,
        velocity: { x: Math.cos(angle) * speed, y: Math.sin(angle) * speed },
        acceleration: { x: 0, y: 0 },
        sensingNeighbors: [],
        communicationNeighbors: [],
        componentId: id,
        controlMode: 'AUTONOMOUS',
        manualNavigationState: 'IDLE',
        trail: [{ ...position }],
      });
    }
    this.simulationTime = 0;
    this.collisionCount = 0;
    this.activeContacts.clear();
    this.trailAccumulator = 0;
    this.nextManualGroupId = 1;
    this.humanControlGroups.clear();
    this.rebuildNeighborhoods();
  }

  randomize(): number {
    const newSeed = Math.floor(Math.random() * 2_147_483_647);
    this.reset(newSeed);
    return newSeed;
  }

  step(realDt: number, recordTrails: boolean): void {
    const dt = Math.min(Math.max(realDt, 0), MAX_DT_SECONDS) * this.parameters.timeScale;
    if (dt <= 0) return;
    const accelerations = this.drones.map((drone, index) => {
      const sensingNeighbors = this.sensingGraph.adjacency[index] ?? [];
      drone.sensingNeighbors = sensingNeighbors;
      const neighbors = sensingNeighbors.map((neighborId) => this.drones[neighborId]);
      let acceleration;
      if (drone.controlMode === 'MANUAL') {
        const navigation = calculateManualSteering(drone, this.parameters);
        const separation = this.parameters.separation.enabled
          ? multiply(calculateSeparation(drone, neighbors, this.parameters), this.parameters.separation.weight * 0.75)
          : zero();
        acceleration = add(navigation, separation);
      } else {
        acceleration = calculateFlockingAcceleration(drone, neighbors, this.parameters);
      }
      if (this.parameters.boundaryMode === 'repulsion') {
        acceleration = add(acceleration, this.boundaryRepulsion(drone));
      }
      return limit(acceleration, this.parameters.maxAcceleration);
    });

    this.drones.forEach((drone, index) => {
      drone.acceleration = accelerations[index];
      drone.velocity = limit(add(drone.velocity, multiply(drone.acceleration, dt)), this.parameters.maxSpeed);
      if (drone.controlMode === 'MANUAL') {
        if (drone.manualTarget && distance(drone.position, drone.manualTarget) <= STOP_RADIUS) {
          drone.velocity = zero();
          drone.acceleration = zero();
          drone.manualNavigationState = 'ARRIVED';
        } else if (drone.manualTarget) {
          drone.manualNavigationState = 'MOVING';
        } else if (magnitude(drone.velocity) < 0.03) {
          drone.velocity = zero();
          drone.manualNavigationState = 'IDLE';
        }
      }
      drone.position = add(drone.position, multiply(drone.velocity, dt));
      this.applyBoundary(drone);
    });
    this.simulationTime += dt;
    this.trailAccumulator += dt;
    if (recordTrails && this.trailAccumulator >= TRAIL_INTERVAL_SECONDS) {
      this.trailAccumulator = 0;
      for (const drone of this.drones) {
        drone.trail.push({ ...drone.position });
        if (drone.trail.length > MAX_TRAIL_POINTS) drone.trail.shift();
      }
    } else if (!recordTrails) {
      for (const drone of this.drones) drone.trail.length = 0;
    }
    this.rebuildNeighborhoods();
    this.updateCollisions();
    this.refreshHumanControlGroupStates();
  }

  getMetrics(): SwarmMetrics {
    return calculateSwarmMetrics(this.drones, this.sensingGraph, this.communicationGraph, this.collisionCount, this.simulationTime, this.getHumanControlGroupSummaries());
  }

  inspectDrone(id: number): DroneInspection | null {
    const drone = this.drones[id];
    if (!drone) return null;
    return {
      id,
      position: { ...drone.position },
      velocity: { ...drone.velocity },
      speed: magnitude(drone.velocity),
      sensingNeighbors: drone.sensingNeighbors.length,
      communicationNeighbors: drone.communicationNeighbors.length,
      componentId: drone.componentId,
      controlMode: drone.controlMode,
      manualGroupId: drone.manualGroupId ?? null,
      navigationState: drone.manualNavigationState,
      targetDistance: drone.manualTarget ? distance(drone.position, drone.manualTarget) : null,
    };
  }

  takeControl(droneIds: Iterable<number>): void {
    const selected = [...new Set(droneIds)]
      .map((id) => this.drones[id])
      .filter((drone): drone is DroneState => Boolean(drone));
    if (!selected.length) return;
    const manualGroupId = this.nextManualGroupId;
    this.nextManualGroupId += 1;
    for (const drone of selected) this.removeDroneFromHumanControlGroup(drone);
    this.humanControlGroups.set(manualGroupId, {
      id: manualGroupId,
      droneIds: new Set(selected.map((drone) => drone.id)),
      navigationState: 'IDLE',
    });
    for (const drone of selected) {
      drone.controlMode = 'MANUAL';
      drone.manualGroupId = manualGroupId;
      drone.manualTarget = undefined;
      drone.manualNavigationState = 'IDLE';
    }
  }

  stopManualDrones(droneIds: Iterable<number>): void {
    const ids = this.expandToHumanControlGroups(droneIds);
    for (const id of ids) {
      const drone = this.drones[id];
      if (!drone || drone.controlMode !== 'MANUAL') continue;
      drone.manualTarget = undefined;
      drone.manualNavigationState = 'IDLE';
    }
    for (const groupId of this.groupIdsForDrones(ids)) {
      const group = this.humanControlGroups.get(groupId);
      if (group) {
        group.target = undefined;
        group.navigationState = 'IDLE';
      }
    }
  }

  releaseControl(droneIds: Iterable<number>): void {
    for (const id of droneIds) {
      const drone = this.drones[id];
      if (!drone) continue;
      this.removeDroneFromHumanControlGroup(drone);
      drone.controlMode = 'AUTONOMOUS';
      drone.manualGroupId = undefined;
      drone.manualTarget = undefined;
      drone.manualNavigationState = 'IDLE';
    }
  }

  releaseAllControl(): void {
    this.releaseControl(this.drones.map((drone) => drone.id));
    this.humanControlGroups.clear();
  }

  setManualDestination(droneIds: Iterable<number>, destination: Vector2): boolean {
    const selected = [...new Set(droneIds)]
      .map((id) => this.drones[id])
      .filter((drone): drone is DroneState => Boolean(drone && drone.controlMode === 'MANUAL'));
    const selectedGroupIds = [...new Set(selected.map((drone) => drone.manualGroupId).filter((id): id is number => id !== undefined))];
    if (!selectedGroupIds.length) return false;
    for (const groupId of selectedGroupIds) {
      const group = this.humanControlGroups.get(groupId);
      if (!group) continue;
      const controlled = [...group.droneIds].map((id) => this.drones[id]).filter((drone): drone is DroneState => Boolean(drone));
      const targets = controlled.length === 1
        ? new Map([[controlled[0].id, createSingleDroneTarget(destination)]])
        : createGroupTargets(controlled, destination);
      group.target = { ...destination };
      group.navigationState = 'MOVING';
      for (const drone of controlled) {
        const target = targets.get(drone.id);
        drone.manualTarget = target
          ? {
              x: Math.max(0, Math.min(this.worldWidth, target.x)),
              y: Math.max(0, Math.min(this.worldHeight, target.y)),
            }
          : undefined;
        drone.manualNavigationState = 'MOVING';
      }
    }
    return true;
  }

  getHumanControlGroupSummaries(): HumanControlGroupSummary[] {
    return [...this.humanControlGroups.values()].map((group) => ({
      id: group.id,
      droneIds: [...group.droneIds],
      size: group.droneIds.size,
      color: getHumanControlColor(group.id),
      target: group.target ? { ...group.target } : null,
      navigationState: group.navigationState,
    })).sort((left, right) => left.id - right.id);
  }

  getSelectionSummary(droneIds: Iterable<number>): SelectionSummary {
    const selected = [...droneIds].map((id) => this.drones[id]).filter((drone): drone is DroneState => Boolean(drone));
    if (!selected.length) {
      return {
        count: 0, label: 'No drones selected', manualCount: 0, autonomousCount: 0,
        componentIds: [], centroid: null, averageSpeed: 0, target: null,
        targetDistance: null, navigationState: null, manualGroupId: null, singleDrone: null,
      };
    }
    const manual = selected.filter((drone) => drone.controlMode === 'MANUAL');
    const componentIds = [...new Set(selected.map((drone) => drone.componentId))].sort((a, b) => a - b);
    const exactComponent = this.communicationGraph.components.findIndex((component) =>
      component.length === selected.length && component.every((id) => selected.some((drone) => drone.id === id)),
    );
    const targetDrones = manual.filter((drone) => drone.manualTarget);
    const target = targetDrones.length
      ? divide(targetDrones.reduce((sum, drone) => add(sum, drone.manualTarget!), zero()), targetDrones.length)
      : null;
    const targetDistance = targetDrones.length
      ? targetDrones.reduce((sum, drone) => sum + distance(drone.position, drone.manualTarget!), 0) / targetDrones.length
      : null;
    const navigationState = manual.some((drone) => drone.manualNavigationState === 'MOVING')
      ? 'MOVING'
      : manual.length && manual.every((drone) => drone.manualNavigationState === 'ARRIVED')
        ? 'ARRIVED'
        : manual.length ? 'IDLE' : null;
    const manualGroupIds = [...new Set(manual.map((drone) => drone.manualGroupId).filter((id): id is number => id !== undefined))];
    const manualGroupId = manual.length === selected.length && manualGroupIds.length === 1 ? manualGroupIds[0] : null;
    return {
      count: selected.length,
      label: selected.length === 1
        ? `Drone #${selected[0].id}`
        : manualGroupId !== null
          ? `Control Group ${manualGroupId}`
          : exactComponent >= 0 ? `Group ${exactComponent + 1}` : `Selection Group (${selected.length})`,
      manualCount: manual.length,
      autonomousCount: selected.length - manual.length,
      componentIds,
      centroid: calculateSelectionCentroid(selected),
      averageSpeed: selected.reduce((sum, drone) => sum + magnitude(drone.velocity), 0) / selected.length,
      target,
      targetDistance,
      navigationState,
      manualGroupId,
      singleDrone: selected.length === 1 ? this.inspectDrone(selected[0].id) : null,
    };
  }

  findDroneAt(worldX: number, worldY: number, radius = 0.9): number | null {
    let selected: number | null = null;
    let nearest = radius;
    for (const drone of this.drones) {
      const separation = Math.hypot(drone.position.x - worldX, drone.position.y - worldY);
      if (separation <= nearest) {
        selected = drone.id;
        nearest = separation;
      }
    }
    return selected;
  }

  private removeDroneFromHumanControlGroup(drone: DroneState): void {
    if (drone.manualGroupId === undefined) return;
    const group = this.humanControlGroups.get(drone.manualGroupId);
    group?.droneIds.delete(drone.id);
    if (group && group.droneIds.size === 0) this.humanControlGroups.delete(group.id);
  }

  private expandToHumanControlGroups(droneIds: Iterable<number>): Set<number> {
    const expanded = new Set<number>();
    for (const id of droneIds) {
      const drone = this.drones[id];
      if (!drone) continue;
      const group = drone.manualGroupId === undefined ? undefined : this.humanControlGroups.get(drone.manualGroupId);
      if (group) for (const memberId of group.droneIds) expanded.add(memberId);
      else expanded.add(id);
    }
    return expanded;
  }

  private groupIdsForDrones(droneIds: Iterable<number>): Set<number> {
    const ids = new Set<number>();
    for (const id of droneIds) {
      const groupId = this.drones[id]?.manualGroupId;
      if (groupId !== undefined) ids.add(groupId);
    }
    return ids;
  }

  private refreshHumanControlGroupStates(): void {
    for (const group of this.humanControlGroups.values()) {
      const members = [...group.droneIds].map((id) => this.drones[id]).filter((drone): drone is DroneState => Boolean(drone));
      group.navigationState = members.some((drone) => drone.manualNavigationState === 'MOVING')
        ? 'MOVING'
        : members.length > 0 && members.every((drone) => drone.manualNavigationState === 'ARRIVED')
          ? 'ARRIVED'
          : 'IDLE';
    }
  }

  private rebuildNeighborhoods(): void {
    this.sensingGraph = buildSensingGraph(this.drones, this.parameters.sensingRange);
    this.communicationGraph = buildCommunicationGraph(this.drones, this.parameters.communicationRange);
    this.communicationGraph.components.forEach((component, componentId) => {
      for (const droneId of component) this.drones[droneId].componentId = componentId;
    });
    this.drones.forEach((drone, index) => {
      drone.sensingNeighbors = this.sensingGraph.adjacency[index] ?? [];
      drone.communicationNeighbors = this.communicationGraph.adjacency[index] ?? [];
    });
  }

  private boundaryRepulsion(drone: DroneState) {
    const margin = 7;
    const strength = this.parameters.maxAcceleration * 1.7;
    let x = 0;
    let y = 0;
    if (drone.position.x < margin) x += strength * (1 - drone.position.x / margin);
    if (drone.position.x > this.worldWidth - margin) x -= strength * (1 - (this.worldWidth - drone.position.x) / margin);
    if (drone.position.y < margin) y += strength * (1 - drone.position.y / margin);
    if (drone.position.y > this.worldHeight - margin) y -= strength * (1 - (this.worldHeight - drone.position.y) / margin);
    return { x, y };
  }

  private applyBoundary(drone: DroneState): void {
    if (this.parameters.boundaryMode === 'wrap') {
      drone.position.x = (drone.position.x + this.worldWidth) % this.worldWidth;
      drone.position.y = (drone.position.y + this.worldHeight) % this.worldHeight;
      return;
    }
    if (this.parameters.boundaryMode === 'bounce') {
      if (drone.position.x < 0 || drone.position.x > this.worldWidth) drone.velocity.x *= -1;
      if (drone.position.y < 0 || drone.position.y > this.worldHeight) drone.velocity.y *= -1;
    }
    drone.position.x = Math.min(this.worldWidth, Math.max(0, drone.position.x));
    drone.position.y = Math.min(this.worldHeight, Math.max(0, drone.position.y));
  }

  private updateCollisions(): void {
    const currentContacts = new Set<string>();
    for (let left = 0; left < this.drones.length; left += 1) {
      for (let right = left + 1; right < this.drones.length; right += 1) {
        if (distance(this.drones[left].position, this.drones[right].position) < collisionCenterDistance(this.parameters.collisionDistance)) {
          const key = `${left}:${right}`;
          currentContacts.add(key);
          if (!this.activeContacts.has(key)) this.collisionCount += 1;
        }
      }
    }
    this.activeContacts = currentContacts;
  }
}
