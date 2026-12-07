import type { ExperimentMap } from '../maps/mapTypes';
import { MapPreview } from './MapPreview';

function Section({ title, maps, activeId, onOpen }: { title: string; maps: ExperimentMap[]; activeId: string; onOpen: (map: ExperimentMap) => void }) {
  return <div className="library-section"><h4>{title}</h4>{maps.map((map) => <button className={activeId === map.id ? 'active' : ''} key={map.id} onClick={() => onOpen(map)}><MapPreview map={map} /><span><strong>{map.name}</strong><small>{map.world.width} × {map.world.height} m</small></span></button>)}</div>;
}

export function MapLibrary(props: { builtIns: ExperimentMap[]; userMaps: ExperimentMap[]; activeId: string; onOpen: (map: ExperimentMap) => void }) {
  const research = props.builtIns.filter((map) => map.id.startsWith('research-'));
  const standard = props.builtIns.filter((map) => !map.id.startsWith('research-'));
  return <section className="map-library"><h3>MAP LIBRARY</h3><Section title="Built-in" maps={standard} activeId={props.activeId} onOpen={props.onOpen} /><Section title="Research Maps" maps={research} activeId={props.activeId} onOpen={props.onOpen} /><Section title="My Maps" maps={props.userMaps} activeId={props.activeId} onOpen={props.onOpen} />{!props.userMaps.length && <p className="experiments-muted">No saved maps yet.</p>}</section>;
}
