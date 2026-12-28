import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InMemoryTransport, type Session } from "@tmcp/transport-in-memory";
import type { CallToolResult } from "tmcp";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { WasmEngine } from "../src/engine/wasm-engine.js";
import { DEFAULT_FACE_COLOR } from "../src/geometry/mesh.js";
import { placeMesh } from "../src/lab/objects.js";
import { PhysicsService } from "../src/physics/physics-service.js";
import { decodePng } from "../src/rendering/png.js";
import { createServer, type AppServer } from "../src/server.js";

type Result = CallToolResult<undefined>;
const textOf = (r: Result) => (r.content ?? []).filter((c) => c.type === "text").map((c) => (c as { text: string }).text).join("\n");
const imageOf = (r: Result) => Buffer.from(((r.content ?? []).find((c) => c.type === "image") as { data: string }).data, "base64");

describe("placeMesh", () => {
  it("paints faces without a colour, and keeps how see-through they are", () => {
    const triangle = { positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), indices: new Uint32Array([0, 1, 2, 0, 1, 2, 0, 1, 2]) };
    const [r, g, b] = DEFAULT_FACE_COLOR;
    // As OpenSCAD writes them: no colour, no colour with color(alpha = 0.3), and red.
    const colors = new Uint8Array([r, g, b, 255, r, g, b, 76, 255, 0, 0, 128]);
    expect([...placeMesh({ ...triangle, colors }, [0, 0, 0], [0, 0, 0], "#102030").colors!]).toEqual([16, 32, 48, 255, 16, 32, 48, 76, 255, 0, 0, 128]);
    expect([...placeMesh(triangle, [0, 0, 0], [0, 0, 0], "#102030").colors!].slice(0, 4)).toEqual([16, 32, 48, 255]);
  });
});

describe("show_with_model", () => {
  const outDir = mkdtempSync(join(tmpdir(), "s3d-objects-"));
  const engine = new WasmEngine();
  let app: AppServer;
  let transport: InMemoryTransport;
  let session: Session;

  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const result = await session.callTool(name, args);
    if (!result) throw new Error(`tools/call ${name} returned a JSON-RPC error instead of a result`);
    return result;
  };

  beforeAll(async () => {
    app = createServer({ engine, outputDir: outDir, openUrl: () => {} });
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

  /** Inside: 72 × 150 × 9 mm, open at the top. */
  const CASE = "difference() { cube([76, 154, 11]); translate([2, 2, 2]) cube([72, 150, 20]); }";
  const phone = (width: number) => ({ name: "Phone", code: `cube([${width}, 149, 8]);`, position: [2.5, 2.5, 2], weight_g: 185, color: "#303338" });

  it("needs a model first", async () => {
    const r = await call("show_with_model", { objects: [phone(71)] });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toMatch(/no model yet/);
  });

  it("checks several objects one at a time", async () => {
    // Two worker threads inside WebAssembly at once can crash Node 26.
    let running = 0, most = 0, jobs = 0;
    const counted = <A extends unknown[], R>(run: (...args: A) => Promise<R>) => async (...args: A): Promise<R> => {
      jobs++;
      most = Math.max(most, ++running);
      try {
        return await run(...args);
      } finally {
        running--;
      }
    };
    const evaluate = engine.run.bind(engine), place = PhysicsService.prototype.run;
    const spies = [
      vi.spyOn(engine, "run").mockImplementation(counted(evaluate)),
      vi.spyOn(PhysicsService.prototype, "run").mockImplementation(function (this: PhysicsService, ...args) {
        return counted(place.bind(this))(...args);
      }),
    ];
    try {
      await call("render", { code: "cube(20);", width: 64, height: 64 });
      jobs = 0;
      const objects = [1, 2, 3].map((i) => ({ name: `Ball ${i}`, code: `sphere(${i + 4});`, position: [i * 5, 0, 0] }));
      const r = await call("show_with_model", { objects, width: 64, height: 64 });
      expect(textOf(r).match(/DOES NOT FIT/g)).toHaveLength(3);
      expect(jobs).toBe(9); // each is built, compared with the model and put on the table
      await call("render", { code: "cube(21);", width: 64, height: 64 });
      expect(jobs).toBe(13); // the new model, and each compared with it
      expect(most).toBe(1);
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
    await call("show_with_model", { objects: [] });
  });

  it("shows a phone in its case and says that it fits", async () => {
    await call("render", { code: CASE, title: "Phone case", width: 64, height: 64 });
    const r = await call("show_with_model", { objects: [phone(71)], see_through_model: true, width: 640, height: 480 });
    expect(r.isError).toBeFalsy();
    expect(decodePng(imageOf(r))).toMatchObject({ width: 640, height: 480 });
    expect(textOf(r)).toContain("- Phone: X 2.5 … 73.5 · Y 2.5 … 151.5 · Z 2 … 10 · 185 g · moves with the model · fits");
    expect(textOf(r)).not.toContain("CANNOT GO");
    const { objects } = app.viewer.state.latest!;
    expect(objects).toHaveLength(1);
    expect([...objects[0].mesh.colors!.subarray(0, 3)]).toEqual([0x30, 0x33, 0x38]);
  });

  it("measures how far a phone that is too wide cuts into the case", async () => {
    const r = await call("show_with_model", { objects: [phone(74)], width: 64, height: 64 });
    // 74 mm from x = 2.5 reaches x = 76.5: through the whole 2 mm wall, 149 mm long and 8 mm high.
    expect(textOf(r)).toContain("DOES NOT FIT: cuts 2.38 cm³ into the model");
  });

  it("keeps the phone while the case changes, and checks the fit again", async () => {
    const wider = "difference() { cube([80, 154, 11]); translate([2, 2, 2]) cube([76, 150, 20]); }";
    const r = await call("render", { code: wider, title: "Phone case v2", width: 64, height: 64 });
    expect(textOf(r)).toMatch(/Shown with it .*\n- Phone: .* · fits/);
    expect(app.viewer.state.latest!.objects).toHaveLength(1);
    expect(app.viewer.state.latest!.stats.volume).toBeLessThan(80 * 154 * 11); // still only the case
  });

  it("weighs what the model holds in the table tests", async () => {
    const stand = "cube([60, 40, 3]);";
    await call("render", { code: stand, title: "Foot", width: 64, height: 64 });
    await call("show_with_model", { objects: [{ name: "Tall block", code: "cube([20, 20, 120]);", position: [20, 10, 3], weight_g: 500 }], width: 64, height: 64 });
    const r = await call("physics_test", { code: stand, test: "tip", directions: [0] });
    expect(textOf(r)).toContain("Tested together with: Tall block (500 g)");
    // Nearly all the weight sits 63 mm up and 30 mm from the edge: atan(30 / 62) is about 26 degrees.
    const angle = Number(/With a grip it would tip at (\d+)°/.exec(textOf(r))?.[1]);
    expect(angle).toBeGreaterThan(23);
    expect(angle).toBeLessThan(28);
    const alone = await call("physics_test", { code: "cube([60, 40, 3.5]);", test: "stand" });
    expect(textOf(alone)).toContain("Tall block"); // it stays with new versions …
    await call("show_with_model", { objects: [], width: 64, height: 64 });
    expect(app.viewer.state.latest!.objects).toEqual([]); // … until it is removed
  });

  it("is not fooled by the size of a wall that a bracket disappears into", async () => {
    await call("render", { code: "cube([40, 60, 5]); cube([40, 5, 60]);", title: "Bracket", width: 64, height: 64 });
    const wall = (y: number) => call("show_with_model", { objects: [{ name: "Wall", code: `translate([-1000, ${y}, -1200]) cube([2000, 100, 2400]);` }], width: 64, height: 64 });
    expect(textOf(await wall(-90))).toContain("DOES NOT FIT");
    expect(textOf(await wall(-100))).toContain("fits: does not cut into the model");
  });

  it("weighs an object without a given weight as printed, also after the settings change", async () => {
    const code = "cube([60, 40, 3]);";
    await call("render", { code, title: "Plate", width: 64, height: 64 });
    const objects = [{ name: "Lid", code: "cube([60, 40, 30]);", position: [0, 0, 3] }, { name: "Nut", code: "cube(10);", position: [0, 0, 33], weight_g: 7 }];
    const sparse = textOf(await call("show_with_model", { objects, width: 64, height: 64 }));
    expect(Number(/Lid: .* · (\d+) g/.exec(sparse)?.[1])).toBeLessThan(40);
    const solid = textOf(await call("physics_test", { code, test: "stand", print: { infill: 100 } }));
    expect(solid).toContain("Tested together with: Lid (89 g), Nut (7 g)");
  });

  it("says when the viewer's table cannot take an object, also with the next version", async () => {
    const wire = { name: "Wire", code: "cube([30, 0.001, 0.001]);", position: [0, 0, 20], weight_g: 1, moves_with_model: false };
    const block = { name: "Block", code: "cube(10);", position: [40, 0, 3], moves_with_model: false };
    const r = await call("show_with_model", { objects: [wire, block], width: 64, height: 64 });
    expect(r.isError).toBeFalsy();
    const problem = `CANNOT GO ON THE VIEWER'S TABLE: "The model is too thin to collide with anything."`;
    expect(textOf(r)).toMatch(/- Wire: .* · CANNOT GO/);
    expect(textOf(r)).toContain(problem);
    expect(textOf(r)).toMatch(/- Block: .* · loose · fits: does not cut into the model$/m);
    expect(textOf(await call("render", { code: "cube([60, 40, 2]);", width: 64, height: 64 }))).toContain(problem);
    // Held by the model it is no problem: the table only sees the two as one.
    const held = await call("show_with_model", { objects: [{ ...wire, moves_with_model: true }], width: 64, height: 64 });
    expect(textOf(held)).toMatch(/- Wire: .* · moves with the model · fits: does not cut into the model$/m);
  });

  it("tells objects with the same name apart", async () => {
    await call("render", { code: "cube([40, 40, 2]);", title: "Plate", width: 64, height: 64 });
    const pin = (x: number, name = "Pin") => ({ name, code: "cylinder(d = 3, h = 10, $fn = 12);", position: [x, 10, 2] });
    const r = await call("show_with_model", { objects: [pin(10), pin(20, "Pin 2"), pin(30), pin(35, " Pin ")], width: 64, height: 64 });
    expect(textOf(r).match(/^- [^:]+/gm)).toEqual(["- Pin", "- Pin 2", "- Pin 3", "- Pin 4"]);
    expect(app.viewer.state.latest!.objects.map((o) => o.name)).toEqual(["Pin", "Pin 2", "Pin 3", "Pin 4"]);
    await call("show_with_model", { objects: [] });
  });

  it("refuses a position that is out of this world", async () => {
    await call("render", { code: "cube(20);", title: "Block", width: 64, height: 64 });
    const far = await call("show_with_model", { objects: [{ name: "Far", code: "cube(5);", position: [1e39, 0, 0] }], width: 64, height: 64 });
    expect(far.isError).toBe(true);
    expect(app.viewer.state.latest!.objects).toEqual([]);
    const near = await call("show_with_model", { objects: [{ name: "Near", code: "cube(5);", position: [-10_000, 0, 10_000] }], width: 64, height: 64 });
    expect(near.isError).toBeFalsy();
    await call("show_with_model", { objects: [] });
  });

  it("changes nothing when one of the objects is broken", async () => {
    await call("show_with_model", { objects: [phone(71)], width: 64, height: 64 });
    const r = await call("show_with_model", { objects: [phone(70), { name: "Broken", code: "cube([1, 2" }], width: 64, height: 64 });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toMatch(/^"Broken" could not be built. Nothing was changed./);
    expect(app.viewer.state.latest!.objects.map((o) => o.name)).toEqual(["Phone"]);
  });

  it("serves the objects to the viewer", async () => {
    const { version } = app.viewer.state.latest!;
    const url = app.viewer.url!;
    expect((await fetch(`${url}/mesh/${version}/0`)).status).toBe(200);
    expect((await fetch(`${url}/mesh/${version}/1`)).status).toBe(404);
  });
});
