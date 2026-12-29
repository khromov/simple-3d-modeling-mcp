import { beforeEach, describe, expect, it } from "vitest";
import { UserError } from "../../src/errors.js";
import { bendScale, BREAKS_COLOR, loadColor, loadScale } from "../../src/lab/colors.js";
import { Lab, type LabMessage } from "../../src/lab/lab.js";
import { fieldMesh, renderStressPng } from "../../src/lab/picture.js";
import { describeResult, describeSetup, verdict } from "../../src/lab/report.js";
import { changePrint, defaultSetup, parseWith, selectorSchema, setupSchema } from "../../src/lab/setup.js";
import type { Vec3 } from "../../src/lab/types.js";
import { decodePng } from "../../src/rendering/png.js";
import { parseView } from "../../src/rendering/camera.js";
import { box } from "../helpers/meshes.js";
import { fakeResult, ManualRunner } from "../helpers/stress.js";

const model = (version: number, is2D = false) => ({ version, is2D, mesh: box([0, 0, 0], [10, 10, 10]) });

describe("Lab", () => {
  let runner: ManualRunner;
  let lab: Lab;
  let sent: LabMessage[];

  beforeEach(() => {
    runner = new ManualRunner();
    lab = new Lab(runner);
    sent = [];
    lab.onMessage = (m) => sent.push(m);
  });

  it("starts from the defaults and passes edits on to newer versions only", () => {
    expect(lab.setup(1)).toEqual(defaultSetup());
    expect(lab.hasEditedSetup).toBe(false);
    const edited = { ...defaultSetup(), temperature: 40 };
    lab.setSetup(2, edited);
    expect(lab.setup(3).temperature).toBe(40);
    expect(lab.setup(1).temperature).toBe(23);
    expect(sent).toEqual([{ type: "stress-setup", version: 2, setup: edited }]);
  });

  it("tells what a version has without giving it a setup", () => {
    lab.setSetup(2, { ...defaultSetup(), temperature: 40 });
    expect(lab.existingSetup(1)).toBeUndefined();
    expect(lab.existingSetup(2)?.temperature).toBe(40);
    lab.setSetup(2, { ...defaultSetup(), temperature: 50 });
    expect(lab.setup(1).temperature).toBe(50); // looking at it before did not pin the 40
    // What was filled in to be shown is not a setup that someone made for it, until it is tested as it is.
    expect(lab.existingSetup(1)).toBeUndefined();
    lab.setSetup(1, structuredClone(lab.setup(1)));
    expect(lab.existingSetup(1)).toBeUndefined();
    void lab.run(model(1)).catch(() => {});
    expect(lab.existingSetup(1)?.temperature).toBe(50);
  });

  it("does not take a setup that is saved unchanged for the last one edited", () => {
    lab.setSetup(1, { ...defaultSetup(), temperature: 25 });
    lab.setSetup(2, { ...defaultSetup(), temperature: 40 });
    lab.setSetup(1, structuredClone(lab.setup(1)));
    expect(lab.setup(3).temperature).toBe(40);
    // Nor does running the defaults count as having set something up.
    const untouched = new Lab(runner);
    untouched.setSetup(1, structuredClone(untouched.setup(1)));
    expect(untouched.hasEditedSetup).toBe(false);
  });

  it("reports progress and the result", async () => {
    const run = lab.run(model(1));
    runner.runs[0].progress(0.5);
    runner.runs[0].progress(0.505); // too small a step to be worth a message
    runner.runs[0].finish();
    await run;
    expect(sent.map((m) => (m.type === "stress-status" ? m.status.state : m.type))).toEqual(["running", "running", "done"]);
    expect(lab.result(1)?.summary.weight).toBe(12.3);
  });

  it("drops a result when the setup changes, but not when it is saved unchanged", async () => {
    const run = lab.run(model(1));
    runner.runs[0].finish();
    await run;
    lab.setSetup(1, structuredClone(lab.setup(1)));
    expect(lab.status(1).state).toBe("done");
    lab.setSetup(1, { ...lab.setup(1), ownWeight: false });
    expect(lab.status(1).state).toBe("idle");
    expect(lab.result(1)).toBeUndefined();
  });

  it("lets a newer run replace an older one", async () => {
    const first = lab.run(model(1));
    const second = lab.run(model(1));
    await expect(first).rejects.toThrow();
    expect(runner.runs[0].signal?.aborted).toBe(true);
    runner.runs[1].finish();
    await second;
    expect(lab.status(1).state).toBe("done");
  });

  it("says that the setup changed when an edit ends a run", async () => {
    const run = lab.run(model(1));
    const { signal } = runner.runs[0];
    lab.setSetup(1, { ...lab.setup(1), temperature: 30 });
    await expect(run).rejects.toThrow();
    expect((signal!.reason as Error).message).toMatch(/setup was changed in the viewer/);
  });

  it("keeps the solver's explanation when a run fails", async () => {
    const run = lab.run(model(1));
    runner.runs[0].fail(new UserError("Nothing holds the part."));
    await expect(run).rejects.toThrow("Nothing holds the part.");
    expect(lab.status(1)).toEqual({ state: "failed", message: "Nothing holds the part." });
  });

  it("checks that a setup fits the model and loads it", () => {
    const pull = { at: { side: "top" as const }, force: [0, 0, 5] as Vec3 };
    expect(() => lab.check(model(1), { ...defaultSetup(), loads: [pull] })).not.toThrow();
    expect(() => lab.check(model(1), { ...defaultSetup(), loads: [{ ...pull, at: { point: [0, 0, 900] } }] })).toThrow(/away from the model/);
    // A load of zero and no weight: the solver would refuse it, after it had replaced the setup on screen.
    expect(() => lab.check(model(1), { ...defaultSetup(), ownWeight: false, loads: [{ ...pull, force: [0, 0, 0] }] })).toThrow(/every load is zero/);
    expect(() => lab.check(model(1), { ...defaultSetup(), ownWeight: true, loads: [{ ...pull, force: [0, 0, 0] }] })).not.toThrow();
  });

  it("refuses 2D designs", async () => {
    await expect(lab.run(model(1, true))).rejects.toThrow(/2D design/);
  });

  it("keeps only the latest results", async () => {
    for (let v = 1; v <= 10; v++) {
      const run = lab.run(model(v));
      runner.runs.at(-1)!.finish();
      await run;
    }
    expect(lab.result(2)).toBeUndefined();
    expect([1, 2, 3].map((v) => lab.resultDropped(v))).toEqual([true, true, false]);
    lab.setSetup(2, { ...lab.setup(2), ownWeight: !lab.setup(2).ownWeight });
    expect(lab.resultDropped(2)).toBe(false); // this setup was not tested
    expect(lab.status(2).state).toBe("idle");
    expect(lab.result(3)).toBeDefined();
    expect(lab.result(10)).toBeDefined();
  });
});

describe("setup validation", () => {
  it("accepts the default setup and names the field that is wrong", () => {
    expect(parseWith(setupSchema, defaultSetup())).toEqual(defaultSetup());
    expect(() => parseWith(setupSchema, { ...defaultSetup(), temperature: 9000 })).toThrow(/^temperature: /);
    expect(() => parseWith(setupSchema, null)).toThrow(UserError);
  });

  it("rejects a selector that mixes two kinds", () => {
    expect(() => parseWith(selectorSchema, { side: "top", point: [0, 0, 0] })).toThrow(UserError);
  });

  it("keeps the print settings that a change leaves out, custom numbers too", () => {
    const petg = changePrint(defaultSetup().print, { material: "petg", custom: { strength: 45, modulus: 1900 } });
    expect(petg).toMatchObject({ material: "petg", infill: 15, custom: { strength: 45, modulus: 1900 } });
    // More numbers for the same plastic, whether it is named again or not.
    expect(changePrint(petg, { custom: { density: 1.3 } }).custom).toEqual({ strength: 45, modulus: 1900, density: 1.3 });
    expect(changePrint(petg, { material: "petg", infill: 40 })).toMatchObject({ infill: 40, custom: { strength: 45, modulus: 1900 } });
    expect(changePrint(petg, { material: "petg", custom: { strength: 50 } }).custom).toEqual({ strength: 50, modulus: 1900 });
    // They go with an empty set, and with another plastic: its numbers are not the old one's.
    expect(changePrint(petg, { custom: {} })).not.toHaveProperty("custom");
    expect(changePrint(petg, { material: "pla" })).not.toHaveProperty("custom");
    expect(changePrint(petg, { material: "pla", custom: { density: 1.2 } }).custom).toEqual({ density: 1.2 });
    // "custom" is made of the caller's own numbers, so it takes them along.
    expect(changePrint(petg, { material: "custom" }).custom).toEqual({ strength: 45, modulus: 1900 });
  });
});

describe("result picture and text", () => {
  it("scales colours to a round share of the strength and marks failure", () => {
    expect(loadScale(0.03)).toBe(0.05);
    expect(loadScale(0.3)).toBe(0.5);
    expect(loadScale(7)).toBe(1);
    expect(loadColor(1.2, 1)).toEqual(BREAKS_COLOR);
    expect(loadColor(0, 1)).not.toEqual(loadColor(0.1, 1));
  });

  it("exaggerates small bends by a round number and leaves large ones alone", () => {
    expect(bendScale(0.01, 100)).toBe(500);
    expect(bendScale(20, 100)).toBe(1);
    expect(bendScale(0, 100)).toBe(1);
  });

  it("moves the display mesh by the exaggerated deflection", () => {
    const mesh = fieldMesh(fakeResult().field, 10, 0.5);
    expect(mesh.positions[5]).toBeCloseTo(-4.2, 5);
    expect(mesh.colors).toHaveLength(8);
  });

  it("draws a PNG of the requested size", () => {
    const { png } = renderStressPng(fakeResult(), { camera: parseView(undefined), projection: "perspective", width: 640, height: 480 });
    expect(decodePng(png)).toMatchObject({ width: 640, height: 480 });
  });

  it("does not condemn a part for one spot in a sharp corner", () => {
    const { summary } = fakeResult({ safetyFactor: { value: 0.8, at: [5, 0, 4] }, peakAt: "inner corner", safetyElsewhere: { value: 3.2, at: [0, 0, 0] } });
    const text = describeResult(defaultSetup(), summary, 1);
    expect(text).toMatch(/^Weak spot: A sharp inner corner, at \[5, 0, 4\], holds roughly 0\.8× this load, so it may crack there\./);
    expect(text).toContain("The rest of the part holds 3.2×. Round that corner with a fillet.");
    expect(describeResult(defaultSetup(), { ...summary, safetyElsewhere: { value: 1.5, at: [0, 0, 0] } }, 1)).toContain("holds 1.5×, which is little margin for a printed part.");
    // It may crack there, so no promise about the years to come either. Above 1 there is a forecast.
    expect(verdict(summary)).toMatchObject({ level: "warn", noForecast: expect.stringContaining("may not hold") });
    expect(verdict({ ...summary, safetyFactor: { value: 1.2, at: [5, 0, 4] } }).noForecast).toBeUndefined();
    // When the rest fails as well, there is nothing to soften.
    expect(describeResult(defaultSetup(), { ...summary, safetyElsewhere: { value: 0.9, at: [0, 0, 0] } }, 1)).toMatch(/^Breaks/);
  });

  it("says that a part breaks when even an uncertain spot is far too weak", () => {
    const at: Vec3 = [2.3, 21.6, 0];
    const { summary } = fakeResult({ safetyFactor: { value: 0.2, at }, peakAt: "support", safetyElsewhere: { value: 1.1, at: [0, 0, 0] } });
    const text = describeResult(defaultSetup(), summary, 1);
    expect(text).toMatch(/^Breaks: Where the part is held, at \[2\.3, 21\.6, 0\], holds only about 0\.2× this load\./);
    expect(text).toContain("The rest of the part holds 1.1×. Spread the hold over a larger area");
    expect(text).toContain("Sag over time: not given");
    expect(verdict(summary).level).toBe("bad");
    expect(verdict({ ...summary, safetyFactor: { value: 0.4, at } }).word).toBe("Weak spot");
    expect(verdict({ ...summary, safetyFactor: { value: 0.03, at } }).text).toContain("about 0.03× this load");
  });

  it("does not promise strength in the warm that was measured cool", () => {
    const { summary } = fakeResult({ safetyFactor: { value: 5, at: [0, 0, 0] }, safetyElsewhere: { value: 5, at: [0, 0, 0] } });
    expect(verdict(summary).word).toBe("Strong enough");
    expect(verdict({ ...summary, warm: { temperature: 60 } })).toMatchObject({ word: "Holds when cool", level: "warn" });
    expect(verdict({ ...summary, warm: { temperature: 60 }, safetyFactor: { value: 0.5, at: [0, 0, 0] }, safetyElsewhere: { value: 0.5, at: [0, 0, 0] } }).word).toBe("Breaks");
    // Also where one uncertain spot is weak and the rest of the part is called strong.
    const corner = verdict({ ...summary, warm: { temperature: 45 }, peakAt: "inner corner", safetyFactor: { value: 1.5, at: [5, 0, 4] }, safetyElsewhere: { value: 3, at: [0, 0, 0] } });
    expect(corner).toMatchObject({ word: "Weak spot", level: "warn" });
    expect(corner.text).toContain("The rest of the part holds 3.0×. Both numbers are for room temperature: at 45 °C the plastic is softer and weaker by an amount that is not known here. Round that corner with a fillet.");
  });

  it("says how much surface each place covers", () => {
    const setup = { ...defaultSetup(), loads: [{ at: { side: "top" as const }, force: [0, 0, -10] as [number, number, number] }] };
    expect(describeSetup(setup, box([0, 0, 0], [40, 20, 10]))).toContain("on top side = 800 mm² facing +Z");
  });

  it.each([
    [0.5, /^Breaks: The load is 2\.0× what the part can take; the layers would come apart/],
    [1.5, /^Risky/],
    [3, /^Probably fine/],
    [250, /^Strong enough: Holds about 100× or more/],
  ])("says what a safety factor of %s means", (value, expected) => {
    const { summary } = fakeResult({ safetyFactor: { value, at: [0, 0, 0] } });
    const text = describeResult(defaultSetup(), summary, 50);
    expect(text).toMatch(expected);
    if (value < 1) expect(text).toContain("Sag over time: not given");
    else expect(text).toContain("after 5 years");
    expect(text).toContain("The peak sits at a support.");
    expect(text).toContain("exaggerated 50×");
  });
});
