import { describe, expect, it } from "vitest";
import type { Mesh } from "../../src/geometry/mesh.js";
import type { PrintSettings } from "../../src/lab/types.js";
import { massProperties, voxelize } from "../../src/lab/voxelize.js";
import { box, cylinder, merge } from "../helpers/meshes.js";

const SOLID: PrintSettings = { material: "pla", walls: 2, topBottomLayers: 5, infill: 100, lineWidth: 0.5, layerHeight: 0.2, up: "z" };
const DENSITY = { density: 1.25 }; // g/cm³
const G = 1e-6; // g/cm³ → kg/mm³

const sum = (values: Float32Array) => values.reduce((s, v) => s + v, 0);
const filledVolume = (g: ReturnType<typeof voxelize>) => sum(g.fill) * g.h[0] * g.h[1] * g.h[2];

describe("voxelize", () => {
  it("fits the grid to the bounding box and fills a box completely", () => {
    const grid = voxelize(box([5, -3, 2], [35, 17, 12]), SOLID, { maxCells: 2000 });
    expect(grid.origin).toEqual([5, -3, 2]);
    expect(grid.n.map((n, k) => n * grid.h[k])).toEqual([30, 20, 10].map((v) => expect.closeTo(v, 9)));
    expect(Math.min(...grid.fill)).toBeCloseTo(1, 5);
    expect(grid.fill.length).toBeGreaterThan(1200);
    expect(grid.fill.length).toBeLessThan(2800);
  });

  it("measures curved and slanted shapes through partly filled cells", () => {
    const mesh = cylinder(10, 20, 96);
    const exact = 0.5 * 96 * 100 * Math.sin((2 * Math.PI) / 96) * 20;
    expect(filledVolume(voxelize(mesh, SOLID, { maxCells: 3000 })) / exact).toBeCloseTo(1, 2);
  });

  it("counts overlapping solids once and handles inside-out meshes", () => {
    const overlapping = merge(box([0, 0, 0], [20, 10, 10]), box([10, 0, 0], [30, 10, 10]));
    expect(filledVolume(voxelize(overlapping, SOLID, { maxCells: 1000 }))).toBeCloseTo(3000, 1);
    const good = box([0, 0, 0], [20, 10, 10]);
    const flipped: Mesh = { positions: good.positions, indices: good.indices.slice().reverse() };
    expect(filledVolume(voxelize(flipped, SOLID, { maxCells: 1000 }))).toBeCloseTo(2000, 1);
  });

  it("keeps cavities empty", () => {
    const hole = box([5, 5, 5], [15, 15, 15]);
    const hollow = merge(box([0, 0, 0], [20, 20, 20]), { positions: hole.positions, indices: hole.indices.slice().reverse() });
    expect(filledVolume(voxelize(hollow, SOLID, { maxCells: 4000 }))).toBeCloseTo(7000, 0);
  });

  it("puts grid lines on inner faces when a similar cell size allows it", () => {
    // A step at 6.2 of 20 mm: no line of a 1 mm grid passes through it.
    const step = merge(box([0, 0, 0], [20, 20, 6.2]), box([0, 0, 6.2], [10, 20, 20]));
    for (const maxCells of [2000, 4000, 8000, 16_000]) {
      const at = 6.2 / voxelize(step, SOLID, { maxCells }).h[2];
      expect(Math.abs(at - Math.round(at))).toBeLessThan(0.15); // 0.25 on average if left to chance
    }
  });

  it("keeps a grid that is mostly empty space within its limit", () => {
    // Two small boxes far apart: the bounding box sets the cell size, and fitting the lines to the faces must not undo that.
    const far = merge(box([0, 0, 0], [10, 10, 10]), box([100, 100, 100], [110, 110, 110]));
    const { n, h } = voxelize(far, SOLID, { maxCells: 60_000 });
    expect(n[0] * n[1] * n[2]).toBeLessThanOrEqual(6_000_000);
    for (const at of [10, 100].map((v) => v / h[0])) expect(Math.abs(at - Math.round(at))).toBeLessThan(0.15);
  });

  it("separates walls, top and bottom from infill", () => {
    // 1 mm of wall (2 × 0.5) and 1 mm of top and bottom (5 × 0.2) around a 20 × 20 × 10 block.
    const block = box([0, 0, 0], [20, 20, 10]);
    const core = (18 * 18 * 8) / (20 * 20 * 10);
    for (const maxCells of [500, 4000]) {
      const grid = voxelize(block, { ...SOLID, infill: 20 }, { maxCells });
      expect(1 - sum(grid.shell) / grid.shell.length).toBeCloseTo(core, 2);
    }
    const sideways = voxelize(block, { ...SOLID, infill: 20, up: "x", topBottomLayers: 20 }, { maxCells: 4000 });
    expect(1 - sum(sideways.shell) / sideways.shell.length).toBeCloseTo((12 * 18 * 8) / 4000, 2);
  });

  it("measures walls at an angle square to the wall, not along the grid", () => {
    const s = Math.SQRT1_2;
    const mesh = box([0, 0, 0], [30, 30, 10]);
    const turned: Mesh = { ...mesh, positions: mesh.positions.map((_, i, p) => (i % 3 === 2 ? p[i] : i % 3 === 0 ? s * (p[i] - p[i + 1]) : s * (p[i - 1] + p[i]))) };
    const grid = voxelize(turned, { ...SOLID, infill: 20 }, { maxCells: 12_000 });
    const infill = grid.fill.reduce((v, f, c) => v + f * (1 - grid.shell[c]), 0) * grid.h[0] * grid.h[1] * grid.h[2];
    expect(infill / (28 * 28 * 8)).toBeCloseTo(1, 1);
  });

  it("reports walls that are thin for the grid", () => {
    const wall = merge(box([0, 0, 0], [40, 40, 10]), box([0, 0, 10], [1, 40, 60]));
    const grid = voxelize(wall, SOLID, { maxCells: 4000 });
    expect(grid.thinShare).toBeGreaterThan(0.3);
    expect(grid.thinnest).toBeCloseTo(1, 5);
    expect(voxelize(box([0, 0, 0], [20, 20, 20]), SOLID, { maxCells: 1000 }).thinShare).toBe(0);
  });

  it("describes the inside part of cut cells exactly, up to quadratic functions", () => {
    // One cell row, cut by an inner face at x = 13 (cells are 5 mm).
    const mesh = merge(box([0, 0, 0], [13, 5, 5]), box([13, 0, 0], [20, 2, 5]));
    const grid = voxelize(mesh, SOLID, { maxCells: 1, cuts: true });
    const { index, weights } = grid.cuts!;
    for (let c = 0; c < grid.fill.length; c++) {
      if (index[c] < 0) continue;
      const w = weights.subarray(index[c] * 27, index[c] * 27 + 27);
      expect(w.reduce((s, v) => s + v, 0)).toBeCloseTo(grid.fill[c], 5);
    }
    expect(index.some((v) => v >= 0)).toBe(true);
  });
});

describe("massProperties", () => {
  it("matches the formulas for a box", () => {
    const [a, b, c] = [30, 20, 10];
    const m = massProperties(voxelize(box([5, 0, -4], [5 + a, b, -4 + c]), SOLID, { maxCells: 2000 }), DENSITY, SOLID);
    const mass = a * b * c * 1.25 * G;
    expect(m.mass).toBeCloseTo(mass, 8);
    expect(m.center).toEqual([20, 10, 1].map((v) => expect.closeTo(v, 5)));
    const expected = [b * b + c * c, a * a + c * c, a * a + b * b].map((v) => (mass / 12) * v);
    m.inertia.slice(0, 3).forEach((v, i) => expect(v / expected[i]).toBeCloseTo(1, 5));
    m.inertia.slice(3).forEach((v) => expect(Math.abs(v)).toBeLessThan(1e-6 * mass * 900));
  });

  it("matches the formulas for an L-shape, products of inertia included", () => {
    // Two boxes: A 40 × 10 × 10 along X, B 10 × 10 × 30 standing on its end.
    const parts = [
      { min: [0, 0, 0], size: [40, 10, 10] },
      { min: [0, 0, 10], size: [10, 10, 30] },
    ];
    const mesh = merge(box([0, 0, 0], [40, 10, 10]), box([0, 0, 10], [10, 10, 40]));
    const m = massProperties(voxelize(mesh, SOLID, { maxCells: 4000 }), DENSITY, SOLID);
    const masses = parts.map((p) => p.size[0] * p.size[1] * p.size[2] * 1.25 * G);
    const total = masses[0] + masses[1];
    const centers = parts.map((p) => p.min.map((v, k) => v + p.size[k] / 2));
    const center = [0, 1, 2].map((k) => (masses[0] * centers[0][k] + masses[1] * centers[1][k]) / total);
    let xx = 0, yy = 0, xz = 0;
    parts.forEach((p, i) => {
      const d = centers[i].map((v, k) => v - center[k]);
      xx += masses[i] * ((p.size[1] ** 2 + p.size[2] ** 2) / 12 + d[1] ** 2 + d[2] ** 2);
      yy += masses[i] * ((p.size[0] ** 2 + p.size[2] ** 2) / 12 + d[0] ** 2 + d[2] ** 2);
      xz -= masses[i] * d[0] * d[2];
    });
    expect(m.mass / total).toBeCloseTo(1, 4);
    expect(m.center).toEqual(center.map((v) => expect.closeTo(v, 2)));
    expect(m.inertia[0] / xx).toBeCloseTo(1, 3);
    expect(m.inertia[1] / yy).toBeCloseTo(1, 3);
    expect(m.inertia[4] / xz).toBeCloseTo(1, 3);
  });

  it("weighs infill less than walls", () => {
    const print = { ...SOLID, infill: 20 };
    const m = massProperties(voxelize(box([0, 0, 0], [20, 20, 10]), print, { maxCells: 4000 }), DENSITY, print);
    const core = 18 * 18 * 8;
    expect(m.mass / ((4000 - core + 0.2 * core) * 1.25 * G)).toBeCloseTo(1, 2);
  });
});
