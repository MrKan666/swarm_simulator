import type { ComponentSummary } from '../types/simulation';

interface Props {
  groups: ComponentSummary[];
  selectedDroneIds: ReadonlySet<number>;
  onSelectGroup: (droneIds: number[]) => void;
  onHoverGroup: (droneIds: number[] | null) => void;
}

export function GroupSummaryPanel({ groups, selectedDroneIds, onSelectGroup, onHoverGroup }: Props) {
  return (
    <section className="right-section groups-section" aria-label="Connected components">
      <div className="groups-heading">
        <div><span className="groups-kicker">LIVE NETWORK</span><h2>Connected Components</h2></div>
        <strong>{groups.length}</strong>
      </div>
      <div className="groups-count">Components: <strong>{groups.length}</strong></div>
      <div className="groups-list">
        {groups.map((group) => {
          const isSelected = group.droneIds.length > 0 && group.droneIds.every((id) => selectedDroneIds.has(id));
          return (
          <button
            type="button"
            className={`group-row ${isSelected ? 'selected' : ''}`}
            key={group.id}
            onClick={() => onSelectGroup(group.droneIds)}
            onPointerEnter={() => onHoverGroup(group.droneIds)}
            onPointerLeave={() => onHoverGroup(null)}
          >
            <span className="group-color" style={{ backgroundColor: group.color }} />
            <span>Component {group.id + 1}</span>
            <span>{group.size} {group.size === 1 ? 'drone' : 'drones'}</span>
            <strong>{group.percentage.toFixed(0)}%</strong>
          </button>
        )})}
      </div>
    </section>
  );
}
