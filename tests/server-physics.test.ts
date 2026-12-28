import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InMemoryTransport, type Session } from "@tmcp/transport-in-memory";
import type { CallToolResult } from "tmcp";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { WasmEngine } from "../src/engine/wasm-engine.js";
import { PhysicsService } from "../src/physics/physics-service.js";
import { decodePng } from "../src/rendering/png.js";
import { createServer, type AppServer } from "../src/server.js";

type Result = CallToolResult<undefined>;
const textOf = (r: Result) => (r.content ?? []).filter((c) => c.type === "text").map((c) => (c as { text: string }).text).join("\n");
const imageOf = (r: Result) => Buffer.from(((r.content ?? []).find((c) => c.type === "image") as { data: string }).data, "base64");

describe("table tools", () => {
  const outDir = mkdtempSync(join(tmpdir(), "s3d-table-"));
  let app: AppServer;
  let transport: InMemoryTransport;
  let session: Session;

  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const result = await session.callTool(name, args);
    if (!result) throw new Error(`tools/call ${name} returned a JSON-RPC error instead of a result`);
    return result;
  };

  beforeAll(async () => {
    app = createServer({ engine: new WasmEngine(), outputDir: outDir, openUrl: () => {} });
    transport = new InMemoryTransport(app.server);
    session = transport.session();
    await session.initialize("2025-06-18", {}, { name: "test", version: "0" });
  });

  afterAll(async () => {
    session.close();
    await transport.close();
    await app.close();
    rmSync(outDir, { recursive: true, force: true });
  });

  it("keeps the name of a model that is tested without a title", async () => {
    await call("render", { code: "cube([30, 30, 5]);", title: "Coaster", width: 64, height: 64 });
    await call("physics_test", { code: "cube([30, 30, 5]);", test: "stand" });
    await call("render_multiview", { code: "cube([30, 30, 5]);", width: 128, height: 128 });
    expect(app.viewer.state.latest?.title).toBe("Coaster");
    await call("physics_test", { code: "cube([30, 30, 5]);", test: "stand", title: "Coaster v2" });
    expect(app.viewer.state.latest?.title).toBe("Coaster v2");
  });

  describe("physics_test", () => {
    it("tells a stable part from one that falls over", async () => {
      const stable = await call("physics_test", { code: "cube([40, 40, 20]);", test: "stand" });
      expect(textOf(stable)).toMatch(/^Stands on its own/);
      expect(decodePng(imageOf(stable))).toMatchObject({ width: 800, height: 600 });
      const falling = await call("physics_test", { code: "cube([10, 10, 50]); translate([0, 0, 50]) cube([60, 10, 10]);", test: "stand" });
      expect(textOf(falling)).toMatch(/^Falls over toward the right/);
      // The overhang is 5 mm above the table and 50 mm past the edge it tips over: atan(5 / 50) = 5.7 degrees.
      const propped = await call("physics_test", { code: "cube([10, 10, 5]); translate([0, 0, 5]) cube([60, 10, 40]);", test: "stand" });
      expect(textOf(propped)).toMatch(/^Does not stay as placed: it tilts by 5\.\d° until/);
    });

    it("does not tip or push a part where it fell", async () => {
      const code = "cube([10, 20, 40]); translate([0, 0, 40]) cube([80, 20, 10]);";
      const tip = textOf(await call("physics_test", { code, test: "tip" }));
      expect(tip).toMatch(/^Not measured, because the part does not stay as placed\. On a level table it falls over by itself/);
      expect(tip).not.toMatch(/Stable|tippy|tips most easily/);
      const push = textOf(await call("physics_test", { code, test: "push", directions: [0, 90], height_mm: 20 }));
      expect(push).toMatch(/^Not pushed, because the part does not stay as placed/);
      expect(push.match(/Not pushed/g)).toHaveLength(1);
    });

    it("finds the tipping angle of a tall block", async () => {
      // tan(a) = 10 / 40, but friction 0.3 holds to 16.7 degrees, so it tips first at 14.
      const r = await call("physics_test", { code: "cube([20, 60, 40]);", test: "tip", directions: [0], print: { infill: 100 } });
      expect(textOf(r)).toMatch(/Toward the right \(\+X\): (tips over|starts to slide) at/);
      expect(textOf(r)).toContain("tips most easily toward the right (+X)");
    });

    it("weighs the part with its infill", async () => {
      const weight = async (infill: number) => {
        const r = await call("physics_test", { code: "cube(40);", test: "push", print: { infill } });
        return Number(/Weight: ([\d.]+) g/.exec(textOf(r))?.[1]);
      };
      expect(await weight(100)).toBeCloseTo(64 * 1.24, 0);
      expect(await weight(15)).toBeLessThan(35);
    });

    it("keeps the print settings when the test cannot run", async () => {
      const code = "cube([20, 20, 21]);";
      const infill = () => app.viewer.lab.setup(app.viewer.state.latest!.version).print.infill;
      const missed = await call("physics_test", { code, test: "push", height_mm: 500, print: { infill: 99 } });
      expect(missed.isError).toBe(true);
      expect(infill()).toBe(15);
      const pushed = await call("physics_test", { code, test: "push", height_mm: 10, print: { infill: 99 } });
      expect(pushed.isError).toBeFalsy();
      expect(infill()).toBe(99);
    });

    it("keeps what the user changes in the viewer while the test runs", async () => {
      const code = "cube([20, 20, 23]);";
      await call("render", { code, width: 64, height: 64 });
      const version = app.viewer.state.latest!.version;
      const run = PhysicsService.prototype.run;
      const edited = vi.spyOn(PhysicsService.prototype, "run").mockImplementationOnce(function (this: PhysicsService, ...args: Parameters<typeof run>) {
        // The test takes seconds. Meanwhile the user sets a temperature in the Stress tab.
        app.viewer.lab.setSetup(version, { ...app.viewer.lab.setup(version), temperature: 60 });
        return run.apply(this, args);
      });
      try {
        expect((await call("physics_test", { code, test: "stand", print: { infill: 40 } })).isError).toBeFalsy();
      } finally {
        edited.mockRestore();
      }
      expect(app.viewer.lab.setup(version)).toMatchObject({ temperature: 60, print: { infill: 40 } });
    });

    it("drops the part and says how it lands", async () => {
      const r = await call("physics_test", { code: "cube([30, 30, 10]);", test: "drop", height_mm: 200, rotation: [20, 10, 0] });
      expect(textOf(r)).toMatch(/hits the table at 2\.0 m\/s/); // sqrt(2 · 9.81 · 0.2)
      expect(textOf(r)).toMatch(/comes to rest/);
    });
  });
});
