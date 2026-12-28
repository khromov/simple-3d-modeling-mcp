/** Finds room on the table for the next thing. Runs on the server and in the page. */

export interface Footprint {
  min: [number, number];
  max: [number, number];
}

/** Room kept between things, mm. */
export const GAP = 14;

export const overlaps = (a: Footprint, b: Footprint, gap = 0): boolean =>
  a.min[0] < b.max[0] + gap && a.max[0] > b.min[0] - gap && a.min[1] < b.max[1] + gap && a.max[1] > b.min[1] - gap;

export const footprintAt = ([x, y]: [number, number], [w, d]: [number, number]): Footprint => ({
  min: [x - w / 2, y - d / 2],
  max: [x + w / 2, y + d / 2],
});

/**
 * Beside is best. Places between the viewer and `around` count as up to this many times further away, as things there
 * hide what the user is looking at; and places behind it a bit further, as they are hidden themselves.
 */
const IN_FRONT = 3.5, BEHIND = 2;

/**
 * The best free place near `around` for something of the given width and depth:
 * close by, but rather beside than behind, and rather behind than in front, seen along `view`.
 * Undefined when the table is full (or the thing is larger than the table).
 */
export function findSpot(
  size: [number, number],
  taken: Footprint[],
  around: [number, number],
  view: [number, number],
  table: { width: number; depth: number },
): [number, number] | undefined {
  const free = (at: [number, number]) => {
    const f = footprintAt(at, size);
    return (
      f.min[0] >= -table.width / 2 && f.max[0] <= table.width / 2 && f.min[1] >= -table.depth / 2 && f.max[1] <= table.depth / 2 &&
      !taken.some((t) => overlaps(f, t, GAP))
    );
  };
  if (free(around)) return around;
  const level = Math.hypot(...view) || 1;
  const step = Math.max(6, Math.min(size[0], size[1]) / 4);
  let best: [number, number] | undefined;
  let cost = Infinity;
  for (let radius = step; radius < Math.min(cost, table.width + table.depth); radius += step) {
    const turns = Math.max(12, Math.ceil((Math.PI * radius) / step));
    for (let i = 0; i < turns; i++) {
      const angle = (i * 2 * Math.PI) / turns, x = Math.cos(angle), y = Math.sin(angle);
      const depth = (x * view[0] + y * view[1]) / level;
      const c = radius * (1 + (depth < 0 ? (1 - IN_FRONT) * depth : (BEHIND - 1) * depth));
      if (c >= cost) continue;
      const at: [number, number] = [around[0] + radius * x, around[1] + radius * y];
      if (!free(at)) continue;
      best = at;
      cost = c;
    }
  }
  return best;
}
