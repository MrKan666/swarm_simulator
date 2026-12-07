import { useEffect, useRef, useState } from 'react';
import { allMapObjects, appendMapObject, appendWaypoint, orderedWaypoints, removeMapObject, removeWaypoint, replaceMapObject, replaceWaypoint, type ExperimentMap, type MapObjectType, type MapRectangle, type RouteWaypoint } from '../maps/mapTypes';
import type { MapTool } from './MapToolbar';
import { checkpointLine } from '../route/checkpointGeometry';

interface Point { x: number; y: number }
interface DragState { mode: 'create' | 'move' | 'resize' | 'move-waypoint' | 'pan'; startWorld: Point; original?: MapRectangle; waypoint?: RouteWaypoint; startPan: Point }
const COLORS = { rectangle: '#657987', wall: '#c0d0d8', spawn: '#55e2a3', goal: '#59dcff', measurement: '#ffcf5a' };

export function MapCanvas(props: { map: ExperimentMap; tool: MapTool; selectedId: string | null; showGrid: boolean; snap: boolean; onSelect: (id: string | null) => void; onCommit: (map: ExperimentMap) => void }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const dragRef = useRef<DragState | null>(null);
  const [preview, setPreview] = useState<ExperimentMap | null>(null);
  const [pan, setPan] = useState<Point>({ x: 0, y: 0 });
  const map = preview ?? props.map;

  const transform = (canvas: HTMLCanvasElement) => {
    const rect = canvas.getBoundingClientRect(); const pad = 24;
    const scale = Math.min((rect.width - 2 * pad) / props.map.world.width, (rect.height - 2 * pad) / props.map.world.height);
    return { scale, ox: (rect.width - props.map.world.width * scale) / 2 + pan.x, oy: (rect.height - props.map.world.height * scale) / 2 + pan.y };
  };
  const worldToScreen = (p: Point): Point => { const t = transform(canvasRef.current!); return { x: t.ox + p.x * t.scale, y: t.oy + (props.map.world.height - p.y) * t.scale }; };
  const screenToWorld = (x: number, y: number): Point => { const c = canvasRef.current!; const r = c.getBoundingClientRect(); const t = transform(c); return { x: (x - r.left - t.ox) / t.scale, y: props.map.world.height - (y - r.top - t.oy) / t.scale }; };
  const snapPoint = (p: Point): Point => props.snap ? { x: Math.round(p.x / props.map.grid.size) * props.map.grid.size, y: Math.round(p.y / props.map.grid.size) * props.map.grid.size } : p;
  const normalized = (a: Point, b: Point, type: MapObjectType): MapRectangle => ({ id: `${type}-${crypto.randomUUID()}`, type, name: type === 'measurement' ? 'Measurement Zone' : undefined, x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), width: Math.abs(b.x - a.x), height: Math.abs(b.y - a.y) });
  const hit = (p: Point) => [...allMapObjects(props.map)].reverse().find((o) => p.x >= o.x && p.x <= o.x + o.width && p.y >= o.y && p.y <= o.y + o.height);
  const hitWaypoint = (p: Point) => [...orderedWaypoints(props.map)].reverse().find((waypoint) => Math.hypot(waypoint.x - p.x, waypoint.y - p.y) <= 1.8);

  useEffect(() => {
    const canvas = canvasRef.current!; const ctx = canvas.getContext('2d')!;
    const draw = () => {
      const rect = canvas.getBoundingClientRect(); const dpr = Math.min(devicePixelRatio || 1, 2);
      canvas.width = Math.round(rect.width * dpr); canvas.height = Math.round(rect.height * dpr); ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.fillStyle = '#050910'; ctx.fillRect(0, 0, rect.width, rect.height);
      const t = transform(canvas); const left = t.ox; const top = t.oy; const width = map.world.width * t.scale; const height = map.world.height * t.scale;
      ctx.fillStyle = '#08111a'; ctx.fillRect(left, top, width, height);
      if (props.showGrid) { ctx.strokeStyle = 'rgba(102,145,170,.14)'; ctx.lineWidth = 1; for (let x = 0; x <= map.world.width; x += map.grid.size) { const a = worldToScreen({ x, y: 0 }); const b = worldToScreen({ x, y: map.world.height }); ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke(); } for (let y = 0; y <= map.world.height; y += map.grid.size) { const a = worldToScreen({ x: 0, y }); const b = worldToScreen({ x: map.world.width, y }); ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke(); } }
      ctx.strokeStyle = '#375269'; ctx.strokeRect(left, top, width, height);
      for (const object of allMapObjects(map)) {
        const p = worldToScreen({ x: object.x, y: object.y + object.height }); const w = object.width * t.scale; const h = object.height * t.scale; const color = COLORS[object.type];
        ctx.fillStyle = `${color}${object.type === 'measurement' ? '30' : '70'}`; ctx.fillRect(p.x, p.y, w, h); ctx.strokeStyle = color; ctx.lineWidth = object.id === props.selectedId ? 2.5 : 1.2; ctx.strokeRect(p.x, p.y, w, h);
        ctx.fillStyle = color; ctx.font = '10px ui-monospace, monospace'; if (w > 30 && h > 16) ctx.fillText(object.name ?? object.type.toUpperCase(), p.x + 5, p.y + 13);
        if (object.id === props.selectedId) { ctx.fillStyle = '#fff'; ctx.fillRect(p.x + w - 4, p.y + h - 4, 8, 8); }
      }
      const waypoints = orderedWaypoints(map);
      if (waypoints.length) {
        const spawn = map.spawnZones[0];
        const origin = spawn ? { x: spawn.x + spawn.width / 2, y: spawn.y + spawn.height / 2 } : { x: 0, y: 0 };
        ctx.strokeStyle = '#ff70d2'; ctx.fillStyle = '#ff70d2'; ctx.lineWidth = 2; ctx.setLineDash([7, 5]); ctx.beginPath();
        const originPoint = worldToScreen(origin); ctx.moveTo(originPoint.x, originPoint.y);
        waypoints.forEach((waypoint) => { const point = worldToScreen(waypoint); ctx.lineTo(point.x, point.y); }); ctx.stroke(); ctx.setLineDash([]);
        waypoints.forEach((_, index) => { const line = checkpointLine(waypoints, index, origin); if (!line) return; const start = worldToScreen(line.start); const end = worldToScreen(line.end); ctx.strokeStyle = '#ff70d2'; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.moveTo(start.x, start.y); ctx.lineTo(end.x, end.y); ctx.stroke(); });
        waypoints.forEach((waypoint, index) => { const point = worldToScreen(waypoint); ctx.beginPath(); ctx.arc(point.x, point.y, waypoint.id === props.selectedId ? 7 : 5, 0, Math.PI * 2); ctx.fill(); ctx.fillStyle = '#08111a'; ctx.font = '9px ui-monospace, monospace'; ctx.textAlign = 'center'; ctx.fillText(String(index + 1), point.x, point.y + 3); ctx.fillStyle = '#ff70d2'; }); ctx.textAlign = 'left';
      }
      ctx.fillStyle = '#7892a3'; ctx.font = '10px ui-monospace, monospace'; ctx.fillText(`${map.world.width} × ${map.world.height} m`, left + 8, top + height - 8);
    }; draw();
  // Canvas transforms are local render helpers and intentionally recreated with current props.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [map, props.map, props.selectedId, props.showGrid, pan]);

  const pointerDown = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const raw = screenToWorld(event.clientX, event.clientY); const point = snapPoint(raw); const waypoint = hitWaypoint(raw); const object = hit(raw); const selected = allMapObjects(props.map).find((o) => o.id === props.selectedId);
    if (props.tool === 'delete') { if (waypoint) props.onCommit(removeWaypoint(props.map, waypoint.id)); else if (object) props.onCommit(removeMapObject(props.map, object.id)); props.onSelect(null); return; }
    if (props.tool === 'pan') { dragRef.current = { mode: 'pan', startWorld: raw, startPan: { ...pan } }; event.currentTarget.setPointerCapture(event.pointerId); return; }
    if (props.tool === 'waypoint') { const next = appendWaypoint(props.map, { id: `waypoint-${crypto.randomUUID()}`, x: point.x, y: point.y, order: orderedWaypoints(props.map).length, passageWidth: 10 }); const points = orderedWaypoints(next); props.onCommit(next); props.onSelect(points[points.length - 1]?.id ?? null); return; }
    if (props.tool !== 'select') { dragRef.current = { mode: 'create', startWorld: point, startPan: pan }; event.currentTarget.setPointerCapture(event.pointerId); return; }
    if (waypoint) { props.onSelect(waypoint.id); dragRef.current = { mode: 'move-waypoint', startWorld: point, waypoint: { ...waypoint }, startPan: pan }; event.currentTarget.setPointerCapture(event.pointerId); return; }
    if (!object) { props.onSelect(null); return; }
    props.onSelect(object.id);
    const resize = selected?.id === object.id && Math.abs(raw.x - (object.x + object.width)) < 1.2 && Math.abs(raw.y - object.y) < 1.2;
    dragRef.current = { mode: resize ? 'resize' : 'move', startWorld: point, original: { ...object }, startPan: pan }; event.currentTarget.setPointerCapture(event.pointerId);
  };
  const pointerMove = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const drag = dragRef.current; if (!drag) return; const raw = screenToWorld(event.clientX, event.clientY); const point = snapPoint(raw);
    if (drag.mode === 'pan') { const t = transform(canvasRef.current!); setPan({ x: drag.startPan.x + (raw.x - drag.startWorld.x) * t.scale, y: drag.startPan.y - (raw.y - drag.startWorld.y) * t.scale }); return; }
    if (drag.mode === 'create') { setPreview(appendMapObject(props.map, normalized(drag.startWorld, point, props.tool as MapObjectType))); return; }
    if (drag.mode === 'move-waypoint' && drag.waypoint) { setPreview(replaceWaypoint(props.map, { ...drag.waypoint, x: point.x, y: point.y })); return; }
    if (!drag.original) return;
    const next = drag.mode === 'move' ? { ...drag.original, x: drag.original.x + point.x - drag.startWorld.x, y: drag.original.y + point.y - drag.startWorld.y } : { ...drag.original, width: Math.max(props.map.grid.size, point.x - drag.original.x), height: Math.max(props.map.grid.size, point.y - drag.original.y) };
    setPreview(replaceMapObject(props.map, next));
  };
  const pointerUp = () => { const drag = dragRef.current; dragRef.current = null; if (preview && drag?.mode !== 'pan') { const added = allMapObjects(preview).find((o) => !allMapObjects(props.map).some((current) => current.id === o.id)); props.onCommit(preview); if (added) props.onSelect(added.id); } setPreview(null); };
  return <canvas ref={canvasRef} className={`experiment-map-canvas tool-${props.tool}`} onPointerDown={pointerDown} onPointerMove={pointerMove} onPointerUp={pointerUp} />;
}
