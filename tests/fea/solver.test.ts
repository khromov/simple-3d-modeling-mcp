import { describe, expect, it } from "vitest";
import { solveModel } from "../../src/fea/solver.js";
import { resolveFaces } from "../../src/lab/faces.js";
import type { StressResult, Vec3 } from "../../src/lab/types.js";
import { box, merge } from "../helpers/meshes.js";
import { E, G, ISOTROPIC, mapMesh, model, patch, plateWithHole, SOLID, turnY, valueAt } from "./fixtures.js";

/** Relative error; prints with FEA_REPORT=1, which is how the tolerances below were chosen. */
function error(name: string, value: number, theory: number): number {
  const e = value / theory - 1;
  if (process.env.FEA_REPORT) console.log(`${name}: ${value.toPrecision(5)} vs ${theory.toPrecision(5)} (${(e * 100).toFixed(2)}%)`);
  return Math.abs(e);
}

/** Tip deflection of a beam held at one end: bending plus shear. */
const cantilever = (force: number, length: number, width: number, height: number) =>
  (force * length ** 3) / (3 * E * ((width * height ** 3) / 12)) + (force * length) / ((5 / 6) * G * width * height);

const balance = ({ summary: s }: StressResult) => Math.hypot(...s.applied.map((v, k) => v + s.reaction[k])) / Math.hypot(...s.applied);

describe("against beam theory", () => {
  it("stretches a bar", () => {
    const r = solveModel(box([0, 0, 0], [100, 10, 10]), model({
      supports: [{ kind: "fixed", region: patch([0, 0, 0], [0, 0, 10], [0, 10, 0]) }],
      loads: [{ region: patch([100, 0, 0], [0, 10, 0], [0, 0, 10]), force: [200, 0, 0] }],
    }));
    expect(error("bar stretch", r.summary.maxDeflection.value, (200 * 100) / (E * 100))).toBeLessThan(0.01);
    expect(error("bar stress", valueAt(r.field, r.field.stress, [50, 5, 10]), 2)).toBeLessThan(0.001);
    expect(balance(r)).toBeLessThan(1e-4);
  });

  it.each([
    { name: "slender, two cells thick", size: [100, 20, 2], cells: 2500, bend: 0.03, root: 0.08, stress: 0.01 },
    { name: "usual", size: [100, 10, 5], cells: 5000, bend: 0.015, root: 0.05, stress: 0.005 },
    { name: "stubby", size: [30, 10, 10], cells: 5000, bend: 0.015, root: 0.05, stress: 0.01 },
  ])("bends a cantilever ($name)", ({ name, size: [l, w, h], cells, bend, root, stress }) => {
    const r = solveModel(box([0, 0, 0], [l, w, h]), model({
      maxCells: cells,
      supports: [{ kind: "fixed", region: patch([0, 0, 0], [0, 0, h], [0, w, 0]) }],
      loads: [{ region: patch([l, 0, 0], [0, w, 0], [0, 0, h]), force: [0, 0, -5] }],
    }));
    expect(error(`${name} deflection`, r.summary.maxDeflection.value, cantilever(5, l, w, h))).toBeLessThan(bend);
    expect(r.summary.maxDeflection.at[0]).toBeCloseTo(l, 1);
    // One thickness from the wall. Any closer, the clamped edge disturbs the stress; a wide, thin beam still notices it here.
    const x = Math.min(h, l / 3);
    expect(error(`${name} root stress`, valueAt(r.field, r.field.stress, [x, w / 2, h]), (5 * (l - x) * 6) / (w * h * h))).toBeLessThan(root);
    expect(error(`${name} middle stress`, valueAt(r.field, r.field.stress, [l / 2, w / 2, h]), (5 * (l / 2) * 6) / (w * h * h))).toBeLessThan(stress);
    expect(balance(r)).toBeLessThan(1e-3);
  });

  it("bends a beam whose thickness does not fit the grid", () => {
    // The knob at the tip makes the grid span 11.7 mm, unrelated to the 3.1 mm beam. It does not stiffen the beam.
    const t = 3.1;
    const r = solveModel(merge(box([0, 0, 0], [100, 10, t]), box([97, 0, t], [100, 10, 11.7])), model({
      maxCells: 6000,
      supports: [{ kind: "fixed", region: patch([0, 0, 0], [0, 0, t], [0, 10, 0]) }],
      loads: [{ region: patch([100, 0, 0], [0, 10, 0], [0, 0, t]), force: [0, 0, -1] }],
    }));
    const h = r.summary.grid.cellSize[2];
    if (process.env.FEA_REPORT) console.log(`cells through the beam: ${t / h}`);
    expect(error("odd thickness deflection", r.summary.maxDeflection.value, cantilever(1, 100, 10, t))).toBeLessThan(0.03);
    expect(error("odd thickness stress", valueAt(r.field, r.field.stress, [50, 5, 0]), (50 * 6) / (10 * t * t))).toBeLessThan(0.03);
  });

  it.each([{ degrees: 10, bend: 0.02, stress: 0.03 }, { degrees: 45, bend: 0.05, stress: 0.17 }])("bends a beam at $degrees° to the grid", ({ degrees, bend, stress }) => {
    const turn = turnY(degrees), h = 5;
    const turned = (region: ReturnType<typeof patch>) => {
      const positions: number[] = [];
      for (let i = 0; i < region.positions.length; i += 3) positions.push(...turn(region.positions.slice(i, i + 3) as Vec3));
      return { ...region, positions, center: turn(region.center), normal: turn(region.normal) };
    };
    const r = solveModel(mapMesh(box([0, 0, 0], [100, 10, h]), turn), model({
      maxCells: 12_000,
      supports: [{ kind: "fixed", region: turned(patch([0, 0, 0], [0, 0, h], [0, 10, 0])) }],
      loads: [{ region: turned(patch([100, 0, 0], [0, 10, 0], [0, 0, h])), force: turn([0, 0, -1]) }],
    }));
    expect(error(`${degrees}° deflection`, r.summary.maxDeflection.value, cantilever(1, 100, 10, h))).toBeLessThan(bend);
    expect(error(`${degrees}° stress`, valueAt(r.field, r.field.stress, turn([50, 5, h])), (50 * 6) / (10 * h * h))).toBeLessThan(stress);
  });

  it("lets a beam lift off wide resting supports, so it bends as if resting on their edges", () => {
    const [w, h, f] = [12, 6, 10], inertia = (w * h ** 3) / 12, span = 100;
    const r = solveModel(box([0, 0, 0], [120, w, h]), model({
      supports: [{ kind: "resting", region: patch([0, 0, 0], [0, w, 0], [10, 0, 0]) }, { kind: "resting", region: patch([110, 0, 0], [0, w, 0], [10, 0, 0]) }],
      loads: [{ region: patch([59, 0, h], [2, 0, 0], [0, w, 0]), force: [0, 0, -f] }],
    }));
    const theory = (f * span ** 3) / (48 * E * inertia) + (f * span) / (4 * (5 / 6) * G * w * h);
    expect(error("resting deflection", r.summary.maxDeflection.value, theory)).toBeLessThan(0.03);
    expect(error("resting stress", valueAt(r.field, r.field.stress, [40, w / 2, 0]), ((f / 2) * 30 * (h / 2)) / inertia)).toBeLessThan(0.03);
    expect(balance(r)).toBeLessThan(1e-3);
    expect(r.summary.warnings.join()).not.toMatch(/sliding|settle/);
    // Clamped ends would bend a quarter as much.
    const clamped = solveModel(box([0, 0, 0], [120, w, h]), model({
      supports: [{ kind: "fixed", region: patch([0, 0, 0], [0, w, 0], [10, 0, 0]) }, { kind: "fixed", region: patch([110, 0, 0], [0, w, 0], [10, 0, 0]) }],
      loads: [{ region: patch([59, 0, h], [2, 0, 0], [0, w, 0]), force: [0, 0, -f] }],
    }));
    expect(clamped.summary.maxDeflection.value).toBeLessThan(0.4 * theory);
  });

  it("settles when the part lifts off a resting support completely", () => {
    // Held at the left end, lying on something near the right end and pulled up there: the same as held alone.
    const beam = box([0, 0, 0], [100, 20, 10]);
    const held = { kind: "fixed" as const, region: patch([0, 0, 0], [0, 0, 10], [0, 20, 0]) };
    const lying = { kind: "resting" as const, region: patch([80, 0, 0], [0, 20, 0], [20, 0, 0]) };
    const run = (supports: (typeof held | typeof lying)[]) =>
      solveModel(beam, model({ maxCells: 1000, supports, loads: [{ region: patch([100, 0, 0], [0, 20, 0], [0, 0, 10]), force: [0, 0, 10] }] })).summary;
    const alone = run([held]), both = run([held, lying]);
    expect(both.maxDeflection.value).toBeCloseTo(alone.maxDeflection.value, 5);
    expect(both.grid.residual).toBeLessThan(1e-4);
    expect(both.warnings).toEqual(alone.warnings);
  });

  it("sags under its own weight", () => {
    const [l, w, h] = [150, 20, 4], line = 1.2e-6 * 9.80665 * w * h; // N/mm
    const r = solveModel(box([0, 0, 0], [l, w, h]), model({ ownWeight: true, supports: [{ kind: "fixed", region: patch([0, 0, 0], [0, 0, h], [0, w, 0]) }] }));
    const theory = (line * l ** 4) / (8 * E * ((w * h ** 3) / 12)) + (line * l * l) / (2 * (5 / 6) * G * w * h);
    expect(error("own weight", r.summary.maxDeflection.value, theory)).toBeLessThan(0.03);
    expect(r.summary.weight).toBeCloseTo(l * w * h * 1.2e-3, 3);
    expect(r.summary.applied[2]).toBeCloseTo(-line * l, 6);
  });

  it("twists a square bar", () => {
    const [l, a, torque] = [80, 10, 100];
    const r = solveModel(box([0, 0, 0], [l, a, a]), model({
      supports: [{ kind: "fixed", region: patch([0, 0, 0], [0, 0, a], [0, a, 0]) }],
      loads: [
        { region: patch([l, 0, 0], [0, 1, 0], [0, 0, a]), force: [0, 0, -torque / 9] },
        { region: patch([l, 9, 0], [0, 1, 0], [0, 0, a]), force: [0, 0, torque / 9] },
      ],
    }));
    const rise = r.field.displacement.filter((_, i) => i % 3 === 2);
    const twist = (x: number) => valueAt(r.field, rise, [x, a, a / 2]) / (a / 2);
    const between = (x: number) => (torque * x) / (0.1406 * G * a ** 4);
    // Vertices need not lie at exactly 20 and 60 mm; the twist grows evenly, so use their real distance.
    expect(error("torsion", (twist(60) - twist(20)) / 40, between(1))).toBeLessThan(0.04);
    expect(error("torsion stress", valueAt(r.field, r.field.stress, [40, a, a / 2]), (Math.sqrt(3) * torque) / (0.208 * a ** 3))).toBeLessThan(0.05);
  });

  it("finds the stress peak at a hole", () => {
    // Peterson: 3.14 times the stress far away, for a hole a fifth of the plate's width.
    const [l, w, t] = [60, 20, 3];
    const r = solveModel(plateWithHole(l, w, t, 2), model({
      maxCells: 20_000,
      supports: [{ kind: "fixed", region: patch([0, 0, 0], [0, 0, t], [0, w, 0]) }],
      loads: [{ region: patch([l, 0, 0], [0, w, 0], [0, 0, t]), force: [w * t, 0, 0] }],
    }));
    expect(error("hole", valueAt(r.field, r.field.stress, [l / 2, w / 2 + 2, t / 2]), 3.14)).toBeLessThan(0.15);
    expect(r.summary.peakAt).toBe("open surface");
    expect(r.summary.maxStress.at[0]).toBeCloseTo(l / 2, 0);
  });
});

describe("printed parts", () => {
  const pull = (up: "x" | "y" | "z", force = 100) =>
    solveModel(box([0, 0, 0], [40, 10, 10]), model({
      maxCells: 2000,
      material: { ...ISOTROPIC, strengthAcross: 20 },
      print: { ...SOLID, up },
      supports: [{ kind: "fixed", region: patch([0, 0, 0], [0, 0, 10], [0, 10, 0]) }],
      loads: [{ region: patch([40, 0, 0], [0, 10, 0], [0, 0, 10]), force: [force, 0, 0] }],
    }));

  it("breaks between layers when pulled apart, but not when pressed together", () => {
    const along = pull("z"), across = pull("x"), pressed = pull("x", -100);
    const middle = (r: StressResult) => valueAt(r.field, r.field.usage, [20, 5, 10]);
    expect(middle(along)).toBeCloseTo(1 / 50, 3);
    expect(middle(across)).toBeCloseTo(1 / 20, 3);
    expect(middle(pressed)).toBeCloseTo(1 / 50, 3);
    expect(across.summary.weakestIn).toBe("layer bond");
    expect(across.summary.safetyFactor.value).toBeLessThan(0.6 * along.summary.safetyFactor.value);
  });

  it("stretches more across layers", () => {
    const material = { ...ISOTROPIC, modulusAcross: E / 2 };
    const stretch = (up: "x" | "z") => solveModel(box([0, 0, 0], [40, 10, 10]), model({
      maxCells: 2000, material, print: { ...SOLID, up },
      supports: [{ kind: "fixed", region: patch([0, 0, 0], [0, 0, 10], [0, 10, 0]) }],
      loads: [{ region: patch([40, 0, 0], [0, 10, 0], [0, 0, 10]), force: [100, 0, 0] }],
    })).summary.maxDeflection.value;
    expect(stretch("x") / stretch("z")).toBeGreaterThan(1.9);
  });

  it("bends a sparse print like a sandwich: stiff skins around a soft core", () => {
    const [l, w, h] = [100, 20, 10], soft = 0.05;
    // Walls 1.5 mm, top and bottom 1 mm.
    const r = solveModel(box([0, 0, 0], [l, w, h]), model({
      maxCells: 20_000, infillStiffness: soft, print: { ...SOLID, infill: 15, lineWidth: 0.5, topBottomLayers: 5 },
      supports: [{ kind: "fixed", region: patch([0, 0, 0], [0, 0, h], [0, w, 0]) }],
      loads: [{ region: patch([l, 0, 0], [0, w, 0], [0, 0, h]), force: [0, 0, -5] }],
    }));
    const inertia = (w * h ** 3) / 12 - ((1 - soft) * ((w - 3) * (h - 2) ** 3)) / 12;
    const web = 3 * h + soft * (w - 3) * h; // the walls carry the shear
    const theory = (5 * l ** 3) / (3 * E * inertia) + (5 * l) / ((5 / 6) * G * web);
    expect(error("sandwich", r.summary.maxDeflection.value, theory)).toBeLessThan(0.04);
  });

  it("sags further over time, by the material's creep law", () => {
    const { sag, maxDeflection } = pull("z").summary;
    expect(sag.map((s) => s.hours)).toEqual([0, 24, 168, 720, 8760, 43800]);
    expect(sag[0].deflection).toBe(maxDeflection.value);
    expect(sag[4].deflection / sag[0].deflection).toBeCloseTo(1 + 0.1 * 8760 ** 0.3, 6);
  });
});

describe("weak spots", () => {
  /** L-bracket, 5 mm walls, one outline: its inner corner is perfectly sharp. */
  function bracket() {
    const outline = [[0, 0], [60, 0], [60, 5], [5, 5], [5, 50], [0, 50]];
    const positions = [0, 20].flatMap((y) => outline.flatMap(([x, z]) => [x, y, z]));
    const indices: number[] = [];
    for (const [a, b, c] of [[0, 1, 2], [0, 2, 3], [0, 3, 4], [0, 4, 5]]) indices.push(a, b, c, a + 6, c + 6, b + 6);
    for (let i = 0; i < 6; i++) indices.push(i, i + 6, ((i + 1) % 6) + 6, i, ((i + 1) % 6) + 6, (i + 1) % 6);
    return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
  }

  it("tells a grid-dependent corner from the rest of the part", () => {
    const run = (maxCells: number) => solveModel(bracket(), model({
      maxCells,
      supports: [{ kind: "fixed", region: patch([0, 0, 20], [0, 0, 30], [0, 20, 0]) }],
      loads: [{ region: patch([50, 0, 5], [10, 0, 0], [0, 20, 0]), force: [0, 0, -20] }],
    })).summary;
    const rough = run(8000), better = run(25_000);
    expect(better.peakAt).toBe("inner corner");
    expect(better.warnings.join()).toMatch(/sharp inner corner/);
    // The corner gets worse with every finer grid; the rest of the part does not.
    expect(better.safetyFactor.value).toBeLessThan(0.93 * rough.safetyFactor.value);
    expect(error("elsewhere, 8k to 25k cells", better.safetyElsewhere.value, rough.safetyElsewhere.value)).toBeLessThan(0.03);
    expect(better.safetyElsewhere.value).toBeGreaterThan(1.2 * better.safetyFactor.value);
  });

  it("stays finite when almost nothing is loaded", () => {
    const { safetyFactor, safetyElsewhere } = solveModel(box([0, 0, 0], [20, 10, 10]), model({
      maxCells: 500,
      supports: [{ kind: "fixed", region: patch([0, 0, 0], [0, 0, 10], [0, 10, 0]) }],
      loads: [{ region: patch([20, 0, 0], [0, 10, 0], [0, 0, 10]), force: [1e-6, 0, 0] }],
    })).summary;
    expect(safetyFactor.value).toBe(1000);
    expect(safetyElsewhere.value).toBe(1000);
  });
});

describe("setups that need attention", () => {
  const block = box([0, 0, 0], [40, 20, 10]);
  const bottom = (x: number, width: number) => ({ kind: "resting" as const, region: patch([x, 0, 0], [0, 20, 0], [width, 0, 0]) });
  const push = (force: Vec3) => ({ region: patch([30, 0, 10], [10, 0, 0], [0, 20, 0]), force });

  it("asks for supports and loads", () => {
    expect(() => solveModel(block, model({ loads: [push([0, 0, -1])] }))).toThrow(/Add at least one support/);
    expect(() => solveModel(block, model({ supports: [bottom(0, 40)] }))).toThrow(/add a load/);
  });

  it("refuses a part that would tip over", () => {
    // Rests on its first 10 mm and is pushed down at the far end.
    expect(() => solveModel(block, model({ maxCells: 1000, supports: [bottom(0, 10)], loads: [push([0, 0, -5])] }))).toThrow(/tip over or lift off/);
    // Nothing holds it down at all.
    expect(() => solveModel(block, model({ maxCells: 1000, supports: [bottom(0, 40)], loads: [push([0, 0, 5])] }))).toThrow(/tip over or lift off/);
  });

  it("balances a sideways push with friction, and says so", () => {
    const held = solveModel(block, model({ maxCells: 1000, supports: [bottom(0, 40)], loads: [push([0.5, 0, -5])] }));
    expect(held.summary.warnings.join()).toMatch(/Only friction \(0\.50 N\)/);
    expect(balance(held)).toBeLessThan(1e-3);
    expect(held.summary.maxDeflection.value).toBeLessThan(0.01);
    const slides = solveModel(block, model({ maxCells: 1000, supports: [bottom(0, 40)], loads: [push([-4, 0, -5])] }));
    expect(slides.summary.warnings.join()).toMatch(/would slide/);
  });

  it("leaves out loose pieces, and refuses loads on them", () => {
    const loose = merge(block, box([60, 0, 0], [80, 20, 10]));
    const fixed = { kind: "fixed" as const, region: patch([0, 0, 0], [0, 0, 10], [0, 20, 0]) };
    const r = solveModel(loose, model({ maxCells: 2000, supports: [fixed], loads: [push([0, 0, -5])] }));
    expect(r.summary.warnings.join()).toMatch(/33% of the model is not connected/);
    expect(valueAt(r.field, r.field.stress, [70, 10, 10])).toBe(0);
    expect(() => solveModel(loose, model({ maxCells: 2000, supports: [fixed], loads: [{ region: patch([60, 0, 10], [20, 0, 0], [0, 20, 0]), force: [0, 0, -5] }] }))).toThrow(/not connected to any support/);
  });

  it("says so when a load is on a face that the print leaves open", () => {
    // Walls only: no top, no bottom, nothing inside. A finer grid would not put plastic under the load.
    const open = { print: { ...SOLID, walls: 1, topBottomLayers: 0, infill: 0 }, infillStiffness: 0, maxCells: 2000 };
    const fixed = { kind: "fixed" as const, region: patch([0, 0, 0], [0, 0, 10], [0, 20, 0]) };
    expect(() => solveModel(block, model({ ...open, supports: [fixed], loads: [{ region: patch([0, 0, 10], [40, 0, 0], [0, 20, 0]), force: [0, 0, -5] }] })))
      .toThrow(/face that the print leaves open: with 0 top\/bottom layers and 0% infill/);
    // On the wall it is carried.
    const onWall = solveModel(block, model({ ...open, supports: [fixed], loads: [{ region: patch([40, 0, 0], [0, 20, 0], [0, 0, 10]), force: [0, 0, -5] }] }));
    expect(balance(onWall)).toBeLessThan(1e-3);
  });

  it("puts small patches exactly where they are, also inside one cell", () => {
    // A 1 mm patch on 2.5 mm cells: the bending moment follows from its true position.
    const at = 33.3;
    const r = solveModel(block, model({
      maxCells: 500,
      supports: [{ kind: "fixed", region: patch([0, 0, 0], [0, 0, 10], [0, 20, 0]) }],
      loads: [{ region: patch([at, 9.5, 10], [1, 0, 0], [0, 1, 0]), force: [0, 0, -10] }],
    }));
    expect(r.summary.grid.cellSize[0]).toBeGreaterThan(2);
    expect(balance(r)).toBeLessThan(1e-3);
    expect(error("moment from a small patch", valueAt(r.field, r.field.stress, [15, 10, 0]), (10 * (at + 0.5 - 15) * 6) / (20 * 100))).toBeLessThan(0.03);
  });

  it("does not let flat resting boxes hold the part sideways", () => {
    const shelf = box([0, 0, 0], [100, 40, 6]);
    const strip = (from: number, to: number) => ({ kind: "resting" as const, region: resolveFaces(shelf, { box: { min: [from, 0, 0], max: [to, 40, 0] } }) });
    const { warnings } = solveModel(shelf, model({
      maxCells: 2000,
      supports: [strip(0, 10), strip(90, 100)],
      loads: [
        { region: resolveFaces(shelf, { side: "top" }), force: [0, 0, -5] },
        { region: resolveFaces(shelf, { side: "left" }), force: [10, 0, 0] },
      ],
    })).summary;
    expect(warnings.join("\n")).toMatch(/it would slide/);
  });

  it("warns when the skins of a sparse print are thinner than the cells", () => {
    const run = (infill: number, maxCells: number) => solveModel(box([0, 0, 0], [80, 40, 6]), model({
      maxCells, print: { ...SOLID, infill }, infillStiffness: infill / 100,
      supports: [{ kind: "fixed", region: patch([0, 0, 0], [0, 0, 6], [0, 40, 0]) }],
      loads: [{ region: patch([80, 0, 0], [0, 40, 0], [0, 0, 6]), force: [0, 0, -5] }],
    })).summary.warnings.join("\n");
    expect(run(15, 1500)).toMatch(/too flexible/);
    expect(run(100, 1500)).not.toMatch(/too flexible/);
    expect(run(15, 12_000)).not.toMatch(/too flexible/);
  });

  it("warns about heat, high stress and large movement", () => {
    const run = (force: number, temperature: number) => solveModel(box([0, 0, 0], [100, 10, 3]), model({
      maxCells: 1500, temperature,
      supports: [{ kind: "fixed", region: patch([0, 0, 0], [0, 0, 3], [0, 10, 0]) }],
      loads: [{ region: patch([100, 0, 0], [0, 10, 0], [0, 0, 3]), force: [0, 0, -force] }],
    })).summary.warnings.join("\n");
    const calm = run(0.1, 23);
    expect(calm).not.toMatch(/softens|strength of|tenth/);
    expect(run(0.1, 70)).toMatch(/softens \(80 °C\)/);
    expect(run(0.1, 40)).toMatch(/measured at about 23 °C[\s\S]*softer and weaker/);
    expect(run(8, 23)).toMatch(/over 50% of the strength[\s\S]*over a tenth of its length/);
  });
});
