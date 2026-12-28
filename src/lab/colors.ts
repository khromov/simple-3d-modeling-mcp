/**
 * Colours of the force test, shared by the AI's picture and the viewer page (so: no imports).
 *
 * One warm ramp from light to dark, not a rainbow: more load always reads as
 * darker, also for colour-blind people and in greyscale. Past 100% the part is
 * expected to break, which gets its own colour instead of just more of the ramp.
 */

type RGB = [number, number, number];

/** sRGB stops for 0, 1/4, 1/2, 3/4 and 1 of the scale. */
export const LOAD_RAMP: readonly RGB[] = [
  [246, 234, 212],
  [246, 196, 128],
  [235, 142, 62],
  [209, 84, 34],
  [158, 38, 24],
];
export const BREAKS_COLOR: RGB = [74, 14, 92];

const SCALE_STEPS = [0.05, 0.1, 0.25, 0.5, 1];

/** Upper end of the colour scale: a round share of the strength just above the peak, at most 100%. */
export function loadScale(peakUsage: number): number {
  return SCALE_STEPS.find((s) => peakUsage <= s) ?? 1;
}

/** sRGB colour (0 to 255) for a share of the strength, on a scale that ends at `scale`. */
export function loadColor(usage: number, scale: number): RGB {
  if (usage > 1) return [...BREAKS_COLOR];
  const x = Math.min(1, Math.max(0, usage / scale)) * (LOAD_RAMP.length - 1);
  const i = Math.min(LOAD_RAMP.length - 2, Math.floor(x));
  const f = x - i;
  return [0, 1, 2].map((k) => Math.round(LOAD_RAMP[i][k] + f * (LOAD_RAMP[i + 1][k] - LOAD_RAMP[i][k]))) as RGB;
}

/**
 * How much to exaggerate the bending so that it can be seen: the largest
 * movement becomes about 6% of the part's diagonal. Real bends that are already
 * visible are drawn as they are.
 */
export function bendScale(maxDeflection: number, diagonal: number): number {
  if (!(maxDeflection > 0)) return 1;
  const exact = (0.06 * diagonal) / maxDeflection;
  if (exact <= 1) return 1;
  const power = 10 ** Math.floor(Math.log10(exact));
  return Math.max(1, [5, 2, 1].find((s) => s * power <= exact)! * power);
}
