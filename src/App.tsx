import { useCallback, useEffect, useRef, useState } from 'react';
import { MetricsPanel } from './components/MetricsPanel';
import { RightSidebar } from './components/RightSidebar';
import { Sidebar } from './components/Sidebar';
import { SimulationCanvas } from './components/SimulationCanvas';
import { ExperimentsPage } from './experiments/components/ExperimentsPage';
import { SwarmSimulation } from './simulation/SwarmSimulation';
import {
  DEFAULT_PARAMETERS,
  DEFAULT_VISUALIZATION,
  type SelectionSummary,
  type SimulationParameters,
  type SwarmMetrics,
  type Vector2,
  type VisualizationSettings,
} from './types/simulation';
import './styles.css';

function SimulatorPage() {
  const simulationRef = useRef<SwarmSimulation | null>(null);
  if (!simulationRef.current) simulationRef.current = new SwarmSimulation(DEFAULT_PARAMETERS);
  const simulation = simulationRef.current;

  const [parameters, setParameters] = useState<SimulationParameters>(DEFAULT_PARAMETERS);
  const [visualization, setVisualization] = useState<VisualizationSettings>(DEFAULT_VISUALIZATION);
  const [running, setRunning] = useState(false);
  const [selectedDroneIds, setSelectedDroneIds] = useState<Set<number>>(new Set());
  const [hoveredDroneIds, setHoveredDroneIds] = useState<Set<number>>(new Set());
  const [metrics, setMetrics] = useState<SwarmMetrics>(() => simulation.getMetrics());
  const [selection, setSelection] = useState<SelectionSummary>(() => simulation.getSelectionSummary([]));

  useEffect(() => {
    simulation.updateParameters(parameters);
  }, [parameters, simulation]);

  const refreshPanels = useCallback(() => {
    setMetrics(simulation.getMetrics());
    setSelection(simulation.getSelectionSummary(selectedDroneIds));
  }, [selectedDroneIds, simulation]);

  const handleMetrics = useCallback((nextMetrics: SwarmMetrics, nextSelection: SelectionSummary) => {
    setMetrics(nextMetrics);
    setSelection(nextSelection);
  }, []);

  const handleDroneSelection = (id: number, additive: boolean) => {
    setSelectedDroneIds((current) => {
      if (!additive) return current.size === 1 && current.has(id) ? new Set() : new Set([id]);
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleReset = () => {
    simulation.updateParameters(parameters);
    simulation.reset(parameters.seed);
    setRunning(false);
    setSelectedDroneIds(new Set());
    setHoveredDroneIds(new Set());
    setMetrics(simulation.getMetrics());
    setSelection(simulation.getSelectionSummary([]));
  };

  const handleRandomize = () => {
    const seed = simulation.randomize();
    setParameters((current) => ({ ...current, seed }));
    setRunning(false);
    setSelectedDroneIds(new Set());
    setHoveredDroneIds(new Set());
    setMetrics(simulation.getMetrics());
    setSelection(simulation.getSelectionSummary([]));
  };

  const handleTakeControl = () => {
    simulation.takeControl(selectedDroneIds);
    refreshPanels();
  };

  const handleStop = () => {
    simulation.stopManualDrones(selectedDroneIds);
    refreshPanels();
  };

  const handleReleaseAll = () => {
    simulation.releaseAllControl();
    refreshPanels();
  };

  const handleMapTarget = (target: Vector2) => {
    simulation.setManualDestination(selectedDroneIds, target);
    refreshPanels();
  };

  return (
    <main className="app-shell">
      <Sidebar
        parameters={parameters}
        visualization={visualization}
        running={running}
        onParametersChange={setParameters}
        onVisualizationChange={setVisualization}
        onStart={() => setRunning(true)}
        onPause={() => setRunning(false)}
        onReset={handleReset}
        onRandomize={handleRandomize}
      />

      <section className="workspace">
        <header className="map-header">
          <span>100 × 60 m simulation space</span>
          <div><i className={`status-dot ${running ? 'active' : ''}`} />{running ? 'RUNNING' : 'PAUSED'}</div>
        </header>
        <div className="canvas-wrap">
          <SimulationCanvas
            simulation={simulation}
            running={running}
            visualization={visualization}
            selectedDroneIds={selectedDroneIds}
            hoveredDroneIds={hoveredDroneIds}
            canSetTarget={selection.manualCount > 0}
            onDroneSelection={handleDroneSelection}
            onMapTarget={handleMapTarget}
            onMetrics={handleMetrics}
          />
        </div>
      </section>

      <RightSidebar
        groups={metrics.componentSummaries}
        selection={selection}
        metrics={metrics}
        selectedDroneIds={selectedDroneIds}
        onSelectGroup={(droneIds) => setSelectedDroneIds(new Set(droneIds))}
        onHoverGroup={(droneIds) => setHoveredDroneIds(new Set(droneIds ?? []))}
        onTakeControl={handleTakeControl}
        onStop={handleStop}
        onReleaseAll={handleReleaseAll}
        onClearSelection={() => setSelectedDroneIds(new Set())}
      />

      <MetricsPanel metrics={metrics} />
    </main>
  );
}

export default function App() {
  const [workspace, setWorkspace] = useState<'simulation' | 'experiments'>('simulation');
  return (
    <div className="app-frame">
      <nav className="app-mode-nav" aria-label="Workspace">
        <button className={workspace === 'simulation' ? 'active' : ''} onClick={() => setWorkspace('simulation')}>SIMULATION</button>
        <button className={workspace === 'experiments' ? 'active' : ''} onClick={() => setWorkspace('experiments')}>EXPERIMENTS</button>
      </nav>
      {workspace === 'simulation' ? <SimulatorPage /> : <ExperimentsPage />}
    </div>
  );
}
