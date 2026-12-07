import { useEffect, useRef, useState } from 'react';
import { BUILT_IN_MAPS } from '../maps/builtInMaps';
import { deleteUserMap, loadUserMaps, saveUserMap } from '../maps/mapStorage';
import { parseExperimentMap, serializeExperimentMap } from '../maps/mapSerialization';
import { allMapObjects, createEmptyMap, orderedWaypoints, removeMapObject, removeWaypoint, replaceMapObject, replaceWaypoint, type ExperimentMap } from '../maps/mapTypes';
import { validateMap } from '../maps/mapValidation';
import { MapCanvas } from './MapCanvas';
import { MapLibrary } from './MapLibrary';
import { MapProperties } from './MapProperties';
import { MapToolbar, type MapTool } from './MapToolbar';

export function MapBuilder({ onMapsChanged }: { onMapsChanged: (maps: ExperimentMap[]) => void }) {
  const [map, setMap] = useState<ExperimentMap>(() => structuredClone(BUILT_IN_MAPS[1]));
  const [userMaps, setUserMaps] = useState<ExperimentMap[]>([]);
  const [tool, setTool] = useState<MapTool>('select'); const [selectedId, setSelectedId] = useState<string | null>(null);
  const [showGrid, setShowGrid] = useState(true); const [snap, setSnap] = useState(true); const [message, setMessage] = useState('Ready.');
  const [past, setPast] = useState<ExperimentMap[]>([]); const [future, setFuture] = useState<ExperimentMap[]>([]);
  const importRef = useRef<HTMLInputElement>(null);
  const refresh = async () => { const maps = await loadUserMaps(); setUserMaps(maps); onMapsChanged(maps); };
  useEffect(() => { void loadUserMaps().then((maps) => { setUserMaps(maps); onMapsChanged(maps); }).catch((error: Error) => setMessage(error.message)); }, [onMapsChanged]);
  const openMap = (next: ExperimentMap) => { setMap(structuredClone(next)); setSelectedId(null); setPast([]); setFuture([]); setMessage(`Opened ${next.name}.`); };
  const commit = (next: ExperimentMap) => { setPast((items) => [...items.slice(-49), structuredClone(map)]); setFuture([]); setMap(next); };
  const undo = () => { const previous = past[past.length - 1]; if (!previous) return; setFuture((items) => [structuredClone(map), ...items]); setPast((items) => items.slice(0, -1)); setMap(previous); setSelectedId(null); };
  const redo = () => { const next = future[0]; if (!next) return; setPast((items) => [...items, structuredClone(map)]); setFuture((items) => items.slice(1)); setMap(next); setSelectedId(null); };
  const selected = allMapObjects(map).find((object) => object.id === selectedId) ?? null;
  const selectedWaypoint = orderedWaypoints(map).find((waypoint) => waypoint.id === selectedId) ?? null;
  const save = async (asCopy = false) => {
    try {
      const validation = validateMap(map); if (validation.errors.length) { setMessage(`Cannot save: ${validation.errors.join(' ')}`); return; }
      const now = new Date().toISOString(); const builtIn = BUILT_IN_MAPS.some((item) => item.id === map.id);
      const saved = asCopy || builtIn ? { ...structuredClone(map), id: `map-${crypto.randomUUID()}`, name: asCopy ? `${map.name} Copy` : map.name, createdAt: now, updatedAt: now } : { ...map, updatedAt: now, createdAt: map.createdAt ?? now };
      await saveUserMap(saved); setMap(saved); await refresh(); setMessage(`Saved ${saved.name}.${validation.warnings.length ? ` Warnings: ${validation.warnings.join(' ')}` : ''}`);
    } catch (error) { setMessage(error instanceof Error ? error.message : 'Could not save the map.'); }
  };
  const duplicate = () => { const copy = { ...structuredClone(map), id: `map-${crypto.randomUUID()}`, name: `${map.name} Copy` }; setMap(copy); setPast([]); setFuture([]); setMessage('Duplicate created. Save it to add it to My Maps.'); };
  const remove = async () => { if (BUILT_IN_MAPS.some((item) => item.id === map.id)) { setMessage('Built-in maps cannot be deleted.'); return; } await deleteUserMap(map.id); await refresh(); openMap(BUILT_IN_MAPS[0]); };
  const exportJson = () => { const blob = new Blob([serializeExperimentMap(map)], { type: 'application/json' }); const url = URL.createObjectURL(blob); const a = document.createElement('a'); a.href = url; a.download = `${map.id}.json`; a.click(); URL.revokeObjectURL(url); setMessage('JSON exported.'); };
  const importJson = async (file?: File) => { if (!file) return; try { const imported = parseExperimentMap(await file.text()); const next = { ...imported, id: `map-${crypto.randomUUID()}`, name: `${imported.name} (Imported)` }; setMap(next); setPast([]); setFuture([]); setMessage('Map imported. Save it to persist in My Maps.'); } catch (error) { setMessage(error instanceof Error ? error.message : 'Could not import map.'); } };
  useEffect(() => {
    const key = (event: KeyboardEvent) => { if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'z') { event.preventDefault(); if (event.shiftKey) redo(); else undo(); } else if (event.key === 'Delete' && selectedId) { event.preventDefault(); commit(selectedWaypoint ? removeWaypoint(map, selectedId) : removeMapObject(map, selectedId)); setSelectedId(null); } };
    window.addEventListener('keydown', key); return () => window.removeEventListener('keydown', key);
  });
  return <section className="map-builder">
    <MapLibrary builtIns={BUILT_IN_MAPS} userMaps={userMaps} activeId={map.id} onOpen={openMap} />
    <MapToolbar tool={tool} onChange={setTool} />
    <div className="map-editor"><div className="map-editor-head"><strong>{map.name}</strong><div><label><input type="checkbox" checked={showGrid} onChange={(e) => setShowGrid(e.target.checked)} /> Show Grid</label><label><input type="checkbox" checked={snap} onChange={(e) => setSnap(e.target.checked)} /> Snap to Grid</label></div></div><MapCanvas map={map} tool={tool} selectedId={selectedId} showGrid={showGrid} snap={snap} onSelect={setSelectedId} onCommit={commit} /></div>
    <MapProperties map={map} selected={selected} selectedWaypoint={selectedWaypoint} onMapChange={commit} onObjectChange={(object) => commit(replaceMapObject(map, object))} onWaypointChange={(waypoint) => commit(replaceWaypoint(map, waypoint))} />
    <footer className="map-actions"><button onClick={() => openMap(createEmptyMap())}>NEW</button><button onClick={() => void save(false)}>SAVE</button><button onClick={() => void save(true)}>SAVE AS</button><button onClick={duplicate}>DUPLICATE</button><button onClick={() => void remove()}>DELETE MAP</button><button disabled={!past.length} onClick={undo}>UNDO</button><button disabled={!future.length} onClick={redo}>REDO</button><button onClick={() => importRef.current?.click()}>IMPORT JSON</button><button onClick={exportJson}>EXPORT JSON</button><input ref={importRef} hidden type="file" accept="application/json,.json" onChange={(e) => void importJson(e.target.files?.[0])} /><span>{message}</span></footer>
  </section>;
}
