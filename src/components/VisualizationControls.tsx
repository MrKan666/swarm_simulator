import type { VisualizationSettings } from '../types/simulation';
import { Section, Toggle } from './ParameterControls';

interface Props {
  settings: VisualizationSettings;
  onChange: (settings: VisualizationSettings) => void;
}

export function VisualizationControls({ settings, onChange }: Props) {
  const set = (key: keyof VisualizationSettings, value: boolean) => onChange({ ...settings, [key]: value });
  return (
    <Section title="Visualization">
      <Toggle label="Communication Links" checked={settings.communicationLinks} onChange={(value) => set('communicationLinks', value)} />
      <Toggle label="Sensing Links" checked={settings.sensingLinks} onChange={(value) => set('sensingLinks', value)} />
      <Toggle label="Link Distances" checked={settings.showLinkDistances} onChange={(value) => set('showLinkDistances', value)} />
      <Toggle label="Sensing Radius" checked={settings.sensingRadius} onChange={(value) => set('sensingRadius', value)} />
      <Toggle label="Communication Radius" checked={settings.communicationRadius} onChange={(value) => set('communicationRadius', value)} />
      <Toggle label="Velocity Vectors" checked={settings.velocityVectors} onChange={(value) => set('velocityVectors', value)} />
      <Toggle label="Trails" checked={settings.trails} onChange={(value) => set('trails', value)} />
      <Toggle label="Drone IDs" checked={settings.droneIds} onChange={(value) => set('droneIds', value)} />
      <Toggle label="Connected Components" checked={settings.connectedComponents} onChange={(value) => set('connectedComponents', value)} />
    </Section>
  );
}
