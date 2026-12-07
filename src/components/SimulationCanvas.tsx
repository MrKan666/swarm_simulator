import { useEffect, useRef } from 'react';
import type { SwarmSimulation } from '../simulation/SwarmSimulation';
import type { SelectionSummary, SwarmMetrics, Vector2, VisualizationSettings } from '../types/simulation';
import { distance, normalize } from '../simulation/vector';
import { getComponentColor, getHumanControlColor } from '../visualization/componentColors';

interface Props {
  simulation: SwarmSimulation;
  running: boolean;
  visualization: VisualizationSettings;
  selectedDroneIds: ReadonlySet<number>;
  hoveredDroneIds: ReadonlySet<number>;
  canSetTarget: boolean;
  onDroneSelection: (id: number, additive: boolean) => void;
  onMapTarget: (target: Vector2) => void;
  onMetrics: (metrics: SwarmMetrics, selection: SelectionSummary) => void;
}

interface Transform {
  scale: number;
  offsetX: number;
  offsetY: number;
}

interface CommunicationLinkRenderData {
  leftId: number;
  rightId: number;
  distanceMeters: number;
  selected: boolean;
}

function buildCommunicationLinkRenderData(
  simulation: SwarmSimulation,
  selectedDroneIds: ReadonlySet<number>,
): CommunicationLinkRenderData[] {
  return simulation.communicationGraph.edges
    .filter(([leftId, rightId]) => leftId < rightId)
    .map(([leftId, rightId]) => ({
      leftId,
      rightId,
      distanceMeters: distance(simulation.drones[leftId].position, simulation.drones[rightId].position),
      selected: selectedDroneIds.has(leftId) || selectedDroneIds.has(rightId),
    }));
}

function getTransform(width: number, height: number, worldWidth: number, worldHeight: number): Transform {
  const padding = 22;
  const scale = Math.min((width - padding * 2) / worldWidth, (height - padding * 2) / worldHeight);
  return {
    scale,
    offsetX: (width - worldWidth * scale) / 2,
    offsetY: (height - worldHeight * scale) / 2,
  };
}

export function SimulationCanvas(props: Props) {
  const { simulation, onMetrics } = props;
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const pointerStartRef = useRef<{ x: number; y: number; pointerId: number } | null>(null);
  const runningRef = useRef(props.running);
  const visualizationRef = useRef(props.visualization);
  const selectedRef = useRef(props.selectedDroneIds);
  const hoveredRef = useRef(props.hoveredDroneIds);
  runningRef.current = props.running;
  visualizationRef.current = props.visualization;
  selectedRef.current = props.selectedDroneIds;
  hoveredRef.current = props.hoveredDroneIds;

  useEffect(() => {
    const canvas = canvasRef.current!;
    const context = canvas.getContext('2d')!;
    let frame = 0;
    let previousTime = performance.now();
    let lastMetrics = 0;

    const resize = () => {
      const rect = canvas.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const width = Math.max(1, Math.round(rect.width * dpr));
      const height = Math.max(1, Math.round(rect.height * dpr));
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
      }
      context.setTransform(dpr, 0, 0, dpr, 0, 0);
      return { width: rect.width, height: rect.height };
    };

    const draw = (width: number, height: number) => {
      const activeSimulation = simulation;
      const visual = visualizationRef.current;
      const transform = getTransform(width, height, activeSimulation.worldWidth, activeSimulation.worldHeight);
      const sx = (x: number) => transform.offsetX + x * transform.scale;
      const sy = (y: number) => transform.offsetY + (activeSimulation.worldHeight - y) * transform.scale;

      context.clearRect(0, 0, width, height);
      context.fillStyle = '#060a10';
      context.fillRect(0, 0, width, height);
      context.strokeStyle = 'rgba(122, 160, 190, 0.10)';
      context.lineWidth = 1;
      for (let x = 0; x <= activeSimulation.worldWidth; x += 10) {
        context.beginPath(); context.moveTo(sx(x), sy(0)); context.lineTo(sx(x), sy(activeSimulation.worldHeight)); context.stroke();
      }
      for (let y = 0; y <= activeSimulation.worldHeight; y += 10) {
        context.beginPath(); context.moveTo(sx(0), sy(y)); context.lineTo(sx(activeSimulation.worldWidth), sy(y)); context.stroke();
      }
      context.strokeStyle = 'rgba(106, 153, 185, 0.35)';
      context.strokeRect(sx(0), sy(activeSimulation.worldHeight), activeSimulation.worldWidth * transform.scale, activeSimulation.worldHeight * transform.scale);

      if (visual.sensingLinks) {
        context.save();
        context.strokeStyle = 'rgba(101, 227, 171, 0.18)';
        context.lineWidth = 0.8;
        context.setLineDash([3, 5]);
        for (const [leftId, rightId] of activeSimulation.sensingGraph.edges) {
          const left = activeSimulation.drones[leftId];
          const right = activeSimulation.drones[rightId];
          context.beginPath();
          context.moveTo(sx(left.position.x), sy(left.position.y));
          context.lineTo(sx(right.position.x), sy(right.position.y));
          context.stroke();
        }
        context.restore();
      }

      if (visual.communicationLinks) {
        const links = buildCommunicationLinkRenderData(activeSimulation, selectedRef.current);
        for (const link of links) {
          const left = activeSimulation.drones[link.leftId];
          const right = activeSimulation.drones[link.rightId];
          context.strokeStyle = link.selected ? 'rgba(112, 235, 255, 0.98)' : 'rgba(47, 190, 229, 0.68)';
          context.lineWidth = link.selected ? 3.2 : 1.9;
          context.beginPath();
          context.moveTo(sx(left.position.x), sy(left.position.y));
          context.lineTo(sx(right.position.x), sy(right.position.y));
          context.stroke();
        }
        if (visual.showLinkDistances) {
          context.font = '10px ui-monospace, monospace';
          context.textAlign = 'center';
          context.textBaseline = 'middle';
          for (const link of links) {
            const left = activeSimulation.drones[link.leftId];
            const right = activeSimulation.drones[link.rightId];
            const midX = (sx(left.position.x) + sx(right.position.x)) / 2;
            const midY = (sy(left.position.y) + sy(right.position.y)) / 2;
            const label = `${link.distanceMeters.toFixed(1)} m`;
            const labelWidth = context.measureText(label).width + 8;
            const labelHeight = 16;
            context.fillStyle = link.selected ? 'rgba(10, 27, 36, 0.96)' : 'rgba(6, 12, 18, 0.82)';
            context.beginPath();
            context.roundRect(midX - labelWidth / 2, midY - labelHeight / 2, labelWidth, labelHeight, 4);
            context.fill();
            context.fillStyle = link.selected ? '#d8f9ff' : '#b9dbe5';
            context.fillText(label, midX, midY + 0.5);
          }
          context.textAlign = 'start';
          context.textBaseline = 'alphabetic';
        }
      }

      const highlightedNeighbors = new Set<number>();
      for (const selectedId of selectedRef.current) {
        for (const neighborId of activeSimulation.drones[selectedId]?.communicationNeighbors ?? []) highlightedNeighbors.add(neighborId);
      }
      for (const drone of activeSimulation.drones) {
        const x = sx(drone.position.x);
        const y = sy(drone.position.y);
        const componentColor = visual.connectedComponents ? getComponentColor(drone.componentId) : '#48d7ff';

        if (visual.trails && drone.trail.length > 1) {
          context.strokeStyle = `${componentColor}70`;
          context.lineWidth = 1.2;
          context.beginPath();
          drone.trail.forEach((point, index) => index ? context.lineTo(sx(point.x), sy(point.y)) : context.moveTo(sx(point.x), sy(point.y)));
          context.stroke();
        }
        if (visual.sensingRadius) {
          context.strokeStyle = 'rgba(97, 227, 171, 0.12)';
          context.beginPath(); context.arc(x, y, activeSimulation.parameters.sensingRange * transform.scale, 0, Math.PI * 2); context.stroke();
        }
        if (visual.communicationRadius) {
          context.strokeStyle = 'rgba(72, 215, 255, 0.12)';
          context.beginPath(); context.arc(x, y, activeSimulation.parameters.communicationRange * transform.scale, 0, Math.PI * 2); context.stroke();
        }

        const isSelected = selectedRef.current.has(drone.id);
        const isHovered = hoveredRef.current.has(drone.id);
        const radius = isSelected ? 6 : isHovered || highlightedNeighbors.has(drone.id) ? 5 : 4;
        context.globalAlpha = hoveredRef.current.size && !isHovered ? 0.34 : 1;
        context.fillStyle = componentColor;
        context.beginPath(); context.arc(x, y, radius, 0, Math.PI * 2); context.fill();
        if (drone.controlMode === 'MANUAL') {
          context.strokeStyle = getHumanControlColor(drone.manualGroupId ?? 0);
          context.lineWidth = 2;
          context.beginPath(); context.arc(x, y, radius + 3, 0, Math.PI * 2); context.stroke();
        }
        if (isSelected || highlightedNeighbors.has(drone.id)) {
          context.strokeStyle = isSelected ? '#ffffff' : '#8deaff';
          context.lineWidth = 2;
          context.beginPath(); context.arc(x, y, radius + (drone.controlMode === 'MANUAL' ? 6 : 3), 0, Math.PI * 2); context.stroke();
        }

        const direction = normalize(drone.velocity);
        const noseLength = 11;
        context.strokeStyle = componentColor;
        context.lineWidth = 2;
        context.beginPath(); context.moveTo(x, y); context.lineTo(x + direction.x * noseLength, y - direction.y * noseLength); context.stroke();
        if (visual.velocityVectors) {
          const vectorScale = 9;
          context.strokeStyle = 'rgba(234, 246, 255, 0.65)';
          context.beginPath(); context.moveTo(x, y); context.lineTo(x + drone.velocity.x * vectorScale, y - drone.velocity.y * vectorScale); context.stroke();
        }
        if (visual.droneIds) {
          context.fillStyle = '#dbeaf3';
          context.font = '10px ui-monospace, monospace';
          context.fillText(String(drone.id), x + 7, y - 7);
        }
        context.globalAlpha = 1;
      }

      for (const group of activeSimulation.getHumanControlGroupSummaries()) {
        if (!group.target || !group.droneIds.length) continue;
        const members = group.droneIds.map((id) => activeSimulation.drones[id]).filter(Boolean);
        if (!members.length) continue;
        const centroid = members.reduce((sum, drone) => ({ x: sum.x + drone.position.x, y: sum.y + drone.position.y }), { x: 0, y: 0 });
        centroid.x /= members.length;
        centroid.y /= members.length;
        const color = group.color;
        const fromX = sx(centroid.x);
        const fromY = sy(centroid.y);
        const targetX = sx(group.target.x);
        const targetY = sy(group.target.y);
        context.save();
        context.strokeStyle = color;
        context.globalAlpha = 0.72;
        context.lineWidth = 1.5;
        context.setLineDash([7, 6]);
        context.beginPath(); context.moveTo(fromX, fromY); context.lineTo(targetX, targetY); context.stroke();
        context.setLineDash([]);
        context.globalAlpha = 1;
        context.strokeStyle = color;
        context.lineWidth = 2;
        context.beginPath(); context.arc(targetX, targetY, 10, 0, Math.PI * 2); context.stroke();
        context.beginPath(); context.arc(targetX, targetY, 3, 0, Math.PI * 2); context.fillStyle = color; context.fill();
        context.fillStyle = color;
        context.font = '10px ui-monospace, monospace';
        context.fillText(`CONTROL GROUP ${group.id} TARGET`, targetX + 14, targetY - 8);
        context.restore();
      }
      context.fillStyle = 'rgba(203, 224, 237, 0.6)';
      context.font = '11px ui-monospace, monospace';
      context.fillText('100 m', sx(activeSimulation.worldWidth) - 34, sy(0) + 15);
      context.save();
      context.translate(sx(0) - 9, sy(activeSimulation.worldHeight) + 36);
      context.rotate(-Math.PI / 2);
      context.fillText('60 m', 0, 0);
      context.restore();
    };

    const tick = (now: number) => {
      const dt = (now - previousTime) / 1000;
      previousTime = now;
      if (runningRef.current) simulation.step(dt, visualizationRef.current.trails);
      const size = resize();
      draw(size.width, size.height);
      if (now - lastMetrics >= 125) {
        lastMetrics = now;
        onMetrics(simulation.getMetrics(), simulation.getSelectionSummary(selectedRef.current));
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [simulation, onMetrics]);

  const screenToWorld = (clientX: number, clientY: number): Vector2 | null => {
    const canvas = canvasRef.current!;
    const rect = canvas.getBoundingClientRect();
    const transform = getTransform(rect.width, rect.height, props.simulation.worldWidth, props.simulation.worldHeight);
    const worldX = (clientX - rect.left - transform.offsetX) / transform.scale;
    const worldY = props.simulation.worldHeight - (clientY - rect.top - transform.offsetY) / transform.scale;
    if (worldX < 0 || worldX > props.simulation.worldWidth || worldY < 0 || worldY > props.simulation.worldHeight) return null;
    return { x: worldX, y: worldY };
  };

  const onPointerDown = (event: React.PointerEvent<HTMLCanvasElement>) => {
    pointerStartRef.current = { x: event.clientX, y: event.clientY, pointerId: event.pointerId };
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const onPointerUp = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const start = pointerStartRef.current;
    pointerStartRef.current = null;
    if (!start || start.pointerId !== event.pointerId || Math.hypot(event.clientX - start.x, event.clientY - start.y) > 6) return;
    const world = screenToWorld(event.clientX, event.clientY);
    if (!world) return;
    const droneId = props.simulation.findDroneAt(world.x, world.y, 1.2);
    if (droneId !== null) {
      props.onDroneSelection(droneId, event.shiftKey || event.metaKey);
    } else if (props.canSetTarget) {
      props.onMapTarget(world);
    }
  };

  return (
    <canvas
      ref={canvasRef}
      className={`simulation-canvas ${props.canSetTarget ? 'target-cursor' : ''}`}
      onPointerDown={onPointerDown}
      onPointerUp={onPointerUp}
      aria-label="Interactive two-dimensional drone swarm simulation"
    />
  );
}
