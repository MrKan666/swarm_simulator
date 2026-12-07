import type { ControlMode, ManualNavigationState, Vector2 } from '../types/simulation';
import type { SteeringDebugComponents } from './steering/types';

export interface DroneState {
  id: number;
  position: Vector2;
  velocity: Vector2;
  acceleration: Vector2;
  sensingNeighbors: number[];
  communicationNeighbors: number[];
  componentId: number;
  controlMode: ControlMode;
  manualGroupId?: number;
  manualTarget?: Vector2;
  manualNavigationState: ManualNavigationState;
  trail: Vector2[];
  controlDebug?: SteeringDebugComponents;
}
