/** Directions and wording of the measured push. */

import type { Vec3 } from "../../../src/lab/types.js";

const G = 9.80665;

/**
 * A finger pushes straight into the side it touches, but level with the table.
 * On top (or on something round seen from above) there is no side to push, so
 * the push goes away from the viewer.
 */
export function pushDirection(normal: Vec3, view: Vec3): Vec3 {
  for (const [v, sign, least] of [[normal, -1, 0.35], [view, 1, 0.02]] as const) {
    const level = Math.hypot(v[0], v[1]);
    if (level >= least) return [(sign * v[0]) / level, (sign * v[1]) / level, 0];
  }
  return [0, 1, 0];
}

export function formatNewtons(n: number): string {
  return `${n >= 10 ? n.toFixed(1) : n >= 1 ? n.toFixed(2) : n >= 0.1 ? n.toFixed(3) : n.toPrecision(2)} N`;
}

/** The weight that presses down with this force: easier to picture than newtons. */
export function asWeight(newtons: number): string {
  const grams = (newtons / G) * 1000;
  return grams >= 1000 ? `${(grams / 1000).toFixed(2)} kg` : grams >= 10 ? `${Math.round(grams)} g` : `${grams.toPrecision(2)} g`;
}

export function formatGrams(kg: number): string {
  const grams = kg * 1000;
  return grams >= 1000 ? `${(grams / 1000).toFixed(2)} kg` : `${grams >= 100 ? Math.round(grams) : grams.toFixed(1)} g`;
}
