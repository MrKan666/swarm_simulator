import { allMapObjects, orderedWaypoints, type ExperimentMap } from '../maps/mapTypes';
import { checkpointLine } from '../route/checkpointGeometry';

const COLORS = { rectangle: '#667784', wall: '#a9bac4', spawn: '#55e2a3', goal: '#59dcff', measurement: '#ffcf5a' };

export function MapPreview({ map }: { map: ExperimentMap }) {
  const waypoints = orderedWaypoints(map);
  const route = waypoints.map((waypoint) => `${waypoint.x},${map.world.height - waypoint.y}`).join(' ');
  const spawn = map.spawnZones[0];
  const origin = spawn ? { x: spawn.x + spawn.width / 2, y: spawn.y + spawn.height / 2 } : { x: 0, y: 0 };
  return <svg className="map-preview" viewBox={`0 0 ${map.world.width} ${map.world.height}`} aria-label={`${map.name} preview`}>
    <rect width={map.world.width} height={map.world.height} fill="#070c12" />
    {allMapObjects(map).map((object) => <rect key={object.id} x={object.x} y={map.world.height - object.y - object.height} width={object.width} height={object.height} fill={COLORS[object.type]} fillOpacity={object.type === 'measurement' ? .2 : .48} stroke={COLORS[object.type]} strokeWidth={.4} />)}
    {waypoints.length > 1 && <polyline points={route} fill="none" stroke="#ff70d2" strokeWidth={.7} strokeDasharray="2 1" />}
    {waypoints.map((_, index) => { const line = checkpointLine(waypoints, index, origin); return line ? <line key={`line-${index}`} x1={line.start.x} y1={map.world.height - line.start.y} x2={line.end.x} y2={map.world.height - line.end.y} stroke="#ff70d2" strokeWidth={.45} /> : null; })}
    {waypoints.map((waypoint) => <circle key={waypoint.id} cx={waypoint.x} cy={map.world.height - waypoint.y} r={1.1} fill="#ff70d2" />)}
  </svg>;
}
