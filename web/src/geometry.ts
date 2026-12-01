import type { Point } from './types';

export function unique<T>(items: T[]): T[] {
  return [...new Set(items)];
}

export function centroid(points: Point[]): Point {
  const sum = points.reduce((acc, p) => ({ x: acc.x + p.x, y: acc.y + p.y }), { x: 0, y: 0 });
  return { x: sum.x / points.length, y: sum.y / points.length };
}

export function dist(a: Point, b: Point): number {
  return Math.hypot(b.x - a.x, b.y - a.y);
}

export function lerp(a: Point, b: Point, t: number): Point {
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
}

export function add(p: Point, d: Point, k: number): Point {
  return { x: p.x + d.x * k, y: p.y + d.y * k };
}

/** A line from a to b, shortened at both ends so it stops at the shapes' edges. */
export function trim(a: Point, b: Point, startGap: number, endGap: number) {
  const length = dist(a, b);
  if (length <= startGap + endGap) return { x1: a.x, y1: a.y, x2: a.x, y2: a.y };
  const s = lerp(a, b, startGap / length);
  const e = lerp(a, b, 1 - endGap / length);
  return { x1: s.x, y1: s.y, x2: e.x, y2: e.y };
}
