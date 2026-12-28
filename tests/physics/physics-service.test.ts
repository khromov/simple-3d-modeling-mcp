import { afterEach, describe, expect, it } from "vitest";
import { UserError } from "../../src/errors.js";
import { DEFAULT_PRINT } from "../../src/lab/materials.js";
import { PhysicsService } from "../../src/physics/physics-service.js";
import { box, merge } from "../helpers/meshes.js";

describe("PhysicsService", () => {
  let service: PhysicsService;
  afterEach(() => service.dispose());

  it("answers tests in order and leaves the main thread free", async () => {
    service = new PhysicsService();
    const block = box([0, 0, 0], [40, 40, 20]);
    // Timers only fire while nothing blocks this thread.
    let gap = 0, last = performance.now();
    const beat = setInterval(() => {
      const now = performance.now();
      gap = Math.max(gap, now - last);
      last = now;
    }, 5);
    const [stand, tip] = await Promise.all([
      service.run(block, "block", DEFAULT_PRINT, { test: "stand" }),
      service.run(block, "block", DEFAULT_PRINT, { test: "tip" }),
    ]);
    clearInterval(beat);
    expect(stand.report).toMatch(/^Stands on its own/);
    expect(tip.report).toMatch(/^Slope of the table/);
    expect(stand.mass.mass).toBeGreaterThan(0);
    expect(gap).toBeLessThan(250);
  });

  it("says once that a part fell over before it was pushed, however many directions were asked for", async () => {
    service = new PhysicsService();
    const overhang = merge(box([0, 0, 0], [10, 20, 40]), box([0, 0, 40], [80, 20, 50]));
    const tip = await service.run(overhang, "overhang", DEFAULT_PRINT, { test: "tip" });
    expect(tip.report).toMatch(/^Not measured, because the part does not stay as placed\./);
    expect(tip.report).not.toMatch(/Stable|tippy/);
    const push = await service.run(overhang, "overhang", DEFAULT_PRINT, { test: "push", directions: [0, 90, 180], height: 20 });
    expect(push.report).toMatch(/^Not pushed, because the part does not stay as placed\./);
    expect(push.report.split("\n")).toHaveLength(1);
  });

  it("hands on what is wrong with the model as an error for the user", async () => {
    service = new PhysicsService();
    // A wire of 1 µm: nothing of it is left to touch the table.
    const run = service.run(box([0, 0, 0], [30, 0.001, 0.001]), "wire", DEFAULT_PRINT, { test: "stand" });
    await expect(run).rejects.toBeInstanceOf(UserError);
    await expect(run).rejects.toThrow("The model is too thin to collide with anything.");
  });

  it("stops a test that takes too long, and works again after that", async () => {
    service = new PhysicsService({ timeoutMs: 1 });
    const block = box([0, 0, 0], [40, 40, 20]);
    await expect(service.run(block, "block", DEFAULT_PRINT, { test: "tip" })).rejects.toThrow(/took longer than/);
    await expect(service.run(block, "block", DEFAULT_PRINT, { test: "tip" })).rejects.toThrow(/took longer than/);
  });

  it("refuses work after it was disposed, and ends what is running", async () => {
    service = new PhysicsService();
    const running = service.run(box([0, 0, 0], [40, 40, 20]), "block", DEFAULT_PRINT, { test: "tip" });
    const ended = expect(running).rejects.toThrow(/disposed/);
    await service.dispose();
    await ended;
    await expect(service.run(box([0, 0, 0], [1, 1, 1]), "b", DEFAULT_PRINT, { test: "stand" })).rejects.toThrow(/disposed/);
  });
});
