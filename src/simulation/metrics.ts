import type { DroneState } from './Drone';
import type { CommunicationGraph, SensingGraph } from './graph';
import type { HumanControlGroupSummary, SwarmMetrics } from '../types/simulation';
import { add, distance, magnitude, normalize, zero } from './vector';
import { getComponentColor } from '../visualization/componentColors';

export function calculateSwarmMetrics(
  drones: DroneState[],
  sensingGraph: SensingGraph,
  communicationGraph: CommunicationGraph,
  collisions: number,
  simulationTime: number,
  humanControlGroups: HumanControlGroupSummary[] = [],
): SwarmMetrics {
  let minDistance = Number.POSITIVE_INFINITY;
  for (let left = 0; left < drones.length; left += 1) {
    for (let right = left + 1; right < drones.length; right += 1) {
      minDistance = Math.min(minDistance, distance(drones[left].position, drones[right].position));
    }
  }
  const headingSum = drones.reduce((sum, drone) => {
    return magnitude(drone.velocity) < 1e-8 ? sum : add(sum, normalize(drone.velocity));
  }, zero());
  const largest = communicationGraph.components.reduce((maximum, component) => Math.max(maximum, component.length), 0);
  const communicationDegreeSum = communicationGraph.adjacency.reduce((sum, neighbors) => sum + neighbors.length, 0);
  const sensingDegreeSum = sensingGraph.adjacency.reduce((sum, neighbors) => sum + neighbors.length, 0);
  const manualDrones = drones.filter((drone) => drone.controlMode === 'MANUAL').length;
  return {
    drones: drones.length,
    manualDrones,
    autonomousDrones: drones.length - manualDrones,
    components: communicationGraph.components.length,
    largestComponentPercent: drones.length ? (largest / drones.length) * 100 : 0,
    averageCommunicationNeighbors: drones.length ? communicationDegreeSum / drones.length : 0,
    averageSensingNeighbors: drones.length ? sensingDegreeSum / drones.length : 0,
    minDistance: Number.isFinite(minDistance) ? minDistance : 0,
    polarization: drones.length ? magnitude(headingSum) / drones.length : 0,
    collisions,
    simulationTime,
    humanControlGroups,
    componentSummaries: communicationGraph.components
      .map((component, id) => ({
        id,
        size: component.length,
        percentage: drones.length ? (component.length / drones.length) * 100 : 0,
        color: getComponentColor(id),
        droneIds: [...component],
      }))
      .sort((left, right) => right.size - left.size || left.id - right.id),
  };
}
