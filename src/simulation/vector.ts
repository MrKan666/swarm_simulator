import type { Vector2 } from '../types/simulation';

export const EPSILON = 1e-8;

export function add(a: Vector2, b: Vector2): Vector2 {
  return { x: a.x + b.x, y: a.y + b.y };
}

export function subtract(a: Vector2, b: Vector2): Vector2 {
  return { x: a.x - b.x, y: a.y - b.y };
}

export function multiply(vector: Vector2, scalar: number): Vector2 {
  return { x: vector.x * scalar, y: vector.y * scalar };
}

export function divide(vector: Vector2, scalar: number): Vector2 {
  return Math.abs(scalar) < EPSILON ? { x: 0, y: 0 } : multiply(vector, 1 / scalar);
}

export function magnitude(vector: Vector2): number {
  return Math.hypot(vector.x, vector.y);
}

export function normalize(vector: Vector2): Vector2 {
  const length = magnitude(vector);
  return length < EPSILON ? { x: 0, y: 0 } : divide(vector, length);
}

export function limit(vector: Vector2, maximum: number): Vector2 {
  const length = magnitude(vector);
  return length > maximum && length > EPSILON ? multiply(vector, maximum / length) : vector;
}

export function distance(a: Vector2, b: Vector2): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

export function dot(a: Vector2, b: Vector2): number {
  return a.x * b.x + a.y * b.y;
}

export function zero(): Vector2 {
  return { x: 0, y: 0 };
}
