import { describe, expect, it } from "vitest";
import type { Vec3 } from "../../src/lab/types.js";
import { dragTarget, type Ray } from "../../viewer/src/table/drag.js";
import { asWeight, formatGrams, formatNewtons, pushDirection } from "../../viewer/src/table/pushing.js";
import { findSpot, footprintAt, overlaps, type Footprint } from "../../viewer/src/table/spots.js";

const unit = (v: Vec3): Vec3 => {
  const l = Math.hypot(...v);
  return [v[0] / l, v[1] / l, v[2] / l];
};

describe("dragging", () => {
  // Looking at a point 40 mm above the table from the front, 30° down.
  const eye: Vec3 = [0, -400 * Math.cos(Math.PI / 6), 40 + 400 * Math.sin(Math.PI / 6)];
  const point: Vec3 = [0, 0, 40];
  const start = { point, view: unit([-eye[0], -eye[1], 40 - eye[2]]) };
  /** Ray from the eye through a point of the scene. */
  const through = (p: Vec3): Ray => ({ origin: eye, direction: unit([p[0] - eye[0], p[1] - eye[1], p[2] - eye[2]]) });
  const close = (a: Vec3, b: Vec3) => a.forEach((v, i) => expect(v).toBeCloseTo(b[i], 6));

  it("stays put while the pointer does", () => {
    close(dragTarget(through(point), start, "lift"), point);
    close(dragTarget(through(point), start, "slide"), point);
  });

  it("lifts when the pointer goes up, moves sideways when it goes sideways", () => {
    const up = dragTarget(through([0, 0, 120]), start, "lift");
    expect(up[2]).toBeGreaterThan(80);
    expect(up[0]).toBeCloseTo(0, 6);
    const side = dragTarget(through([100, 0, 40]), start, "lift");
    close(side, [100, 0, 40]);
  });

  it("draws things toward the viewer instead of pressing them into the table", () => {
    const down = dragTarget(through([0, -100, 40]), start, "lift");
    close(down, [0, -100, 40]);
  });

  it("has no jump where lifting turns into sliding", () => {
    const above = dragTarget(through([30, 0, 40.001]), start, "lift");
    const below = dragTarget(through([30, 0, 39.999]), start, "lift");
    expect(Math.hypot(above[0] - below[0], above[1] - below[1], above[2] - below[2])).toBeLessThan(0.01);
  });

  it("keeps the height in slide style, also when the pointer goes far up", () => {
    close(dragTarget(through([50, 80, 40]), start, "slide"), [50, 80, 40]);
    const horizon = dragTarget({ origin: eye, direction: unit([0, 1, 0.3]) }, start, "slide");
    expect(horizon[2]).toBe(40);
    expect(horizon[1]).toBe(650);
  });

  it("stays within reach", () => {
    const far = dragTarget(through([5000, 0, 3000]), start, "lift");
    expect(far[0]).toBeLessThanOrEqual(900);
    expect(far[2]).toBeLessThanOrEqual(900);
  });
});

describe("room on the table", () => {
  const table = { width: 1200, depth: 700 };
  /** Looking toward the back of the table. */
  const ahead: [number, number] = [0, 1];

  it("takes the wanted place when it is free", () => {
    expect(findSpot([50, 50], [], [10, 20], ahead, table)).toEqual([10, 20]);
  });

  it("puts copies side by side without touching", () => {
    const taken: Footprint[] = [];
    for (let i = 0; i < 20; i++) {
      const at = findSpot([60, 40], taken, [0, 0], ahead, table)!;
      const f = footprintAt(at, [60, 40]);
      expect(taken.some((t) => overlaps(t, f, 10))).toBe(false);
      taken.push(f);
    }
    // The second one is beside the first, about as close as the gap allows.
    expect(Math.hypot(...findSpot([60, 40], taken.slice(0, 1), [0, 0], ahead, table)!)).toBeLessThan(90);
  });

  it("puts things beside what the user looks at, not in front of it", () => {
    const model = footprintAt([0, 0], [80, 80]);
    for (const view of [[0, 1], [0, -1], [1, 0], [0.6, 0.8]] as [number, number][]) {
      const at = findSpot([110, 82], [model], [0, 0], view, table)!;
      const depth = at[0] * view[0] + at[1] * view[1];
      expect(depth).toBeGreaterThan(-30);
      // …nor hidden behind it.
      expect(Math.hypot(...at)).toBeGreaterThan(Math.abs(depth) * 1.4);
    }
  });

  it("keeps things whole on the table, near its edge too", () => {
    const at = findSpot([100, 100], [], [590, 340], ahead, table)!;
    expect(at[0] + 50).toBeLessThanOrEqual(600);
    expect(at[1] + 50).toBeLessThanOrEqual(350);
  });

  it("says when there is no room", () => {
    expect(findSpot([100, 100], [{ min: [-600, -350], max: [600, 350] }], [0, 0], ahead, table)).toBeUndefined();
    expect(findSpot([1300, 100], [], [0, 0], ahead, table)).toBeUndefined();
  });
});

describe("pushing", () => {
  const view = unit([0.3, 0.8, -0.5]);

  it("goes level into the side that was touched", () => {
    expect(pushDirection([-1, 0, 0], view)).toEqual([1, -0, 0]);
    const slanted = pushDirection(unit([0, -1, 1]), view);
    expect(slanted[1]).toBeCloseTo(1, 6);
    expect(slanted[2]).toBe(0);
  });

  it("goes away from the viewer when the top was touched", () => {
    const d = pushDirection([0, 0, 1], view);
    expect(d[0] / d[1]).toBeCloseTo(0.3 / 0.8, 6);
    expect(Math.hypot(...d)).toBeCloseTo(1, 6);
    expect(pushDirection([0, 0, 1], [0, 0, -1])).toEqual([0, 1, 0]);
  });

  it("words forces and weights with useful digits", () => {
    expect(formatNewtons(12.345)).toBe("12.3 N");
    expect(formatNewtons(1.234)).toBe("1.23 N");
    expect(formatNewtons(0.1234)).toBe("0.123 N");
    expect(formatNewtons(0.01234)).toBe("0.012 N");
    expect(asWeight(9.80665)).toBe("1.00 kg");
    expect(asWeight(0.5)).toBe("51 g");
    expect(formatGrams(0.0123)).toBe("12.3 g");
  });
});
