import { beforeAll, describe, expect, it } from "vitest";
import { computeStats } from "../../src/geometry/stats.js";
import type { Mesh } from "../../src/geometry/mesh.js";
import type { MassProperties } from "../../src/lab/types.js";
import { loadRapier } from "../../src/physics/rapier.js";
import { directionName, tableScene, testDrop, testPush, testStand, testTip, type PhysicsModel } from "../../src/physics/tests.js";
import { buildCollisionShape, GRAVITY, type Rapier } from "../../src/physics/world.js";
import { box, merge } from "../helpers/meshes.js";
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

  it("says nothing when a flat plate holds up to 80°", () => {
    const [r] = testTip(R, model(block(100, 100, 2)), { directions: [180] });
    expect(r.first?.motion).toBe("slides");
    expect(r.tipsAt).toBeUndefined();
  });
});

describe("push", () => {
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

describe("drop", () => {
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
