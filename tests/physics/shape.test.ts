import { beforeAll, describe, expect, it } from "vitest";
import { loadRapier } from "../../src/physics/rapier.js";
import { buildCollisionShape, meshVolumeAndArea } from "../../src/physics/shape.js";
import { TableWorld, type Rapier } from "../../src/physics/world.js";
import { box, cylinder } from "../helpers/meshes.js";
import { cup, extrude, hook, phoneStand, solidMass, tray } from "./shapes.js";

let R: Rapier;
beforeAll(async () => {
  R = await loadRapier();
});

/** Lets go of a 10 mm wide peg at (x, y, z) of the model and returns how high its foot comes to rest. */
function pegRestsAt(mesh: ReturnType<typeof box>, x: number, y: number, z?: number): number {
  const table = new TableWorld(R);
  const id = table.addModel(buildCollisionShape(R, mesh), { ...solidMass(mesh), mass: 5 }, { friction: 0.5 });
  const { max } = table.bounds(id);
  const peg = extrude(Array.from({ length: 12 }, (_, i) => [5 * Math.cos((i * Math.PI) / 6), 5 * Math.sin((i * Math.PI) / 6)]), 10);
  // The model is centred on the table; go from its own coordinates to the table's.
  const p = table.pose(id).position;
  const drop = table.addModel(buildCollisionShape(R, peg), solidMass(peg), { friction: 0.5, restitution: 0, at: [x + p[0], y + p[1]], lift: z ?? max[2] + 5 });
  for (let i = 0; i < 480; i++) table.step();
  const rest = table.bounds(drop).min[2];
  table.dispose();
  return rest;
}

describe("collision shapes", () => {
  it("uses one hull for convex parts", () => {
    const shape = buildCollisionShape(R, box([1, 2, 3], [21, 32, 43]));
    expect(shape.hulls).toHaveLength(1);
    expect(shape.min).toEqual([1, 2, 3]);
    expect(shape.max).toEqual([21, 32, 43]);
    expect(shape.volumeRatio).toBeCloseTo(1, 4);
  });

  it("accepts triangles without indices, as the viewer has them", () => {
    const mesh = hook();
    const loose = Float32Array.from(Array.from(mesh.indices).flatMap((i) => [...mesh.positions.subarray(i * 3, i * 3 + 3)]));
    expect(meshVolumeAndArea({ positions: loose }).volume).toBeCloseTo(meshVolumeAndArea(mesh).volume, 1);
    const shape = buildCollisionShape(R, { positions: loose });
    expect(shape.hulls.length).toBeGreaterThan(1);
    expect(shape.volumeRatio).toBeLessThan(1.15);
  });

  it("cuts round feet into slices that fill the same space", () => {
    const mesh = cylinder(30, 40, 64);
    const slices = buildCollisionShape(R, mesh).hulls;
    expect(slices.length).toBeGreaterThan(2);
    const world = new R.World({ x: 0, y: 0, z: 0 });
    const volume = slices.reduce((sum, h) => sum + world.createCollider(R.ColliderDesc.convexHull(h)!).volume(), 0);
    world.free();
    expect(volume / meshVolumeAndArea(mesh).volume).toBeCloseTo(1, 1);
    // Every slice reaches from the bottom to the top, and none has a face with too many corners.
    for (const h of slices) {
      const z = Array.from(h).filter((_, i) => i % 3 === 2);
      expect(Math.min(...z)).toBeCloseTo(0, 4);
      expect(Math.max(...z)).toBeCloseTo(40, 4);
      expect(z.filter((v) => v < 0.01).length).toBeLessThanOrEqual(16);
    }
  });

  it("keeps a cup open: a small part drops to its floor", () => {
    expect(pegRestsAt(cup(), 0, 0)).toBeCloseTo(4, 0);
    // Near the wall the parts fill in the corner a little.
    expect(Math.abs(pegRestsAt(cup(), 25, 0) - 4)).toBeLessThan(1);
  });

  it("keeps the openings of a hook and a phone stand", () => {
    // Inside the J of the hook, between the lip and the rest of the stand, and under the rest.
    expect(pegRestsAt(hook(), 24, 40)).toBeCloseTo(0, 0);
    expect(pegRestsAt(phoneStand(), 35, 18)).toBeCloseTo(4, 0);
    expect(pegRestsAt(phoneStand(), 35, 60, 10)).toBeCloseTo(4, 0);
  });

  it("does not lose walls of 1.2 mm", () => {
    const mesh = tray();
    const shape = buildCollisionShape(R, mesh);
    expect(shape.volumeRatio).toBeGreaterThan(0.97);
    expect(shape.volumeRatio).toBeLessThan(1.3);
    expect(pegRestsAt(mesh, 40, 60)).toBeCloseTo(1.2, 0);
    expect(pegRestsAt(mesh, 110, 30)).toBeCloseTo(1.2, 0);
  });
});
