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

describe("force test tools", () => {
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

    it("keeps the user's setup when the AI's one does not fit the model", async () => {
      await call("stress_test", { code: SHELF, supports: HELD_LEFT, loads: HALF_KG_AT_END, quality: "fast" });
      const version = app.viewer.state.latest!.version;
      const before = structuredClone(app.viewer.lab.setup(version));
      expect((await call("stress_test", { code: SHELF, supports: [{ at: { point: [0, 0, 900] }, kind: "fixed" }] })).isError).toBe(true);
      expect(app.viewer.lab.setup(version)).toEqual(before);
      // A setup that loads nothing is refused before it is stored, too.
      const idle = await call("stress_test", { code: SHELF, loads: [{ at: { side: "right" }, force: [0, 0, 0] }], ownWeight: false });
      expect(idle.isError).toBe(true);
      expect(textOf(idle)).toMatch(/nothing to test: every load is zero/);
      expect(app.viewer.lab.setup(version)).toEqual(before);
      expect((await call("stress_test", { code: "square([100, 20]);", supports: HELD_LEFT })).isError).toBe(true);
      expect(textOf(await call("stress_test", { code: "cube([90, 20, 5]);", loads: [{ at: { side: "right" }, force: [0, 0, -1] }], quality: "fast" }))).toContain("Held: left side");
    });

    it("drops custom numbers when another plastic is named", async () => {
      const custom = await call("stress_test", { code: SHELF, supports: HELD_LEFT, loads: HALF_KG_AT_END, print: { material: "custom", custom: { strength: 5, modulus: 100 } }, quality: "fast" });
      // Across the layers it is worked out from the custom strength, and printed with no more digits than that has.
      expect(textOf(custom)).toContain("Custom: 5 MPa along the layers, 2.18 MPa across them");
      // Numbers that a change leaves out stay.
      const denser = await call("stress_test", { code: SHELF, print: { custom: { density: 1.5 } }, quality: "fast" });
      expect(textOf(denser)).toContain("Custom: 5 MPa along the layers");
      const petg = await call("stress_test", { code: SHELF, print: { material: "petg" }, quality: "fast" });
      expect(textOf(petg)).toContain("PETG: 50.8 MPa along the layers");
      expect(textOf(petg)).not.toContain("custom values");
    });

    it("does not call a melting part strong", async () => {
      const r = await call("stress_test", { code: "cube([60, 20, 8]);", supports: HELD_LEFT, loads: [{ at: { side: "right" }, force: [0, 0, -5] }], print: { material: "pla" }, temperature: 150, quality: "fast" });
      expect(textOf(r)).toMatch(/^Too hot: PLA turns soft near 60 °C/);
      expect(textOf(r)).toContain("Sag over time: not given");
      const nylon = await call("stress_test", { code: "cube([60, 20, 8]);", print: { material: "pa" }, temperature: 60, quality: "fast" });
      expect(textOf(nylon)).toMatch(/^Too warm to judge/);
      const cool = await call("stress_test", { code: "cube([60, 20, 8]);", print: { material: "pla" }, temperature: 23, quality: "fast" });
      expect(textOf(cool)).toMatch(/^Strong enough/);
    });

    it("refuses 2D designs and tests without any load", async () => {
      expect(textOf(await call("stress_test", { code: "square(10);" }))).toMatch(/2D design/);
      expect(textOf(await call("stress_test", { code: "cube(10);", loads: [], ownWeight: false }))).toMatch(/nothing to test/);
    });
  });
});
