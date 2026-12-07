import type { SelectionSummary, SwarmMetrics } from '../types/simulation';

interface Props {
  selection: SelectionSummary;
  metrics: Pick<SwarmMetrics, 'manualDrones' | 'autonomousDrones'>;
  onTakeControl: () => void;
  onStop: () => void;
  onReleaseAll: () => void;
  onClearSelection: () => void;
}

export function HumanControlPanel({ selection, metrics, onTakeControl, onStop, onReleaseAll, onClearSelection }: Props) {
  const hasSelection = selection.count > 0;
  const mode = !hasSelection ? '—' : selection.manualCount === selection.count ? 'MANUAL' : selection.manualCount ? 'MIXED' : 'AUTONOMOUS';
  const status = selection.navigationState ?? (hasSelection ? 'READY' : 'IDLE');
  return (
    <section className="right-section human-control">
      <div className="section-title"><span>HUMAN CONTROL</span><strong className={`mode mode-${mode.toLowerCase()}`}>{mode}</strong></div>
      <div className="control-selection">
        <strong>{hasSelection ? selection.label : 'Selected: none'}</strong>
        <span>{hasSelection ? `${selection.count} ${selection.count === 1 ? 'drone' : 'drones'}` : '0 drones'}</span>
      </div>
      <div className="control-counts">
        <div><span>Selected state</span><strong>{selection.manualCount} manual / {selection.autonomousCount} autonomous</strong></div>
        <div><span>Total under manual control</span><strong>{metrics.manualDrones} {metrics.manualDrones === 1 ? 'drone' : 'drones'}</strong></div>
      </div>
      {hasSelection && (
        <>
          <div className="control-status"><span>Status</span><strong>{status.replace(/_/g, ' ')}</strong></div>
          <div className="target-readout">
            <span>Target</span>
            <strong>{selection.target ? `${selection.target.x.toFixed(1)}, ${selection.target.y.toFixed(1)} m` : 'Not set'}</strong>
            <span>Distance</span>
            <strong>{selection.targetDistance === null ? '—' : `${selection.targetDistance.toFixed(1)} m`}</strong>
          </div>
        </>
      )}
      <button className="take-control" onClick={onTakeControl} disabled={!hasSelection || selection.autonomousCount === 0}>TAKE CONTROL</button>
      <p className="instruction">{selection.manualCount ? 'Click an empty point on the map to set a target for the selected manual drones only.' : 'Select drones and take control before assigning a destination.'}</p>
      <div className="control-actions">
        <button onClick={onStop} disabled={!selection.manualCount}>STOP SELECTED</button>
        <button className="release-all" onClick={onReleaseAll} disabled={metrics.manualDrones === 0}>RELEASE ALL</button>
      </div>
      <div className="global-control-totals"><span>Manual: {metrics.manualDrones}</span><span>Autonomous: {metrics.autonomousDrones}</span></div>
      <button className="clear-selection" onClick={onClearSelection} disabled={!hasSelection}>CLEAR SELECTION</button>
    </section>
  );
}
