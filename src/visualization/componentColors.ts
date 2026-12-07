const COMPONENT_COLORS = [
  '#48d7ff',
  '#ffb84a',
  '#a879ff',
  '#5ce1a1',
  '#ff6f91',
  '#f2e85c',
  '#5f8cff',
  '#ff8c5a',
  '#54c4b8',
  '#dc77ef',
  '#92d65e',
  '#f07878',
];

export function getComponentColor(componentId: number): string {
  return COMPONENT_COLORS[Math.abs(componentId) % COMPONENT_COLORS.length];
}

const HUMAN_CONTROL_COLORS = ['#ffd45f', '#ff70d2', '#ff8b5f', '#72e5a5', '#b58cff', '#59e1ff'];

export function getHumanControlColor(groupId: number): string {
  return HUMAN_CONTROL_COLORS[Math.abs(groupId - 1) % HUMAN_CONTROL_COLORS.length];
}
