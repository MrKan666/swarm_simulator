import type { ExperimentMap, MapRectangle, RouteWaypoint } from '../maps/mapTypes';

const numberValue = (value: string, fallback: number) => Number.isFinite(Number(value)) ? Number(value) : fallback;

export function MapProperties(props: { map: ExperimentMap; selected: MapRectangle | null; selectedWaypoint: RouteWaypoint | null; onMapChange: (map: ExperimentMap) => void; onObjectChange: (object: MapRectangle) => void; onWaypointChange: (waypoint: RouteWaypoint) => void }) {
  const setMap = (patch: Partial<ExperimentMap>) => props.onMapChange({ ...props.map, ...patch });
  const field = (label: string, value: string | number, change: (value: string) => void, type = 'text') => <label><span>{label}</span><input type={type} value={value} onChange={(e) => change(e.target.value)} /></label>;
  return <aside className="map-properties">
    <h3>MAP PROPERTIES</h3>
    {field('Name', props.map.name, (name) => setMap({ name }))}
    <label><span>Description</span><textarea value={props.map.description} onChange={(e) => setMap({ description: e.target.value })} /></label>
    {field('World Width (m)', props.map.world.width, (v) => setMap({ world: { ...props.map.world, width: numberValue(v, props.map.world.width) } }), 'number')}
    {field('World Height (m)', props.map.world.height, (v) => setMap({ world: { ...props.map.world, height: numberValue(v, props.map.world.height) } }), 'number')}
    <label><span>Grid Size</span><select value={props.map.grid.size} onChange={(e) => setMap({ grid: { size: Number(e.target.value) } })}>{[.5, 1, 2, 5].map((v) => <option key={v} value={v}>{v} m</option>)}</select></label>
    <h3>OBJECT PROPERTIES</h3>
    {!props.selected && !props.selectedWaypoint ? <p className="experiments-muted">No object selected.</p> : props.selectedWaypoint ? <>
      <div className="object-identity"><span>route waypoint</span><code>{props.selectedWaypoint.id}</code></div>
      {field('Order', props.selectedWaypoint.order + 1, (v) => props.onWaypointChange({ ...props.selectedWaypoint!, order: Math.max(0, numberValue(v, props.selectedWaypoint!.order + 1) - 1) }), 'number')}
      {(['x', 'y'] as const).map((key) => field(`${key.toUpperCase()} (m)`, props.selectedWaypoint![key], (v) => props.onWaypointChange({ ...props.selectedWaypoint!, [key]: numberValue(v, props.selectedWaypoint![key]) }), 'number'))}
      {field('Passage Width (m)', props.selectedWaypoint.passageWidth ?? 10, (v) => props.onWaypointChange({ ...props.selectedWaypoint!, passageWidth: Math.max(0.5, numberValue(v, props.selectedWaypoint!.passageWidth ?? 10)) }), 'number')}
    </> : <>
      <div className="object-identity"><span>{props.selected!.type}</span><code>{props.selected!.id}</code></div>
      {props.selected!.type === 'measurement' && field('Name', props.selected!.name ?? '', (name) => props.onObjectChange({ ...props.selected!, name }))}
      {(['x', 'y', 'width', 'height'] as const).map((key) => field(`${key[0].toUpperCase()}${key.slice(1)} (m)`, props.selected![key], (v) => props.onObjectChange({ ...props.selected!, [key]: numberValue(v, props.selected![key]) }), 'number'))}
    </>}
  </aside>;
}
