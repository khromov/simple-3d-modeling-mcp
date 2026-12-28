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

  it("does not swing from side to side when the pointer is at the horizon", () => {
    // A low camera, so that the horizon is on screen. The place on the level plane is then very far off.
    const low = { point: [0, 0, 20] as Vec3, view: unit([0, 800, -130]) };
    const at = (sideways: number) => dragTarget({ origin: [0, -800, 150], direction: unit([sideways, 1, 0.01]) }, low, "slide");
    expect(at(0)[0]).toBeCloseTo(0, 6);
    expect(at(0)[1]).toBe(650);
    // It used to be at one far corner of the table and at the other: 1800 mm apart.
    expect(Math.abs(at(0.002)[0] - at(-0.002)[0])).toBeLessThan(10);
  });

  it("stays within reach", () => {
    const far = dragTarget(through([5000, 0, 3000]), start, "lift");
    expect(far[0]).toBeLessThanOrEqual(900);
    expect(far[2]).toBeLessThanOrEqual(900);
  });

  it("stays put when the camera is almost level with the point that is held", () => {
    // 3 mm above it, or below it, from 300 mm away: the level plane is seen nearly edge-on.
    for (const height of [43, 37]) {
      const near: Vec3 = [0, -300, height];
      const taken = { point, view: unit([0, 300, 40 - height]) };
      const ray: Ray = { origin: near, direction: taken.view };
      close(dragTarget(ray, taken, "slide"), point); // it used to jump halfway to the camera
      close(dragTarget(ray, taken, "lift"), point);
    }
    // Exactly level, every ray meets the plane at the camera itself: the thing stays where it is.
    const level = { point, view: [0, 1, 0] as Vec3 };
    close(dragTarget({ origin: [0, -300, 40], direction: unit([0.1, 1, -0.01]) }, level, "slide"), point);
  });

  describe("with the camera below the point that is held", () => {
    // The top of a tall part, 150 mm up, seen from 300 mm away and only 60 mm above the table.
    const low: Vec3 = [0, -300, 60], top: Vec3 = [0, 0, 150];
    const held = { point: top, view: unit([top[0] - low[0], top[1] - low[1], top[2] - low[2]]) };
    const from = (p: Vec3): Ray => ({ origin: low, direction: unit([p[0] - low[0], p[1] - low[1], p[2] - low[2]]) });
    const distance = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

    it("does not jump to where the camera is when the pointer goes down", () => {
      // It used to end up at the camera's x and y, 300 mm away.
      expect(distance(dragTarget(from([0, 0, 149]), held, "lift"), top)).toBeLessThan(2);
      const down = dragTarget(from([30, 0, 120]), held, "lift");
      expect(down[2]).toBe(150); // never pressed down
      expect(Math.hypot(down[0] - 30, down[1])).toBeLessThan(15);
      const above = dragTarget(from([30, 0, 150.001]), held, "lift"), below = dragTarget(from([30, 0, 149.999]), held, "lift");
      expect(distance(above, below)).toBeLessThan(0.01);
    });

    it("still lifts and moves sideways", () => {
      expect(dragTarget(from([0, 0, 220]), held, "lift")[2]).toBeGreaterThan(200);
      close(dragTarget(from(top), held, "lift"), top);
    });

    it("slides at the height it was taken at, seen from below", () => {
      close(dragTarget(from(top), held, "slide"), top);
      close(dragTarget(from([40, 20, 150]), held, "slide"), [40, 20, 150]);
      // A pointer below the horizon of that height meets it nowhere: as far away as a hand reaches, not at the camera.
      const never = dragTarget({ origin: low, direction: unit([0, 1, -0.3]) }, held, "slide");
      expect(never).toEqual([0, 650, 150]);
    });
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
