import type { DroneState } from './Drone';
import { distance } from './vector';

export interface ProximityGraph {
  adjacency: number[][];
  edges: Array<[number, number]>;
}

export type SensingGraph = ProximityGraph;

export interface CommunicationGraph extends ProximityGraph {
  components: number[][];
}

function buildProximityGraph(drones: DroneState[], radius: number): ProximityGraph {
  const adjacency = Array.from({ length: drones.length }, () => [] as number[]);
  const edges: Array<[number, number]> = [];
  for (let left = 0; left < drones.length; left += 1) {
    for (let right = left + 1; right < drones.length; right += 1) {
      if (distance(drones[left].position, drones[right].position) <= radius) {
        adjacency[left].push(right);
        adjacency[right].push(left);
        edges.push([left, right]);
      }
    }
  }
  return { adjacency, edges };
}

export function buildSensingGraph(drones: DroneState[], sensingRange: number): SensingGraph {
  return buildProximityGraph(drones, sensingRange);
}

export function findConnectedComponents(adjacency: number[][]): number[][] {
  const visited = new Uint8Array(adjacency.length);
  const components: number[][] = [];
  for (let origin = 0; origin < adjacency.length; origin += 1) {
    if (visited[origin]) continue;
    const component: number[] = [];
    const stack = [origin];
    visited[origin] = 1;
    while (stack.length) {
      const current = stack.pop()!;
      component.push(current);
      for (const neighbor of adjacency[current]) {
        if (!visited[neighbor]) {
          visited[neighbor] = 1;
          stack.push(neighbor);
        }
      }
    }
    components.push(component);
  }
  return components;
}

export function buildCommunicationGraph(drones: DroneState[], communicationRange: number): CommunicationGraph {
  const { adjacency, edges } = buildProximityGraph(drones, communicationRange);
  return { adjacency, edges, components: findConnectedComponents(adjacency) };
}
