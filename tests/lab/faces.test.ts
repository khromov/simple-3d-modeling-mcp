import { describe, expect, it } from "vitest";
import { UserError } from "../../src/errors.js";
import type { Mesh } from "../../src/geometry/mesh.js";
import { resolveFaces } from "../../src/lab/faces.js";
import type { Vec3 } from "../../src/lab/types.js";
import { box, cylinder, lShape } from "../helpers/meshes.js";

function sphere(r: number, rings: number): Mesh {
  const positions: number[] = [0, 0, -r];
  const n = rings * 2;
  for (let i = 1; i < rings; i++) {
    const lat = -Math.PI / 2 + (i / rings) * Math.PI;
    for (let j = 0; j < n; j++) {
      const lon = (j / n) * 2 * Math.PI;
      positions.push(r * Math.cos(lat) * Math.cos(lon), r * Math.cos(lat) * Math.sin(lon), r * Math.sin(lat));
    }
  }
  positions.push(0, 0, r);
  const top = positions.length / 3 - 1;
  const at = (i: number, j: number) => 1 + (i - 1) * n + (j % n);
  const indices: number[] = [];
  for (let j = 0; j < n; j++) {
    indices.push(0, at(1, j + 1), at(1, j), top, at(rings - 1, j), at(rings - 1, j + 1));
    for (let i = 1; i < rings - 1; i++) {
      indices.push(at(i, j), at(i, j + 1), at(i + 1, j + 1), at(i, j), at(i + 1, j + 1), at(i + 1, j));
    }
  }
  return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
}

const close = (a: Vec3, b: Vec3) => a.forEach((v, i) => expect(v).toBeCloseTo(b[i], 3));

describe("resolveFaces", () => {
  const plate = box([0, 0, 0], [100, 40, 5]);

  it.each([
    ["top", 4000, [0, 0, 1], [50, 20, 5]],
    ["bottom", 4000, [0, 0, -1], [50, 20, 0]],
    ["left", 200, [-1, 0, 0], [0, 20, 2.5]],
    ["right", 200, [1, 0, 0], [100, 20, 2.5]],
    ["front", 500, [0, -1, 0], [50, 0, 2.5]],
    ["back", 500, [0, 1, 0], [50, 40, 2.5]],
  ] as const)("finds the %s side of a plate", (side, area, normal, center) => {
    const r = resolveFaces(plate, { side });
    expect(r.area).toBeCloseTo(area, 3);
    close(r.normal, [...normal]);
    close(r.center, [...center]);
  });

  it("takes the cap of a rounded side", () => {
    const r = resolveFaces(sphere(20, 24), { side: "bottom" });
    expect(r.normal[2]).toBeLessThan(-0.99);
    expect(r.center[2]).toBeLessThan(-19);
    expect(r.area).toBeLessThan(0.1 * 4 * Math.PI * 400);
  });

  it("selects only the clicked flat face", () => {
    const r = resolveFaces(lShape(), { point: [10, 5, 5] });
    close(r.normal, [0, 0, 1]);
    expect(r.positions.filter((_, i) => i % 3 === 2).every((z) => z === 5)).toBe(true);
  });

  it("selects a whole curved wall, but not the flat ends", () => {
    const r = resolveFaces(cylinder(10, 30, 32), { point: [10, 0, 15] });
    expect(r.area).toBeCloseTo(32 * 2 * 10 * Math.sin(Math.PI / 32) * 30, 1);
    close(r.normal, [0, 0, 0]);
  });

  it("selects the flat end of a cylinder on its own", () => {
    const r = resolveFaces(cylinder(10, 30, 32), { point: [2, 1, 30] });
    close(r.normal, [0, 0, 1]);
    expect(r.area).toBeLessThan(Math.PI * 100);
  });

  it("cuts a round patch out of a large face", () => {
    const r = resolveFaces(plate, { point: [90, 20, 5], radius: 4 });
    expect(r.area).toBeCloseTo(Math.PI * 16, 2);
    close(r.center, [90, 20, 5]);
  });

  it("does not turn a patch beside the face into the whole face", () => {
    expect(() => resolveFaces(plate, { point: [104, 20, 5], radius: 2 })).toThrow(/lies beside the face nearest to it, 4\.0 mm away/);
  });

  it("cuts the patch off at the edge of the face", () => {
    const r = resolveFaces(plate, { point: [100, 20, 5], radius: 4 });
    expect(r.area).toBeCloseTo((Math.PI * 16) / 2, 1);
  });

  it("keeps a patch on a curved wall from reaching the far side", () => {
    const r = resolveFaces(cylinder(10, 30, 48), { point: [10, 0, 15], radius: 3 });
    expect(r.area).toBeGreaterThan(Math.PI * 9 * 0.95);
    expect(r.area).toBeLessThan(Math.PI * 9 * 1.1);
    expect(r.normal[0]).toBeGreaterThan(0.95);
  });

  it("keeps a patch that is wider than a rod on the side that was picked", () => {
    const r = resolveFaces(cylinder(2, 30, 32), { point: [2, 0, 15], radius: 5 });
    // Half the way round and about 10 mm tall, not the whole barrel with a normal that points nowhere near +X.
    expect(r.area).toBeGreaterThan(0.85 * Math.PI * 2 * 10);
    expect(r.area).toBeLessThan(Math.PI * 2 * 10);
    expect(r.normal[0]).toBeGreaterThan(0.99);
    expect(Math.min(...r.positions.filter((_, i) => i % 3 === 0))).toBeGreaterThan(-1e-6);
  });

  it("cuts faces to a box: the last 10 mm of a shelf", () => {
    const r = resolveFaces(plate, { box: { min: [90, 0, 5], max: [100, 40, 5] } });
    expect(r.area).toBeCloseTo(400, 1);
    expect(r.center[0]).toBeCloseTo(95, 2);
    expect(r.center[1]).toBeCloseTo(20, 2);
    // Not even a sliver of the side walls: as a resting support it would hold the part sideways.
    expect(r.positions.filter((_, i) => i % 3 === 2).every((z) => z === 5)).toBe(true);
  });

  it("refuses a box that lost its face when the model grew", () => {
    const thicker = box([0, 0, 0], [100, 40, 8]);
    expect(() => resolveFaces(thicker, { box: { min: [90, 0, 5], max: [100, 40, 5] } })).toThrow(/only touches an edge of the model/);
    expect(resolveFaces(thicker, { box: { min: [90, 0, 5], max: [100, 40, 8] } }).area).toBeGreaterThan(400);
  });

  it("explains selections that miss the model", () => {
    expect(() => resolveFaces(plate, { point: [500, 0, 0] })).toThrow(/away from the model/);
    expect(() => resolveFaces(plate, { box: { min: [200, 0, 0], max: [210, 10, 10] } })).toThrow(/No surface inside the box/);
    expect(() => resolveFaces(plate, { box: { min: [10, 0, 0], max: [0, 10, 10] } })).toThrow(UserError);
  });
});
