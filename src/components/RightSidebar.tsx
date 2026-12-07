import type { ComponentSummary, SelectionSummary, SwarmMetrics } from '../types/simulation';
import { GroupSummaryPanel } from './GroupSummaryPanel';
import { HumanControlPanel } from './HumanControlPanel';
import { HumanControlGroupsPanel } from './HumanControlGroupsPanel';
import { SelectionInfoPanel } from './SelectionInfoPanel';

interface Props {
  groups: ComponentSummary[];
  selection: SelectionSummary;
  metrics: Pick<SwarmMetrics, 'manualDrones' | 'autonomousDrones' | 'humanControlGroups'>;
  selectedDroneIds: ReadonlySet<number>;
  onSelectGroup: (droneIds: number[]) => void;
  onHoverGroup: (droneIds: number[] | null) => void;
  onTakeControl: () => void;
  onStop: () => void;
  onReleaseAll: () => void;
  onClearSelection: () => void;
}

export function RightSidebar(props: Props) {
  return (
    <aside className="right-sidebar">
      <GroupSummaryPanel
        groups={props.groups}
        selectedDroneIds={props.selectedDroneIds}
        onSelectGroup={props.onSelectGroup}
        onHoverGroup={props.onHoverGroup}
      />
      <HumanControlGroupsPanel
        groups={props.metrics.humanControlGroups}
        selectedDroneIds={props.selectedDroneIds}
        onSelectGroup={props.onSelectGroup}
        onHoverGroup={props.onHoverGroup}
      />
      <SelectionInfoPanel selection={props.selection} />
      <HumanControlPanel selection={props.selection} metrics={props.metrics} onTakeControl={props.onTakeControl} onStop={props.onStop} onReleaseAll={props.onReleaseAll} onClearSelection={props.onClearSelection} />
    </aside>
  );
}
