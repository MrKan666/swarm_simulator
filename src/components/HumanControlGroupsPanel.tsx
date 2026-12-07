import type { HumanControlGroupSummary } from '../types/simulation';

interface Props {
  groups: HumanControlGroupSummary[];
  selectedDroneIds: ReadonlySet<number>;
  onSelectGroup: (droneIds: number[]) => void;
  onHoverGroup: (droneIds: number[] | null) => void;
}

export function HumanControlGroupsPanel({ groups, selectedDroneIds, onSelectGroup, onHoverGroup }: Props) {
  return (
    <section className="right-section control-groups-section" aria-label="Human control groups">
      <div className="groups-heading">
        <div><span className="groups-kicker">PERSISTENT MEMBERSHIP</span><h2>Human Control Groups</h2></div>
        <strong>{groups.length}</strong>
      </div>
      <div className="groups-list">
        {!groups.length && <p className="empty-message">No human control groups.</p>}
        {groups.map((group) => {
          const isSelected = group.droneIds.length > 0 && group.droneIds.every((id) => selectedDroneIds.has(id));
          return (
            <button
              type="button"
              className={`group-row control-group-row ${isSelected ? 'selected' : ''}`}
              key={group.id}
              onClick={() => onSelectGroup(group.droneIds)}
              onPointerEnter={() => onHoverGroup(group.droneIds)}
              onPointerLeave={() => onHoverGroup(null)}
            >
              <span className="group-color control-color" style={{ borderColor: group.color }} />
              <span>Control Group {group.id}</span>
              <span>{group.size} {group.size === 1 ? 'drone' : 'drones'}</span>
              <strong>{group.navigationState}</strong>
            </button>
          );
        })}
      </div>
    </section>
  );
}
