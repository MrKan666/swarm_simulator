import type { BoundaryMode, SimulationParameters, VisualizationSettings } from '../types/simulation';
import { Section, SliderField, Toggle } from './ParameterControls';
import { VisualizationControls } from './VisualizationControls';

interface Props {
  parameters: SimulationParameters;
  visualization: VisualizationSettings;
  running: boolean;
  onParametersChange: (parameters: SimulationParameters) => void;
  onVisualizationChange: (settings: VisualizationSettings) => void;
  onStart: () => void;
  onPause: () => void;
  onReset: () => void;
  onRandomize: () => void;
}

export function Sidebar(props: Props) {
  const { parameters: p } = props;
  const set = <K extends keyof SimulationParameters>(key: K, value: SimulationParameters[K]) => {
    props.onParametersChange({ ...p, [key]: value });
  };
  const setRule = (key: 'separation' | 'alignment' | 'cohesion', field: 'enabled' | 'weight', value: boolean | number) => {
    set(key, { ...p[key], [field]: value });
  };

  return (
    <aside className="sidebar">
      <header className="brand">
        <span className="eyebrow">LOCAL DYNAMICS LAB</span>
        <h1>Self-Organizing<br />Drone Swarm</h1>
        <p>Local rules. Global behavior.</p>
      </header>

      <div className="sidebar-scroll">
        <Section title="Simulation">
          <SliderField label="Number of drones" value={p.droneCount} minimum={5} maximum={200} step={1} onChange={(value) => set('droneCount', value)} />
          <SliderField label="Desired speed" value={p.desiredSpeed} minimum={0.1} maximum={5} step={0.1} unit="m/s" onChange={(value) => set('desiredSpeed', value)} />
          <SliderField label="Max speed" value={p.maxSpeed} minimum={0.1} maximum={10} step={0.1} unit="m/s" onChange={(value) => set('maxSpeed', value)} />
          <SliderField label="Max acceleration" value={p.maxAcceleration} minimum={0.1} maximum={10} step={0.1} unit="m/s²" onChange={(value) => set('maxAcceleration', value)} />
          <label className="select-field"><span>Simulation speed</span><select value={p.timeScale} onChange={(event) => set('timeScale', Number(event.target.value))}>{[0.25, 0.5, 1, 2, 5].map((value) => <option key={value} value={value}>{value}×</option>)}</select></label>
          <label className="select-field"><span>Random seed</span><input type="number" value={p.seed} onChange={(event) => set('seed', Number(event.target.value))} /></label>
          <p className="hint">Drone count and seed apply on Reset.</p>
        </Section>

        <Section title="Communication & Sensing">
          <SliderField label="Communication range" symbol="R_comm" value={p.communicationRange} minimum={0.5} maximum={20} step={0.1} unit="m" onChange={(value) => set('communicationRange', value)} />
          <SliderField label="Sensing range" symbol="R_sense" value={p.sensingRange} minimum={0.5} maximum={20} step={0.1} unit="m" onChange={(value) => set('sensingRange', value)} />
          <SliderField label="Separation distance" symbol="d_sep" value={p.separationDistance} minimum={0.1} maximum={5} step={0.05} unit="m" onChange={(value) => set('separationDistance', value)} />
          <SliderField label="Collision clearance (body gap)" symbol="x_collision" value={p.collisionDistance} minimum={0} maximum={2} step={0.05} unit="m" onChange={(value) => set('collisionDistance', value)} />
        </Section>

        <Section title="Flocking Rules">
          {(['separation', 'alignment', 'cohesion'] as const).map((rule) => (
            <div className="rule" key={rule}>
              <Toggle label={rule[0].toUpperCase() + rule.slice(1)} checked={p[rule].enabled} onChange={(value) => setRule(rule, 'enabled', value)} />
              <SliderField label="Weight" value={p[rule].weight} minimum={0} maximum={5} step={0.1} onChange={(value) => setRule(rule, 'weight', value)} />
            </div>
          ))}
        </Section>

        <Section title="Boundary">
          <label className="select-field"><span>Behavior</span><select value={p.boundaryMode} onChange={(event) => set('boundaryMode', event.target.value as BoundaryMode)}><option value="repulsion">Repulsion</option><option value="bounce">Bounce</option><option value="wrap">Wrap</option></select></label>
        </Section>

        <VisualizationControls settings={props.visualization} onChange={props.onVisualizationChange} />
      </div>

      <div className="transport">
        <button className="primary" onClick={props.running ? props.onPause : props.onStart}>{props.running ? 'Pause' : 'Start'}</button>
        <button onClick={props.onReset}>Reset</button>
        <button onClick={props.onRandomize}>Randomize</button>
      </div>
    </aside>
  );
}
