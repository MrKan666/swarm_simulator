import type { Vector2 } from '../../types/simulation';

export interface AxisAlignedRectangle {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface CircleRectangleGeometry {
  /** Signed body-to-rectangle distance: positive is free, zero is tangent, negative penetrates. */
  clearance: number;
  contact: boolean;
  penetrationDepth: number;
  normal: Vector2;
  closestPoint: Vector2;
  correctedCenter: Vector2;
  centerInside: boolean;
}

/** Metre-scale tolerance used only to stabilize exact tangent contact classification. */
export const CIRCLE_RECTANGLE_EPSILON = 1e-9;

const clamp = (value: number, minimum: number, maximum: number) => Math.max(minimum, Math.min(maximum, value));

export function circleRectangleGeometry(
  center: Vector2,
  radius: number,
  rectangle: AxisAlignedRectangle,
): CircleRectangleGeometry {
  const minX = rectangle.x;
  const maxX = rectangle.x + rectangle.width;
  const minY = rectangle.y;
  const maxY = rectangle.y + rectangle.height;
  const centerInside = center.x >= minX && center.x <= maxX && center.y >= minY && center.y <= maxY;

  if (centerInside) {
    // Stable tie order: left, right, bottom, top.
    const faces = [
      { distance: center.x - minX, normal: { x: -1, y: 0 }, point: { x: minX, y: center.y } },
      { distance: maxX - center.x, normal: { x: 1, y: 0 }, point: { x: maxX, y: center.y } },
      { distance: center.y - minY, normal: { x: 0, y: -1 }, point: { x: center.x, y: minY } },
      { distance: maxY - center.y, normal: { x: 0, y: 1 }, point: { x: center.x, y: maxY } },
    ];
    const nearest = faces.reduce((best, candidate) => candidate.distance < best.distance ? candidate : best);
    const penetrationDepth = nearest.distance + radius;
    return {
      clearance: -penetrationDepth,
      contact: true,
      penetrationDepth,
      normal: nearest.normal,
      closestPoint: nearest.point,
      correctedCenter: {
        x: center.x + nearest.normal.x * penetrationDepth,
        y: center.y + nearest.normal.y * penetrationDepth,
      },
      centerInside: true,
    };
  }

  const closestPoint = { x: clamp(center.x, minX, maxX), y: clamp(center.y, minY, maxY) };
  const delta = { x: center.x - closestPoint.x, y: center.y - closestPoint.y };
  const centerDistance = Math.hypot(delta.x, delta.y);
  const normal = { x: delta.x / centerDistance, y: delta.y / centerDistance };
  const clearance = centerDistance - radius;
  const penetrationDepth = Math.max(0, -clearance);
  return {
    clearance,
    contact: clearance <= CIRCLE_RECTANGLE_EPSILON,
    penetrationDepth,
    normal,
    closestPoint,
    correctedCenter: penetrationDepth > 0
      ? { x: closestPoint.x + normal.x * radius, y: closestPoint.y + normal.y * radius }
      : { ...center },
    centerInside: false,
  };
}
