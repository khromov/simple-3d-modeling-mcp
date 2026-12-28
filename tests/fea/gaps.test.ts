import { describe, expect, it } from "vitest";
import { openGaps, solveModel } from "../../src/fea/solver.js";
import { facingOutward, type Mesh } from "../../src/geometry/mesh.js";
import { resolveFaces } from "../../src/lab/faces.js";
import type { StressResult, Vec3 } from "../../src/lab/types.js";
import { box, merge } from "../helpers/meshes.js";
import { extrude } from "../physics/shapes.js";
import { E, model } from "./fixtures.js";

const balance = ({ summary: s }: StressResult) => Math.hypot(...s.applied.map((v, k) => v + s.reaction[k])) / Math.hypot(...s.applied);

describe("narrow gaps", () => {
  /** A ring of 4 mm around a 26 mm hole, cut open at +X (turned by `angle`), pulled apart across the cut. */
  function ring(gap: number, angle = 0) {
    const half = Math.asin(gap / 2 / 26), turn = (angle * Math.PI) / 180, steps = 60;
    const arc = (r: number, from: number, to: number) =>
      Array.from({ length: steps + 1 }, (_, i): [number, number] => { const a = turn + from + ((to - from) * i) / steps; return [r * Math.cos(a), r * Math.sin(a)]; });
    const mesh = extrude([...arc(30, half, 2 * Math.PI - half), ...arc(26, 2 * Math.PI - half, half)], 10);
    const at = (y: number): Vec3 => [-y * Math.sin(turn), y * Math.cos(turn), 10];
    return solveModel(mesh, model({
      maxCells: 5000,
      supports: [{ kind: "fixed", region: resolveFaces(mesh, { point: at(-28), radius: 2 }) }],
      loads: [{ region: resolveFaces(mesh, { point: at(28), radius: 2 }), force: at(20).map((v, k) => (k === 2 ? 0 : v)) as Vec3 }],
    })).summary;
  }

  it.each([0, 20, 45])("a slit narrower than a cell opens like a wide one, at %i° to the grid", (angle) => {
    const slit = ring(0.3, angle), wide = ring(4, angle);
    expect(Math.max(...slit.grid.cellSize)).toBeGreaterThan(1);
    expect(slit.maxDeflection.value / wide.maxDeflection.value).toBeCloseTo(1, 1);
    expect(slit.warnings.join("\n")).toMatch(/Gaps from 0\.\d+ mm are narrower than the cells/);
  });

  it("does not hold up a lid that floats above the part", () => {
    const mesh = merge(box([0, 0, 0], [60, 60, 30]), box([0, 0, 30.4], [60, 60, 40]));
    expect(() => solveModel(mesh, model({
      maxCells: 3000,
      supports: [{ kind: "fixed", region: resolveFaces(mesh, { side: "bottom" }) }],
      loads: [{ region: resolveFaces(mesh, { side: "top" }), force: [0, 0, 50] }],
    }))).toThrow(/not connected to any support/);
  });

  it("leaves a shallow groove alone", () => {
    const beam = (mesh: Mesh) => solveModel(mesh, model({
      maxCells: 4000,
      supports: [{ kind: "fixed", region: resolveFaces(mesh, { side: "left" }) }],
      loads: [{ region: resolveFaces(mesh, { side: "right" }), force: [0, 0, -5] }],
    })).summary;
    // 0.4 mm wide and 0.6 mm deep, as engraved text is.
    const groove = beam(extrude([[0, 0], [60, 0], [60, 6], [30.4, 6], [30.4, 5.4], [30, 5.4], [30, 6], [0, 6]], 15));
    const plain = beam(box([0, 0, 0], [60, 6, 15]));
    expect(groove.warnings.join("\n")).not.toMatch(/Gaps/);
    expect(groove.maxDeflection.value / plain.maxDeflection.value).toBeCloseTo(1, 1);
  });

  it.each([
    ["X", "front", "back", merge(box([0, 0, 0], [1.2, 20, 30]), box([0, 20.3, 0], [1.2, 40, 30]))],
    ["Y", "bottom", "top", merge(box([0, 0, 0], [30, 1.2, 20]), box([0, 0, 20.3], [30, 1.2, 40]))],
    ["Z", "left", "right", merge(box([0, 0, 0], [20, 30, 1.2]), box([20.3, 0, 0], [40, 30, 1.2]))],
  ] as const)("keeps two sheets apart that are one cell thick along %s", (_, held, pulled, mesh) => {
    expect(() => solveModel(mesh, model({
      maxCells: 600,
      supports: [{ kind: "fixed", region: resolveFaces(mesh, { side: held }) }],
      loads: [{ region: resolveFaces(mesh, { side: pulled }), force: [1, 1, 1] }],
    }))).toThrow(/not connected to any support/);
  });

  // From here on the gaps have more places than are checked one by one.
  it("tells a slit from the groove beside it", () => {
    // A groove 6 mm deep, and 20 mm further a slit of the same width that cuts the end off.
    const mesh = merge(extrude([[0, 0], [80, 0], [80, 10], [60.3, 10], [60.3, 4], [60, 4], [60, 10], [0, 10]], 100), box([80.3, 0, 0], [100, 10, 100]));
    expect(() => solveModel(mesh, model({
      maxCells: 100_000,
      supports: [{ kind: "fixed", region: resolveFaces(mesh, { side: "left" }) }],
      loads: [{ region: resolveFaces(mesh, { side: "right" }), force: [0, -5, 0] }],
    }))).toThrow(/not connected to any support/);
  });

  it("tells a loose strip from the strips beside it that are held", () => {
    // Strips 0.3 mm above a plate, 0.5 mm apart. Every other one is joined to the plate at its end.
    const strips = [box([0, 0, 0], [100, 40, 3])];
    for (let x = 0; x < 100; x += 10) strips.push(box([x, 0, 3.3], [x + 4.5, 40, 6]), box([x, 0, 3], [x + 4.5, 4, 3.3]), box([x + 5, 0, 3.3], [x + 9.5, 40, 6]));
    const mesh = merge(...strips);
    expect(() => solveModel(mesh, model({
      maxCells: 18_000,
      supports: [{ kind: "fixed", region: resolveFaces(mesh, { side: "bottom" }) }],
      loads: [{ region: resolveFaces(mesh, { box: { min: [5, 0, 6], max: [9.5, 40, 6] } }), force: [0, 0, -5] }],
    }))).toThrow(/not connected to any support/);
  });

  it("lets a lid that is joined along one edge swing at the other", () => {
    const mesh = merge(box([0, 0, 0], [59, 31, 3]), box([0, 0, 3.3], [59, 31, 6]), box([55, 0, 3], [59, 31, 3.3]));
    const { maxDeflection, warnings } = solveModel(mesh, model({
      maxCells: 9000,
      supports: [{ kind: "fixed", region: resolveFaces(mesh, { side: "bottom" }) }],
      loads: [{ region: resolveFaces(mesh, { box: { min: [0, 0, 6], max: [5, 31, 6] } }), force: [0, 0, 2] }],
    })).summary;
    // A plate of 31 × 2.7 mm held at 55 mm and lifted 52.5 mm from there. The gap counts as closed for its last few cells.
    const theory = (2 * 52.5 ** 2 * (3 * 55 - 52.5)) / (6 * E * ((31 * 2.7 ** 3) / 12));
    expect(maxDeflection.value).toBeGreaterThan(0.6 * theory);
    expect(maxDeflection.value).toBeLessThan(theory);
    expect(warnings.join("\n")).toMatch(/Gaps from 0\.30 mm/);
  });

  describe("with more places than are checked one by one", () => {
    /** Two slabs one cell thick, side by side along X, with a gap between them wherever `gapAt` says so. */
    function slabs(ny: number, nz: number, gapAt: (y: number, z: number) => boolean) {
      const below: number[] = [];
      for (let z = 0; z < nz; z++) for (let y = 0; y < ny; y++) if (gapAt(y, z)) below.push(2 * (y + ny * z));
      const count = below.length;
      const gaps = { below: Int32Array.from(below), above: Int32Array.from(below, (c) => c + 1), within: new Int32Array(count).fill(-1), width: new Float32Array(count).fill(0.3), clear: new Uint8Array(count).fill(1) };
      return { model: { n: [2, ny, nz] as [number, number, number], gaps }, count };
    }
    /** The heights (z) at which the gap between the slabs was opened, and how many places at each. */
    function openedAt(ny: number, faces: Set<number>): Map<number, number> {
      const rows = new Map<number, number>();
      for (const face of faces) {
        const z = Math.floor((face - (face % 3)) / 3 / 2 / ny);
        rows.set(z, (rows.get(z) ?? 0) + 1);
      }
      return rows;
    }

    it("opens a slit from the height where its sides no longer hold together, in every row", () => {
      // The slabs are joined in their two lowest rows. Just above, the plastic still connects the sides within a few cells.
      const open = (ny: number) => {
        const { model: slit, count } = slabs(ny, 100, (_, z) => z >= 2);
        const opened = { faces: new Set<number>(), cells: new Set<number>() };
        expect(openGaps(slit, () => true, opened)).toBeCloseTo(0.3, 5);
        return { count, rows: openedAt(ny, opened.faces) };
      };
      // With few places every one is checked: that is the answer.
      const few = open(10);
      expect(few.count).toBeLessThan(1500);
      const from = Math.min(...few.rows.keys());
      expect(from).toBeGreaterThan(2);
      expect([...few.rows.entries()].sort((a, b) => a[0] - b[0])).toEqual(Array.from({ length: 100 - from }, (_, k) => [from + k, 10]));
      // With many, most take the answer of a place beside them. The slit must open at the same height, all along.
      const many = open(101);
      expect(many.count).toBeGreaterThan(6 * 1500);
      expect([...many.rows.entries()].sort((a, b) => a[0] - b[0])).toEqual(Array.from({ length: 100 - from }, (_, k) => [from + k, 101]));
    });

    it("checks a limited number of places, however the gaps are broken up", () => {
      // 40 000 gaps of one place each, none beside another: no answer can be passed on.
      const { model: scattered, count } = slabs(400, 400, (y, z) => y % 2 === 0 && z % 2 === 0);
      let asked = 0;
      const usable = (cell: number) => {
        asked++;
        const y = Math.floor(cell / 2) % 400, z = Math.floor(cell / 800);
        return y % 2 === 0 && z % 2 === 0;
      };
      const opened = { faces: new Set<number>(), cells: new Set<number>() };
      openGaps(scattered, usable, opened);
      expect(count).toBe(40_000);
      // Two questions per place to tell whether it has plastic on both sides, then at most five per check:
      // 1500 samples and 6000 extra checks. Checking every place would take 200 000.
      expect(asked - 2 * count).toBeLessThanOrEqual(5 * 7500);
      // All of them are open, also those that went by the place before them.
      expect(opened.faces.size).toBe(count);
    });
  });

  it("keeps pieces apart that only touch along an edge", () => {
    const mesh = merge(box([0, 0, 0], [10, 10, 10]), box([10, 10, 0], [20, 20, 10]));
    const r = solveModel(mesh, model({
      maxCells: 200,
      supports: [
        { kind: "resting", region: resolveFaces(mesh, { box: { min: [0, 0, 0], max: [10, 10, 0] } }) },
        { kind: "fixed", region: resolveFaces(mesh, { box: { min: [10, 10, 0], max: [20, 20, 0] } }) },
      ],
      loads: [{ region: resolveFaces(mesh, { box: { min: [0, 0, 10], max: [10, 10, 10] } }), force: [2, 0, -10] }],
    }));
    expect(balance(r)).toBeLessThan(1e-3);
  });
});

describe("models listed inside out", () => {
  it("give the same result, and their sides can be selected", () => {
    const right = box([0, 0, 0], [60, 10, 5]);
    const wrong: Mesh = { positions: right.positions, indices: right.indices.slice().reverse() };
    expect(facingOutward(right)).toBe(right);
    const run = (mesh: Mesh) => solveModel(facingOutward(mesh), model({
      maxCells: 1500,
      supports: [{ kind: "fixed", region: resolveFaces(mesh, { side: "left" }) }],
      loads: [{ region: resolveFaces(mesh, { side: "top" }), force: [0, 0, -3] }],
    })).summary;
    expect(run(wrong).maxDeflection.value).toBeCloseTo(run(right).maxDeflection.value, 4);
    expect(run(wrong).peakAt).toBe(run(right).peakAt);
  });
});
