import type { SwarmMetrics } from '../types/simulation';

export function MetricsPanel({ metrics }: { metrics: SwarmMetrics }) {
  const items = [
    ['Drones', metrics.drones.toString()],
    ['Manual', metrics.manualDrones.toString()],
    ['Autonomous', metrics.autonomousDrones.toString()],
    ['Connected Components', metrics.components.toString()],
    ['Largest Component', `${metrics.largestComponentPercent.toFixed(0)}%`],
    ['Avg Comm Neighbors', metrics.averageCommunicationNeighbors.toFixed(1)],
    ['Avg Sensing Neighbors', metrics.averageSensingNeighbors.toFixed(1)],
    ['Min Distance', `${metrics.minDistance.toFixed(2)} m`],
    ['Alignment', `${(metrics.polarization * 100).toFixed(0)}%`],
    ['Collisions', metrics.collisions.toString()],
    ['Simulation Time', `${metrics.simulationTime.toFixed(1)} s`],
  ];
  return <footer className="metrics-panel">{items.map(([label, value]) => <div className="metric" key={label}><span>{label}</span><strong>{value}</strong></div>)}</footer>;
}
