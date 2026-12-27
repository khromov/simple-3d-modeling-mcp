import { beforeEach, describe, expect, it } from "vitest";
import { UserError } from "../../src/errors.js";
import { bendScale, BREAKS_COLOR, loadColor, loadScale } from "../../src/lab/colors.js";
import { Lab, type LabMessage } from "../../src/lab/lab.js";
import { fieldMesh, renderStressPng } from "../../src/lab/picture.js";
import { describeResult } from "../../src/lab/report.js";
import { defaultSetup, parseWith, selectorSchema, setupSchema } from "../../src/lab/setup.js";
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

  it("keeps the solver's explanation when a run fails", async () => {
    const run = lab.run(model(1));
    runner.runs[0].fail(new UserError("Nothing holds the part."));
    await expect(run).rejects.toThrow("Nothing holds the part.");
    expect(lab.status(1)).toEqual({ state: "failed", message: "Nothing holds the part." });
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

  it.each([
    [0.5, /^Breaks: the load is 2\.0× what the part can take; the layers would come apart/],
    [1.5, /^Risky/],
    [3, /^Probably fine/],
    [250, /^Strong enough: holds about 100× or more/],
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
