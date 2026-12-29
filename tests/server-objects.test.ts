import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InMemoryTransport, type Session } from "@tmcp/transport-in-memory";
import type { CallToolResult } from "tmcp";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { WebSocket } from "ws";
import { WasmEngine } from "../src/engine/wasm-engine.js";
import { DEFAULT_FACE_COLOR, type Mesh } from "../src/geometry/mesh.js";
import { computeStats } from "../src/geometry/stats.js";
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

  const BOX = "difference() { cube([100, 70, 40]); translate([3, 3, 3]) cube([94, 64, 40]); }";
  const LID = { name: "Lid", code: "cube([100, 70, 3]);", position: [0, 0, 40.2], moves_with_model: false };
  /** Whether two objects' bounding boxes are apart, seen from above. */
  const apart = (a: { mesh: Mesh }, b: { mesh: Mesh }) => {
    const [p, q] = [computeStats(a.mesh), computeStats(b.mesh)];
    return [0, 1].some((k) => p.max[k] <= q.min[k] || q.max[k] <= p.min[k]);
  };

  it("puts a box, a lid and three custom items on the table in one call", async () => {
    const dir = mkdtempSync(join(tmpdir(), "s3d-parts-"));
    const file = join(dir, "peg.scad");
    writeFileSync(file, "h = 10; cylinder(d = 12, h = h, $fn = 24);");
    const before = app.viewer.state.latest!.version;
    try {
      const r = await call("show_with_model", {
        code: BOX, title: "Box", width: 64, height: 64,
        objects: [LID, { name: "Battery", code: "cylinder(d = 14, h = 50, $fn = 24);", count: 2, weight_g: 23 }, { name: "Peg", file, params: { h: 30 }, count: 1 }],
      });
      expect(r.isError).toBeFalsy();
      expect(textOf(r)).toContain("Size: 100 × 70 × 40 mm");
      expect(textOf(r)).toContain(`Shown with Box (v${before + 1}):`);
      expect(textOf(r)).toMatch(/^- Lid: .* Z 40.2 … 43.2 · .* · loose · fits/m);
      expect(textOf(r)).toMatch(/^- Battery 2: .* Z 0 … 50 · 23 g · loose · on a free place beside the model$/m);
      expect(textOf(r)).toMatch(/^- Peg: .* Z 0 … 30 · /m);
      expect(textOf(r)).toContain("something is in the way where they were drawn: Battery, Peg.");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    const latest = app.viewer.state.latest!;
    expect(latest.version).toBe(before + 1); // one version, not one per object
    expect(latest.objects.map((o) => [o.name, o.held, o.anywhere, o.entry])).toEqual([["Lid", false, false, 0], ["Battery", false, true, 1], ["Battery 2", false, true, 1], ["Peg", false, true, 2]]);
    const [, ...items] = latest.objects;
    for (const [i, item] of items.entries()) {
      expect(apart(item, latest)).toBe(true);
      for (const other of items.slice(i + 1)) expect(apart(item, other)).toBe(true);
    }
    // The balance moves along with the shape.
    for (const { mesh, mass } of items) expect(mass.center[0]).toBeCloseTo(computeStats(mesh).center[0], 1);
  });

  it("makes room again when a new version of the model is larger", async () => {
    const r = await call("render", { code: "difference() { cube([240, 170, 40]); translate([3, 3, 3]) cube([234, 164, 40]); }", title: "Bigger box", width: 64, height: 64 });
    expect(textOf(r)).toMatch(/^- Battery: .* · on a free place beside the model$/m);
    expect(textOf(r)).not.toContain("DOES NOT FIT");
    const latest = app.viewer.state.latest!;
    for (const item of latest.objects.slice(1)) expect(apart(item, latest)).toBe(true);
  });

  it("leaves a separate thing without a position where it was drawn when there is room for it", async () => {
    await call("render", { code: BOX, title: "Box", width: 64, height: 64 });
    const drawn = (name: string, at: string) => ({ name, code: `translate(${at}) cube(10);`, moves_with_model: false });
    const r = await call("show_with_model", { objects: [drawn("Inside", "[20, 20, 3]"), drawn("Same place", "[25, 20, 3]"), drawn("Outside", "[150, 0, 0]")], width: 64, height: 64 });
    expect(textOf(r)).toMatch(/^- Inside: X 20 … 30 · .* · fits/m);
    expect(textOf(r)).toMatch(/^- Same place: .* · on a free place beside the model$/m);
    expect(textOf(r)).toMatch(/^- Outside: X 150 … 160 · .* · fits/m);
    expect(textOf(r)).toContain("where they were drawn: Same place.");
  });

  it("puts the first of several copies at the position and the others beside the model", async () => {
    const r = await call("show_with_model", { objects: [{ name: "Die", code: "cube(10);", position: [20, 20, 3], count: 3 }], width: 64, height: 64 });
    expect(textOf(r)).toMatch(/^- Die: X 20 … 30 · Y 20 … 30 · Z 3 … 13 · .* · loose · fits/m);
    expect(textOf(r).match(/on a free place beside the model$/gm)).toHaveLength(2);
    expect(textOf(r)).not.toContain("where they were drawn");
  });

  it("names the things beside the model as in the list", async () => {
    await call("render", { code: "cube([60, 60, 20]);", title: "Block", width: 64, height: 64 });
    const die = { name: "Die", code: "cube(10);", moves_with_model: false };
    const pair = { name: "Die", code: "cube(10); translate([20, 0, 0]) cube(10);", moves_with_model: false };
    const r = await call("show_with_model", { objects: [{ ...die, position: [20, 20, 25] }, die, pair], width: 64, height: 64 });
    expect(textOf(r)).toMatch(/^- Die: .* · fits/m);
    expect(textOf(r)).toMatch(/^- Die 2: .* · on a free place beside the model$/m);
    expect(textOf(r)).toContain("where they were drawn: Die 2, Die 3.");
    expect(textOf(r)).toContain("one body on the table: Die 3 (2 solids).");
  });

  it("tests what the model holds in its place, also after the same thing lay beside the model", async () => {
    const code = "cube([60, 60, 20]);";
    const block = { name: "Block", code: "translate([20, 20, 5]) cube([20, 20, 150]);", weight_g: 500 };
    await call("render", { code, title: "Foot", width: 64, height: 64 });
    const beside = await call("show_with_model", { objects: [{ ...block, moves_with_model: false }], width: 64, height: 64 });
    expect(textOf(beside)).toContain("on a free place beside the model");
    await call("show_with_model", { objects: [block], width: 64, height: 64 });
    const angle = async () => Number(/With a grip it would tip at (\d+)°/.exec(textOf(await call("physics_test", { code, test: "tip", directions: [180] })))?.[1]);
    // It tips over the edge of the foot, x = 0. A block that collides beside the foot would hold it up.
    expect(await angle()).toBeLessThan(25);
  });

  it("shows the objects with the version they were checked with when the user picks another one meanwhile", async () => {
    await call("render", { code: "square(300);", title: "Flat", width: 64, height: 64 });
    const flat = app.viewer.state.latest!;
    await call("render", { code: BOX, title: "Box", width: 64, height: 64 });
    const box = app.viewer.state.latest!, flatObjects = flat.objects;
    const page = new WebSocket(`${app.viewer.url!.replace("http", "ws")}/ws`);
    const evaluate = engine.run.bind(engine);
    const run = vi.spyOn(engine, "run");
    try {
      await new Promise((resolve, reject) => page.on("open", resolve).on("error", reject));
      run.mockImplementationOnce(async (...args) => {
        page.send(JSON.stringify({ type: "request-model", version: flat.version }));
        await vi.waitFor(() => expect(app.viewer.focused).toBe(flat));
        return evaluate(...args);
      });
      const r = await call("show_with_model", { objects: [{ name: "Cork", code: "cylinder(d = 11, h = 21);", count: 2 }], width: 64, height: 64 });
      expect(app.viewer.focused).toBe(flat);
      expect(textOf(r)).toContain(`Shown with Box (v${box.version}):`);
      expect(box.objects.map((o) => o.name)).toEqual(["Cork", "Cork 2"]);
      expect(flat.objects).toBe(flatObjects);
    } finally {
      run.mockRestore();
      page.terminate();
    }
  });

  it("explains counts that cannot be, and changes nothing", async () => {
    const before = app.viewer.state.latest!.objects;
    const text = async (objects: object[]) => {
      const r = await call("show_with_model", { objects, width: 64, height: 64 });
      expect(r.isError).toBe(true);
      return textOf(r);
    };
    expect(await text([{ name: "Pin", code: "cube(5);", count: 2, moves_with_model: true }])).toContain("copies are separate things");
    expect(await text([{ name: "Pin", code: "cube(5);", count: 12 }, { name: "Nut", code: "cube(4);", count: 8 }])).toMatch(/^These are 20 separate things, but the table takes 19 besides the model\./);
    expect(app.viewer.state.latest!.objects).toBe(before);
  });

  it("says when a render has several separate solids, which the table takes as one body", async () => {
    const two = "cube(10); translate([20, 0, 0]) cube(10);";
    const note = /This render has 2 separate solids that are not joined to each other\. .*Try it tab they are one rigid body.*show_with_model/;
    expect(textOf(await call("render", { code: two, width: 64, height: 64 }))).toMatch(note);
    expect(textOf(await call("render_multiview", { code: two, width: 128, height: 128 }))).toMatch(note);
    expect(textOf(await call("render_turntable", { code: two, frames: 4, width: 128, height: 128 }))).toMatch(note);
    expect(textOf(await call("show_with_model", { code: two, objects: [], width: 64, height: 64 }))).toMatch(note);
    // OpenSCAD does not join these, though they touch: along an edge, and but for the rounding of 0.1 + 0.2.
    for (const code of ["cube(10); translate([10, 10, 2]) cube(5);", "cube([50, 50, 0.3]); translate([20, 20, 0.1 + 0.2]) cube(10);"]) {
      expect(textOf(await call("render", { code, width: 64, height: 64 }))).toMatch(note);
    }
    // Touching parts, a cavity and a flat design are one.
    for (const code of ["cube(10); translate([10, 0, 0]) cube(10);", "difference() { cube(10); translate([2, 2, 2]) cube(5); }", "square(10); translate([20, 0]) square(10);"]) {
      expect(textOf(await call("render", { code, width: 64, height: 64 }))).not.toContain("separate solids");
    }
  });

  it("says when an object is one body of several solids", async () => {
    await call("render", { code: BOX, title: "Box", width: 64, height: 64 });
    const code = "for (i = [0 : 2]) translate([i * 20, -30, 0]) cube(10);";
    const loose = textOf(await call("show_with_model", { objects: [{ name: "Dice", code, moves_with_model: false }], width: 64, height: 64 }));
    expect(loose).toContain("one body on the table: Dice (3 solids).");
    const held = textOf(await call("show_with_model", { objects: [{ name: "Dice", code }], width: 64, height: 64 }));
    expect(held).not.toContain("solids");
  });

  it("does not record the model of a call that fails", async () => {
    const { version, objects } = app.viewer.state.latest!;
    const broken = await call("show_with_model", { code: "cube(33);", objects: [{ name: "Broken", code: "cube([1, 2" }] });
    expect(textOf(broken)).toMatch(/^"Broken" could not be built. Nothing was changed./);
    expect(textOf(await call("show_with_model", { code: "cube([3", objects: [LID] }))).toMatch(/^The model could not be built. Nothing was changed./);
    expect(textOf(await call("show_with_model", { code: "square(3);", objects: [LID] }))).toContain("The model is a 2D design");
    expect(textOf(await call("show_with_model", { params: { w: 3 }, objects: [LID] }))).toContain("pass its `code` or `file` too");
    expect(app.viewer.state.latest).toMatchObject({ version, objects });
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
