import type { MapObjectType } from '../maps/mapTypes';

export type MapTool = 'select' | MapObjectType | 'waypoint' | 'delete' | 'pan';

const TOOLS: Array<[MapTool, string]> = [['select', 'Select'], ['rectangle', 'Rectangle Obstacle'], ['wall', 'Wall'], ['spawn', 'Spawn Zone'], ['goal', 'Goal Zone'], ['measurement', 'Measurement Zone'], ['waypoint', 'Route Waypoint'], ['delete', 'Delete'], ['pan', 'Pan']];

export function MapToolbar({ tool, onChange }: { tool: MapTool; onChange: (tool: MapTool) => void }) {
  return <aside className="map-tools"><h3>TOOLS</h3>{TOOLS.map(([value, label]) => <button key={value} className={tool === value ? 'active' : ''} onClick={() => onChange(value)}>{label}</button>)}</aside>;
}
