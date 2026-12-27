import { afterAll, describe, expect, it } from "vitest";
import { StressService } from "../../src/fea/stress-service.js";
import type { StressSetup } from "../../src/lab/types.js";
import { box } from "../helpers/meshes.js";
import { SOLID } from "./fixtures.js";

const setup: StressSetup = {
  print: { ...SOLID, material: "pla" },
  supports: [{ at: { side: "left" }, kind: "fixed" }],
  loads: [{ at: { side: "right" }, force: [0, 0, -5] }],
  ownWeight: false,
  temperature: 23,
  quality: "fast",
};
const beam = box([0, 0, 0], [80, 10, 5]);

describe("StressService", () => {
  const service = new StressService();
  afterAll(() => service.dispose());

  it("solves on its worker thread, reports progress and remembers the result", async () => {
    const progress: number[] = [];
    const first = await service.run(beam, setup, { key: "beam", onProgress: (p) => progress.push(p) });
    expect(first.summary.maxDeflection.value).toBeGreaterThan(0);
    expect(first.field.positions.length).toBe(first.field.displacement.length);
    expect(progress.length).toBeGreaterThan(0);
    expect(progress).toEqual([...progress].sort((a, b) => a - b));
    expect(await service.run(beam, setup, { key: "beam" })).toBe(first);
    expect(await service.run(beam, { ...setup, loads: [{ at: { side: "right" }, force: [0, 0, -10] }] }, { key: "beam" })).not.toBe(first);
  });

  it("passes user errors through, from the selection and from the solver", async () => {
    await expect(service.run(beam, { ...setup, supports: [{ at: { box: { min: [200, 0, 0], max: [201, 1, 1] } }, kind: "fixed" }] })).rejects.toMatchObject({ name: "UserError" });
    await expect(service.run(beam, { ...setup, supports: [] })).rejects.toMatchObject({ name: "UserError", message: expect.stringMatching(/support/) });
  });

  it("cancels running and waiting tests, and carries on", async () => {
    const running = new AbortController(), waiting = new AbortController();
    const a = service.run(beam, { ...setup, quality: "fine" }, { signal: running.signal });
    const b = service.run(beam, { ...setup, quality: "fine" }, { signal: waiting.signal });
    const c = service.run(beam, { ...setup, temperature: 24 });
    waiting.abort();
    await expect(b).rejects.toThrow(/cancelled/);
    setTimeout(() => running.abort(), 100);
    await expect(a).rejects.toThrow(/cancelled/);
    expect((await c).summary.maxDeflection.value).toBeGreaterThan(0);
  });

  it("gives up after the time limit", async () => {
    const hasty = new StressService({ timeoutMs: 50 });
    await expect(hasty.run(beam, { ...setup, quality: "fine" })).rejects.toThrow(/took longer/);
    await hasty.dispose();
    await expect(hasty.run(beam, setup)).rejects.toThrow(/disposed/);
  });
});
