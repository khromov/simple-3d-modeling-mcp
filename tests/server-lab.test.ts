import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InMemoryTransport, type Session } from "@tmcp/transport-in-memory";
import type { CallToolResult } from "tmcp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { WasmEngine } from "../src/engine/wasm-engine.js";
import { decodePng } from "../src/rendering/png.js";
import { createServer, type AppServer } from "../src/server.js";

type Result = CallToolResult<undefined>;
const textOf = (r: Result) => (r.content ?? []).filter((c) => c.type === "text").map((c) => (c as { text: string }).text).join("\n");
const imageOf = (r: Result) => Buffer.from(((r.content ?? []).find((c) => c.type === "image") as { data: string }).data, "base64");

/** 100 × 20 × 5 mm, held at the left end. */
const SHELF = "cube([100, 20, 5]);";
const HELD_LEFT = [{ at: { side: "left" }, kind: "fixed" }];
const HALF_KG_AT_END = [{ at: { box: { min: [90, 0, 5], max: [100, 20, 5] } }, force: [0, 0, -4.9] }];

describe("physics lab tools", () => {
  const outDir = mkdtempSync(join(tmpdir(), "s3d-lab-"));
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

  describe("stress_setup", () => {
    it("lists the plastics before there is a model", async () => {
      const r = await call("stress_setup");
      expect(r.isError).toBeFalsy();
      expect(textOf(r)).toContain("No model yet");
      expect(textOf(r)).toMatch(/\| pla \| .*\n\| petg \| /);
    });
  });

  describe("stress_test", () => {
    it("reports strength, bending and sag with a picture", async () => {
      const r = await call("stress_test", { code: SHELF, supports: HELD_LEFT, loads: HALF_KG_AT_END, print: { infill: 100 }, quality: "fast", width: 640, height: 480 });
      expect(textOf(r)).not.toMatch(/^Internal error/);
      expect(r.isError).toBeFalsy();
      expect(decodePng(imageOf(r))).toMatchObject({ width: 640, height: 480 });
      const text = textOf(r);
      // Beam theory: 4.9 N at 95 mm on a 20 × 5 mm PLA section gives about 5.6 MPa and 2.6 mm.
      const bend = Number(/Bends: ([\d.]+) mm/.exec(text)?.[1]);
      expect(bend).toBeGreaterThan(2.2);
      expect(bend).toBeLessThan(3.1);
      expect(text).toContain("after 1 year");
      expect(text).toContain("not a certificate");
      expect(text).toMatch(/Interactive result \(Stress mode\): http/);
    });

    it("keeps the setup for the next version, and for the user to see", async () => {
      const latest = app.viewer.state.latest!;
      expect(app.viewer.lab.setup(latest.version).supports).toEqual(HELD_LEFT);
      const setup = await call("stress_setup");
      expect(textOf(setup)).toContain("Held: left side (fixed)");
      expect(textOf(setup)).toContain("Last result:");

      const thicker = await call("stress_test", { code: "cube([100, 20, 10]);", loads: [{ at: { side: "right" }, force: [0, 0, -4.9] }], quality: "fast" });
      expect(textOf(thicker)).toContain("Held: left side = 200 mm² facing -X (fixed)");
      expect(textOf(thicker)).toContain("100% infill");
    });

    it("explains places that are not on the model", async () => {
      const r = await call("stress_test", { code: SHELF, supports: [{ at: { point: [0, 0, 900] }, kind: "fixed" }], quality: "fast" });
      expect(r.isError).toBe(true);
      expect(textOf(r)).toMatch(/away from the model/);
    });

    it("refuses 2D designs and tests without any load", async () => {
      expect(textOf(await call("stress_test", { code: "square(10);" }))).toMatch(/2D design/);
      expect(textOf(await call("stress_test", { code: "cube(10);", loads: [], ownWeight: false }))).toMatch(/nothing to test/);
    });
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

    it("drops the part and says how it lands", async () => {
      const r = await call("physics_test", { code: "cube([30, 30, 10]);", test: "drop", height_mm: 200, rotation: [20, 10, 0] });
      expect(textOf(r)).toMatch(/hits the table at 2\.0 m\/s/); // sqrt(2 · 9.81 · 0.2)
      expect(textOf(r)).toMatch(/comes to rest/);
    });
  });
});
