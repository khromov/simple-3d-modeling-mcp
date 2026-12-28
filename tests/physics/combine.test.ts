import { describe, expect, it } from "vitest";
import { DEFAULT_PRINT } from "../../src/lab/materials.js";
import { massProperties, voxelize } from "../../src/lab/voxelize.js";
import { combineMass } from "../../src/physics/combine.js";
import { box } from "../helpers/meshes.js";

describe("combineMass", () => {
  it("makes two halves weigh, balance and turn like the whole", () => {
    const solid = { ...DEFAULT_PRINT, infill: 100 };
    const of = (from: [number, number, number], to: [number, number, number]) => massProperties(voxelize(box(from, to), solid, { maxCells: 8000 }), { density: 1.2 }, solid);
    const whole = of([0, 0, 0], [40, 20, 10]);
    const joined = combineMass([of([0, 0, 0], [15, 20, 10]), of([15, 0, 0], [40, 20, 10])]);
    expect(joined.mass).toBeCloseTo(whole.mass, 8);
    joined.center.forEach((v, k) => expect(v).toBeCloseTo(whole.center[k], 4));
    joined.inertia.forEach((v, k) => expect(v).toBeCloseTo(whole.inertia[k], 4));
  });

  it("gets the products of inertia right for parts that sit askew", () => {
    const point = (x: number, y: number, z: number) => ({ mass: 1, center: [x, y, z] as [number, number, number], inertia: [0, 0, 0, 0, 0, 0] as [number, number, number, number, number, number] });
    // Two points at ±(1, 2, 3) from the middle: I = Σ m (r² δ − r r).
    const { center, inertia } = combineMass([point(1, 2, 3), point(-1, -2, -3)]);
    expect(center).toEqual([0, 0, 0]);
    expect(inertia).toEqual([26, 20, 10, -4, -6, -12]);
  });
});
