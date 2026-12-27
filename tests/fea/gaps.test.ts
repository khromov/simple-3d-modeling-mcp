import { describe, expect, it } from "vitest";
import { solveModel } from "../../src/fea/solver.js";
import { facingOutward, type Mesh } from "../../src/geometry/mesh.js";
import { resolveFaces } from "../../src/lab/faces.js";
import type { StressResult, Vec3 } from "../../src/lab/types.js";
import { box, merge } from "../helpers/meshes.js";
import { extrude } from "../physics/shapes.js";
import { model } from "./fixtures.js";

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
