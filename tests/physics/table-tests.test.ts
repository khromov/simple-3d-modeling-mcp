import { beforeAll, describe, expect, it } from "vitest";
import { computeStats } from "../../src/geometry/stats.js";
import type { Mesh } from "../../src/geometry/mesh.js";
import type { MassProperties } from "../../src/lab/types.js";
import { loadRapier } from "../../src/physics/rapier.js";
import { describePush, describeTip } from "../../src/physics/report.js";
import { directionName, tableScene, testDrop, testPush, testStand, testTip, type PhysicsModel } from "../../src/physics/tests.js";
import { buildCollisionShape, GRAVITY, type Rapier } from "../../src/physics/world.js";
import { box, cylinder, merge } from "../helpers/meshes.js";
import { cup, solidMass } from "./shapes.js";

let R: Rapier;
beforeAll(async () => {
  R = await loadRapier();
});

const model = (mesh: Mesh, friction = 0.35, mass: MassProperties = solidMass(mesh)): PhysicsModel => ({
  shape: buildCollisionShape(R, mesh),
  mass,
  friction,
  restitution: 0,
});
const block = (x: number, y: number, z: number) => box([0, 0, 0], [x, y, z]);
const degrees = (radians: number) => (radians * 180) / Math.PI;

describe("stand", () => {
  it("a block stands", () => {
    const r = testStand(R, model(block(40, 20, 60)));
    expect(r).toMatchObject({ outcome: "stands", settled: true, onTable: true });
    expect(r.lean).toBeLessThan(0.1);
  });

  it("a part whose centre of mass is past its foot falls that way", () => {
    // A 10 mm foot under a beam that sticks out toward +X.
    const r = testStand(R, model(merge(box([0, 0, 0], [10, 20, 40]), box([0, 0, 40], [80, 20, 50]))));
    expect(r.outcome).toBe("falls");
    expect(directionName(r.fallsToward!)).toBe("right (+X)");
    expect(r.lean).toBeGreaterThan(20);
  });

  it("a needle on its point does not balance", () => {
    const needle: Mesh = {
      positions: Float32Array.from([0, 0, 0, 5, 0, 60, -3, 4, 60, -3, -4, 60]),
      indices: Uint32Array.from([0, 2, 1, 0, 3, 2, 0, 1, 3, 1, 2, 3]),
    };
    expect(testStand(R, model(needle)).outcome).toBe("falls");
  });
});

describe("tip", () => {
  it("a block tips at atan(base / height) and slides at atan(friction)", () => {
    const [x, y] = testTip(R, model(block(40, 20, 60), 0.5), { directions: [0, 90] });
    expect(x.first?.motion).toBe("slides");
    expect(Math.abs(x.first!.angle - degrees(Math.atan(0.5)))).toBeLessThan(0.6);
    expect(Math.abs(x.tipsAt! - degrees(Math.atan(40 / 60)))).toBeLessThan(0.6);
    expect(y.first?.motion).toBe("tips");
    expect(Math.abs(y.tipsAt! - degrees(Math.atan(20 / 60)))).toBeLessThan(0.6);
  });

  it("a cup made of many parts is as exact as a block", () => {
    const m = model(cup());
    const [r] = testTip(R, m, { directions: [0] });
    expect(Math.abs(r.first!.angle - degrees(Math.atan(0.35)))).toBeLessThan(0.6);
    expect(Math.abs(r.tipsAt! - degrees(Math.atan(40 / m.mass.center[2])))).toBeLessThan(1);
  });

  it("uses the mass distribution, not just the shape", () => {
    const mesh = block(40, 40, 80);
    const solid = solidMass(mesh);
    // The same outside with a heavy base, as with a solid bottom and sparse infill above.
    const [even] = testTip(R, model(mesh, 0.35, solid), { directions: [0] });
    const [low] = testTip(R, model(mesh, 0.35, { ...solid, center: [20, 20, 25] }), { directions: [0] });
    expect(even.tipsAt!).toBeCloseTo(degrees(Math.atan(20 / 40)), 0);
    expect(low.tipsAt!).toBeCloseTo(degrees(Math.atan(20 / 25)), 0);
  });

  it("says nothing when a flat plate holds up to 85°", () => {
    const [r] = testTip(R, model(block(100, 100, 2)), { directions: [180] });
    expect(r.first?.motion).toBe("slides");
    expect(r.tipsAt).toBeUndefined();
  });
});

describe("parts that are not boxes", () => {
  /** Weight and inertia by formula: these tests are about contacts. */
  const column = (r: number, h: number, n: number): PhysicsModel => {
    const m = (n / 2) * r * r * Math.sin((2 * Math.PI) / n) * h * 1.24e-6, side = m * (r * r / 4 + h * h / 12);
    return { ...model(block(1, 1, 1)), friction: 0.3, shape: buildCollisionShape(R, cylinder(r, h, n)), mass: { mass: m, center: [0, 0, h / 2], inertia: [side, side, (m * r * r) / 2, 0, 0, 0] } };
  };

  // Rapier keeps four contact corners per face; without care a 16-sided column (OpenSCAD's default for d = 10) fell over by itself.
  it.each([3, 5, 6, 8, 12, 16, 24, 48])("a column with %i sides stands, and tips at the right angle", (n) => {
    for (const [r, h] of [[15, 60], [15, 150]]) expect(testStand(R, column(r, h, n)).outcome, `${h} mm`).toBe("stands");
    for (const direction of [0, 40]) {
      const [t] = testTip(R, column(15, 100, n), { directions: [direction] });
      const reach = Math.max(...Array.from({ length: n }, (_, k) => 15 * Math.cos((2 * Math.PI * k) / n - (direction * Math.PI) / 180)));
      // It goes over an edge, so somewhere between the inner and the outer radius.
      expect(t.tipsAt).toBeGreaterThan(degrees(Math.atan((15 * Math.cos(Math.PI / n)) / 50)) - 1);
      expect(t.tipsAt).toBeLessThan(degrees(Math.atan(reach / 50)) + 1.5);
    }
  });

  it("does not take the sway of a thin plate for the moment it falls", () => {
    const plate = model(block(4, 40, 100), 0.5);
    expect(testTip(R, plate, { directions: [0] })[0].tipsAt).toBeCloseTo(degrees(Math.atan(4 / 100)), 0);
    const push = testPush(R, plate, { direction: 0, height: 100 });
    expect(push.motion).toBe("tips");
    expect(push.newtons / ((plate.mass.mass * GRAVITY * 2) / 100 / 1000)).toBeCloseTo(1, 1);
  });

  it("finds the angle of a flat plate that only tips near 80°", () => {
    expect(testTip(R, model(block(50, 50, 10), 0.5), { directions: [0] })[0].tipsAt).toBeCloseTo(78.7, 0);
  });
});

describe("push", () => {
  it("refuses to push above the part", () => {
    expect(() => testPush(R, model(block(40, 40, 40)), { height: 2000 })).toThrow(/misses the part, which is only about 40 mm high/);
  });

  it("slides a wide block and tips a tall one, at the forces statics gives", () => {
    const wide = model(block(60, 60, 20));
    const slide = testPush(R, wide);
    expect(slide.motion).toBe("slides");
    expect(slide.newtons / ((0.35 * wide.mass.mass * GRAVITY) / 1000)).toBeCloseTo(1, 1);

    const tall = model(block(20, 40, 80), 0.6);
    const tip = testPush(R, tall, { direction: 180, height: 75 });
    expect(tip.motion).toBe("tips");
    expect(tip.newtons / ((tall.mass.mass * GRAVITY * 10) / 75 / 1000)).toBeCloseTo(1, 1);
  });
});

describe("a part that falls over as it is put down", () => {
  // A 10 mm foot under a beam that sticks out toward +X. It ends up lying on the beam's end, where it is steady.
  const overhang = () => model(merge(box([0, 0, 0], [10, 20, 40]), box([0, 0, 40], [80, 20, 50])));

  it("is not tilted where it fell: that would pass for a stable design", () => {
    const results = testTip(R, overhang(), { directions: [0, 90] });
    expect(results.map((r) => r.direction)).toEqual([0, 90]);
    for (const r of results) {
      expect(r.fell).toBeGreaterThan(20);
      expect(r.first).toBeUndefined();
      expect(r.tipsAt).toBeUndefined();
    }
    const text = describeTip(results);
    expect(text).toMatch(/^Not measured, because the part does not stay as placed\. On a level table it falls over by itself/);
    expect(text).not.toMatch(/Stable|tippy|gives way|slide/);
  });

  it("is not pushed where it fell either", () => {
    const r = testPush(R, overhang(), { direction: 90, height: 20 });
    expect(r.fell).toBeGreaterThan(20);
    expect(r).toMatchObject({ direction: 90, newtons: 0 });
    expect(r.motion).toBeUndefined();
    expect(describePush(r)).toMatch(/^Not pushed, because the part does not stay as placed\./);
    expect(describePush(r)).not.toMatch(/ N /);
  });

  it("says nothing of the kind for a part that stands", () => {
    const steady = model(block(40, 20, 60));
    expect(testTip(R, steady, { directions: [0] })[0].fell).toBeUndefined();
    expect(testPush(R, steady).fell).toBeUndefined();
  });
});

describe("the wording", () => {
  it("gives the weight of a push under a gram, not 0 g", () => {
    const push = (newtons: number) => describePush({ direction: 0, height: 10, motion: "tips", newtons, pose: { position: [0, 0, 0], rotation: [0, 0, 0, 1] } });
    expect(push(0.00099)).toBe("Pushed toward the right (+X), 10 mm above the table: tips over at 0.00099 N (like the weight of 0.10 g).");
    expect(push(0.05)).toContain("like the weight of 5.1 g");
    expect(push(0.5)).toContain("like the weight of 51 g");
    expect(push(25)).toContain("like the weight of 2.5 kg");
  });
});

describe("drop", () => {
  it("counts bounces that take a few steps to turn around, and lands at free-fall speed", () => {
    const r = testDrop(R, { ...model(block(40, 40, 20)), restitution: 0.5 }, { height: 300 });
    expect(r.bounces).toBeGreaterThanOrEqual(2);
    expect(testDrop(R, model(block(40, 40, 20)), { height: 5 }).impactSpeed).toBeCloseTo(Math.sqrt(2 * GRAVITY * 5), 3);
  });

  it("hits at √(2gh) and stays on the table", () => {
    const m = model(block(40, 40, 20));
    const r = testDrop(R, m, { height: 500 });
    expect(r.impactSpeed / Math.sqrt(2 * GRAVITY * 500)).toBeCloseTo(1, 1);
    expect(r.impactEnergy).toBeCloseTo((m.mass.mass * GRAVITY * 500) / 1e6, 2);
    expect(r).toMatchObject({ rests: "upright", onTable: true });
    expect(r.settledAfter).toBeGreaterThan(Math.sqrt(1000 / GRAVITY));
  });

  it("a tall block dropped at an angle ends on its side", () => {
    const r = testDrop(R, model(block(20, 20, 80)), { height: 100, rotation: [40, 0, 0] });
    expect(r.rests).toBe("on its side");
    expect(r.lean).toBeCloseTo(90, 0);
  });

  it("repeats exactly", () => {
    const m = model(cup());
    const opts = { height: 200, rotation: [20, 30, 0] as [number, number, number] };
    expect(testDrop(R, m, opts)).toEqual(testDrop(R, m, opts));
  });
});

it("draws the model on a piece of the table", () => {
  const mesh = block(40, 20, 60);
  const scene = tableScene(mesh, testStand(R, model(mesh)).pose);
  const stats = computeStats(scene);
  expect(stats.triangles).toBe(24);
  expect(stats.min[2]).toBeLessThan(0);
  expect(stats.max[2]).toBeCloseTo(60, 0);
  expect(stats.colors).toHaveLength(1); // the wood; the model keeps the default colour
});
