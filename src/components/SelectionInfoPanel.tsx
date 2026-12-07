import type { SelectionSummary } from '../types/simulation';

export function SelectionInfoPanel({ selection }: { selection: SelectionSummary }) {
  const single = selection.singleDrone;
  return (
    <section className="right-section selection-info">
      <div className="section-title"><span>SELECTION INFO</span></div>
      {!selection.count ? <p className="empty-message">Select a drone on the map or a group above.</p> : single ? (
        <dl>
          <div><dt>Drone</dt><dd>#{single.id}</dd></div>
          <div><dt>Mode</dt><dd>{single.controlMode}</dd></div>
          <div><dt>Stable control group</dt><dd>{single.manualGroupId === null ? 'Not assigned' : `Control Group ${single.manualGroupId}`}</dd></div>
          <div><dt>Component</dt><dd>Group {single.componentId + 1}</dd></div>
          <div><dt>Position</dt><dd>{single.position.x.toFixed(1)}, {single.position.y.toFixed(1)} m</dd></div>
          <div><dt>Speed</dt><dd>{single.speed.toFixed(2)} m/s</dd></div>
          <div><dt>Communication neighbors</dt><dd>{single.communicationNeighbors}</dd></div>
          <div><dt>Sensing neighbors</dt><dd>{single.sensingNeighbors}</dd></div>
          <div><dt>Target distance</dt><dd>{single.targetDistance === null ? '—' : `${single.targetDistance.toFixed(1)} m`}</dd></div>
        </dl>
      ) : (
        <dl>
          <div><dt>Selected</dt><dd>{selection.count} drones</dd></div>
          <div><dt>Manual</dt><dd>{selection.manualCount}</dd></div>
          <div><dt>Autonomous</dt><dd>{selection.autonomousCount}</dd></div>
          <div><dt>Stable control group</dt><dd>{selection.manualGroupId === null ? 'Not assigned' : `Control Group ${selection.manualGroupId}`}</dd></div>
          <div><dt>Network components</dt><dd>{selection.componentIds.length === 1 ? `Group ${selection.componentIds[0] + 1}` : `${selection.componentIds.length} groups`}</dd></div>
          <div><dt>Centroid</dt><dd>{selection.centroid ? `${selection.centroid.x.toFixed(1)}, ${selection.centroid.y.toFixed(1)} m` : '—'}</dd></div>
          <div><dt>Avg speed</dt><dd>{selection.averageSpeed.toFixed(2)} m/s</dd></div>
        </dl>
      )}
      <div className="control-legend"><span><i className="legend-auto" />Autonomous</span><span><i className="legend-manual" />Manual Control</span></div>
    </section>
  );
}
