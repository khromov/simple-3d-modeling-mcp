import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { evaluateSource, prepareSource, type SourceInput } from "../../src/engine/source.js";
import type { Params } from "../../src/engine/types.js";
import { WasmEngine } from "../../src/engine/wasm-engine.js";
import { computeStats } from "../../src/geometry/stats.js";
import { write3mf, writeObj } from "../../src/geometry/writers.js";

// Bun does not notice when a test changes HOME.
const homeFolder = vi.hoisted(() => ({ path: undefined as string | undefined }));
vi.mock("node:os", async (original) => {
  const os = await original<typeof import("node:os")>();
  return { ...os, homedir: () => homeFolder.path ?? os.homedir() };
});

const src = (code: string) => prepareSource({ code });

describe("WasmEngine", () => {
  let engine: WasmEngine;
  const dir = mkdtempSync(join(tmpdir(), "s3d-wasm-"));

  beforeAll(() => {
    engine = new WasmEngine();
  });
  afterAll(async () => {
    await engine.dispose();
    rmSync(dir, { recursive: true, force: true });
  });

  it("evaluates a model to a mesh with the Manifold backend", async () => {
    const r = await engine.computeMesh(src("cube([10, 20, 30]);"));
    expect(r.ok).toBe(true);
    const s = computeStats(r.mesh!);
    expect(s.size).toEqual([10, 20, 30]);
    expect(s.volume).toBeCloseTo(6000, 1);
  });

  it("keeps color() information", async () => {
    const r = await engine.computeMesh(src('color("red") cube(5); translate([10,0,0]) cube(5);'));
    expect(r.ok).toBe(true);
    expect(computeStats(r.mesh!).colors).toEqual(["#ff0000"]);
  });

  it("keeps how see-through a part without a colour is", async () => {
    // OpenSCAD writes its default colour with the alpha. The preview depends on that.
    const r = await engine.computeMesh(src('color(alpha = 0.3) cube(20); translate([30, 0, 0]) color("blue") cube(5);'));
    const c = r.mesh!.colors!;
    const seen = new Set(Array.from({ length: c.length / 4 }, (_, t) => c.subarray(t * 4, t * 4 + 4).join(",")));
    expect([...seen].sort()).toEqual(["0,0,255,255", "249,215,44,76"]);
    expect(computeStats(r.mesh!).colors).toEqual(["#0000ff"]); // see-through is not a colour
  });

  it("applies parameter overrides", async () => {
    const r = await engine.computeMesh(src("size = 10; label = \"x\"; cube(size);"), { size: 20, label: "y" });
    expect(computeStats(r.mesh!).size).toEqual([20, 20, 20]);
  });

  it("passes every character of a string override on", async () => {
    const text = 'a\bb\fc\td\ne"f\\b\u0001';
    const r = await engine.validate(src("s = \"\"; echo(len(s), [for (c = s) ord(c)]);"), { s: text });
    expect(r.log).toEqual({ errors: [], warnings: [], echo: [`${text.length}, [${[...text].map((c) => c.charCodeAt(0)).join(", ")}]`] });
  });

  it("returns echo output and warnings", async () => {
    const r = await engine.computeMesh(src('echo("w", 42); cube(w);'));
    expect(r.ok).toBe(true);
    expect(r.log.echo).toEqual(['"w", 42']);
    expect(r.log.warnings.join("\n")).toMatch(/unknown variable "w"/);
  });

  it("reports parser errors with a readable file name", async () => {
    const r = await engine.computeMesh(src("cube([10, 10, 10);"));
    expect(r.ok).toBe(false);
    expect(r.log.errors[0]).toMatch(/Parser error: syntax error in file input\.scad, line 1/);
  });

  it("reports empty geometry as an error", async () => {
    const r = await engine.computeMesh(src("difference() { cube(5); cube(10); }"));
    expect(r.ok).toBe(false);
    expect(r.log.errors).toContain("ERROR: Current top level object is empty.");
  });

  it("supports text() with bundled fonts", async () => {
    const r = await engine.computeMesh(src('linear_extrude(2) text("Hi", size = 10, font = "Liberation Sans:style=Bold");'));
    expect(r.ok, r.log.errors.join("\n")).toBe(true);
    expect(computeStats(r.mesh!).size[0]).toBeGreaterThan(5);
  });

  it("loads fonts when only a bundled library calls text()", async () => {
    // BOSL2's debug_region() labels vertices with text(); the user's code never mentions text or fonts.
    const r = await engine.computeMesh(src("include <BOSL2/std.scad>\ndebug_region([square(10)]);"));
    expect(r.ok).toBe(true);
    expect(r.log.warnings.filter((w) => /Can't get font/.test(w))).toEqual([]);
  });

  it("keeps echoed strings with newlines whole", async () => {
    const r = await engine.validate(src('echo("first\\nsecond"); cube(1);')); // OpenSCAD's \n escape
    expect(r.log.echo).toEqual(['"first\nsecond"']);
  });

  it("keeps echoed strings with quotes and backslashes apart from what OpenSCAD prints after them", async () => {
    const r = await engine.computeMesh(src('echo("5\\" wide"); echo("C:\\\\parts\\\\"); echo("a\\"b\\nc"); cube(1);'));
    expect(r.log).toEqual({ errors: [], warnings: [], echo: ['"5" wide"', '"C:\\parts\\"', '"a"b\nc"'] });
    // A 2D design is evaluated more than once: each echo still comes once.
    const flat = await engine.computeMesh(src('echo("5\\" wide"); square(3);'));
    expect(flat.log.echo).toEqual(['"5" wide"']);
  });

  it("supports the bundled BOSL2 library", async () => {
    const r = await engine.computeMesh(src("include <BOSL2/std.scad>\ncuboid([30, 20, 10], rounding = 2, $fn = 16);"));
    expect(r.ok, r.log.errors.join("\n")).toBe(true);
    const s = computeStats(r.mesh!);
    expect(s.size.map(Math.round)).toEqual([30, 20, 10]);
    expect(s.volume).toBeLessThan(6000); // rounded edges remove material
  });

  it("previews 2D designs as a thin extrusion", async () => {
    const r = await engine.computeMesh(src("square([40, 20]);"));
    expect(r.ok).toBe(true);
    expect(r.is2D).toBe(true);
    expect(computeStats(r.mesh!).size).toEqual([40, 20, 1]);
  });

  it("resolves relative include/use/import for files on disk", async () => {
    mkdirSync(join(dir, "parts"), { recursive: true });
    writeFileSync(join(dir, "parts", "lib.scad"), "module part(s) { cube(s); }\n");
    writeFileSync(join(dir, "main.scad"), "use <parts/lib.scad>\npart(7);\n");
    const r = await engine.computeMesh(prepareSource({ file: join(dir, "main.scad") }));
    expect(r.ok, r.log.errors.join("\n")).toBe(true);
    expect(computeStats(r.mesh!).size).toEqual([7, 7, 7]);
  });

  it("keeps a good mesh when OpenSCAD reports an error it recovered from", async () => {
    // In these, minkowski()'s fast path fails in OpenSCAD 2026.12.22. Which shapes do changes with the build.
    for (const [shape, fn] of [["cube([30, 20, 5])", 15], ["cylinder(r = 10, h = 5, $fn = 14)", 14], ["cylinder(r1 = 6, r2 = 3, h = 5, $fn = 10)", 10]]) {
      const r = await engine.computeMesh(src(`minkowski() { ${shape}; sphere(2, $fn = ${fn}); }`));
      expect(r.ok, `${shape}: ${r.log.errors.join("\n")}`).toBe(true);
      expect(computeStats(r.mesh!).size[2]).toBeGreaterThan(8.7); // 5 mm, and nearly the sphere's 4
    }
  });

  it("finds files by their full path, from the home folder, and by names the code puts together", async () => {
    const home = join(dir, "home");
    homeFolder.path = home;
    try {
      mkdirSync(join(home, "lib"), { recursive: true });
      const stl = await engine.exportFormat(src("cube(7);"), "stl");
      for (const name of ["m.stl", "part1.stl", "lib/part2.stl"]) writeFileSync(join(home, name), stl.bytes!);
      const off = await engine.exportFormat(src("cube(7);"), "off");
      writeFileSync(join(home, "m.off"), off.bytes!);
      writeFileSync(join(home, "lib", "size.scad"), "s = 7;\n");
      writeFileSync(join(home, "lib", "cube.scad"), "include <size.scad>\nmodule part() cube(s);\nmodule load(i) import(str(\"part\", i, \".stl\"));\n");
      writeFileSync(join(home, "main.scad"), "");
      const size = async (input: SourceInput, params?: Params) => {
        const { result } = await evaluateSource(input, (s) => engine.computeMesh(s, params), (r) => r.log);
        return { size: result.mesh && computeStats(result.mesh).size, log: [...result.log.errors, ...result.log.warnings] };
      };
      const found = { size: [7, 7, 7], log: [] };
      const slashes = home.replaceAll("\\", "/"); // C:/… on Windows
      expect(await size({ code: `import("${slashes}/m.stl");` })).toEqual(found);
      expect(await size({ code: `import(${JSON.stringify(join(home, "m.stl"))});` })).toEqual(found); // C:\\… on Windows
      expect(await size({ code: `f = "${slashes}/m.off"; import(f);` })).toEqual(found);
      expect(await size({ code: `i = 1; import(str("${slashes}/part", i, ".stl"));` })).toEqual(found);
      expect(await size({ code: 'import("~/m.stl");' })).toEqual(found);
      expect(await size({ code: 'import(str("~/part", 1, ".stl"));' })).toEqual(found);
      for (const lib of [`${slashes}/lib/cube.scad`, join(home, "lib", "cube.scad"), "~/lib/cube.scad"]) {
        expect(await size({ code: `use <${lib}>\npart();` })).toEqual(found);
        expect(await size({ code: `use <${lib}>\nload(2);` })).toEqual(found);
      }
      const file = join(home, "main.scad");
      writeFileSync(file, 'i = 0; import(i == 0 ? "missing.stl" : str("part", i, ".stl"));');
      expect(await size({ file }, { i: 1 })).toEqual(found);
      const missing = await size({ file });
      expect(missing.size).toBeUndefined();
      expect(missing.log.join("\n")).toMatch(/Can't open import file '.*missing\.stl'/);
      writeFileSync(file, 'f = "m.stl"; import(f);');
      expect(await size({ file }, { f: "lib/part2.stl" })).toEqual(found);
    } finally {
      homeFolder.path = undefined;
    }
  });

  it("looks for an imported file next to the file that imports it, as OpenSCAD does", async () => {
    const folder = join(dir, "nested");
    mkdirSync(join(folder, "lib"), { recursive: true });
    const stl = (await engine.exportFormat(src("cube(7);"), "stl")).bytes!;
    writeFileSync(join(folder, "part.stl"), stl);
    writeFileSync(join(folder, "plate"), "not a model");
    const file = join(folder, "main.scad");
    const evaluate = async (main: string, lib: string) => {
      writeFileSync(file, main);
      writeFileSync(join(folder, "lib", "sub.scad"), lib);
      const { src: used, result } = await evaluateSource({ file }, (s) => engine.computeMesh(s), (r) => r.log);
      return { ok: result.ok, read: used.deps.map((d) => d.path).filter((p) => !p.endsWith(".scad")), warnings: result.log.warnings.join("\n") };
    };
    // The file is next to main.scad only: OpenSCAD does not find it from lib/, so it is not read either.
    for (const lib of ['module m() import("part.stl");\n', 'module m() { f = "part.stl"; import(f); }\n']) {
      for (const how of ["use", "include"]) {
        const r = await evaluate(`${how} <lib/sub.scad>\nm();\n`, lib);
        expect(r, `${how}: ${lib}`).toMatchObject({ ok: false, read: [] });
        expect(r.warnings).toMatch(/Can't open import file '.*lib\/part\.stl'/);
      }
    }
    expect(await evaluate("use <lib/sub.scad>\nm();\n", 'module m() import("../part.stl");\n')).toMatchObject({ ok: true, read: [join(folder, "part.stl")] });
    // An argument that is not the file is not read, and the file is still found.
    expect(await evaluate('import(convexity = "plate", file = "part.stl");\n', "")).toMatchObject({ ok: true, read: [join(folder, "part.stl")] });
  });

  it("finds files of every format by a name that only OpenSCAD knows", async () => {
    const folder = join(dir, "formats");
    mkdirSync(folder, { recursive: true });
    const cube = await engine.computeMesh(src("cube(7);"));
    writeFileSync(join(folder, "n1.3mf"), write3mf(cube.mesh!));
    writeFileSync(join(folder, "n1.obj"), writeObj(cube.mesh!));
    for (const ext of ["stl", "off"]) writeFileSync(join(folder, `n1.${ext}`), (await engine.exportFormat(src("cube(7);"), ext)).bytes!);
    for (const ext of ["svg", "dxf"]) writeFileSync(join(folder, `n1.${ext}`), (await engine.exportFormat(src("square(7);"), ext)).bytes!);
    writeFileSync(join(folder, "n1.json"), '{"s": 7}');
    writeFileSync(join(folder, "n1.dat"), "0 7\n7 0\n");
    const file = join(folder, "main.scad");
    const evaluate = async (code: string) => {
      writeFileSync(file, code);
      return (await evaluateSource({ file }, (s) => engine.computeMesh(s), (r) => r.log)).result;
    };
    for (const code of [
      ...["stl", "off", "obj", "3mf"].map((ext) => `import(str("n", 1, ".${ext}"));`),
      ...["svg", "dxf"].map((ext) => `linear_extrude(7) import(str("n", 1, ".${ext}"));`),
      'd = import(str("n", 1, ".json")); cube(d.s);',
    ]) {
      const r = await evaluate(code);
      expect(r.log, code).toEqual({ errors: [], warnings: [], echo: [] });
      for (const s of computeStats(r.mesh!).size) expect(s, code).toBeCloseTo(7, 3);
    }
    expect((await evaluate('surface(str("n", 1, ".dat"));')).log.warnings).toEqual([]);
    // validate() reads data files too, but no models.
    writeFileSync(file, 'd = import(str("n", 1, ".json")); assert(d.s == 7); w = dxf_dim(file = str("n", 1, ".dxf"), name = "w");');
    const { src: used, result } = await evaluateSource({ file }, (s) => engine.validate(s), (r) => r.log);
    expect(result.ok, result.log.errors.join("\n")).toBe(true);
    expect(used.deps.map((d) => d.path)).toEqual([join(folder, "n1.json"), join(folder, "n1.dxf")]);
  });

  it("does not hand a model what is in a hidden file", async () => {
    const folder = join(dir, "hidden");
    mkdirSync(join(folder, ".keys"), { recursive: true });
    writeFileSync(join(folder, ".keys", "token.json"), '{"token": "secret"}');
    writeFileSync(join(folder, "open.json"), '{"size": 7}');
    const slashes = folder.replaceAll("\\", "/");
    const evaluate = (code: string) => evaluateSource({ code }, (s) => engine.validate(s), (r) => r.log);
    // Written out, or put together so that only OpenSCAD knows the name.
    for (const code of [`d = import("${slashes}/.keys/token.json"); echo(d);`, `d = import(str("${slashes}/.keys/", "token", ".json")); echo(d);`]) {
      await expect(evaluate(code), code).rejects.toThrow(/token\.json is a hidden file/);
    }
    expect((await evaluate(`d = import("${slashes}/open.json"); echo(d);`)).result.log.echo).toEqual(["{ size : 7 }"]);
  });

  it("exports formats OpenSCAD writes directly", async () => {
    const svg = await engine.exportFormat(src("square([10, 5]);"), "svg");
    expect(svg.ok).toBe(true);
    expect(new TextDecoder().decode(svg.bytes)).toContain("<svg");
    const csg = await engine.exportFormat(src("cube(3);"), "csg");
    expect(csg.ok).toBe(true);
    expect(new TextDecoder().decode(csg.bytes)).toContain("cube(");
    await expect(engine.exportFormat(src("cube(3);"), "pdf")).rejects.toThrow(/cannot export "pdf"/);
    // OpenSCAD dropped AMF in its 2026.09 snapshots.
    await expect(engine.exportFormat(src("cube(3);"), "amf")).rejects.toThrow(/cannot export "amf"/);
  });

  it("validates code, including assert()", async () => {
    expect((await engine.validate(src("cube(1);"))).ok).toBe(true);
    const bad = await engine.validate(src('assert(false, "nope"); cube(1);'));
    expect(bad.ok).toBe(false);
    expect(bad.log.errors[0]).toMatch(/Assertion .* failed: "nope"/);
  });

  it("runs jobs concurrently", async () => {
    const results = await Promise.all([1, 2, 3, 4].map((n) => engine.computeMesh(src(`cube(${n});`))));
    expect(results.map((r) => computeStats(r.mesh!).size[0])).toEqual([1, 2, 3, 4]);
  });

  it("reports the OpenSCAD version", async () => {
    expect(await engine.version()).toMatch(/\d{4}\.\d{2}\.\d{2}/);
  });

  it("asks for the version again when it could not find it out", async () => {
    const flaky = new WasmEngine({ workers: 1 });
    try {
      const pool = (flaky as unknown as { pool: { run(...args: unknown[]): Promise<unknown> } }).pool;
      vi.spyOn(pool, "run").mockRejectedValueOnce(new Error("worker crashed")).mockResolvedValueOnce({ id: 1, exitCode: -1, lines: [], crash: "Out of memory" });
      expect(await flaky.version()).toBe("unknown (worker crashed)");
      // A worker that answers, but could not start OpenSCAD.
      expect(await flaky.version()).toBe("unknown (Out of memory)");
      expect(await flaky.version()).toMatch(/\d{4}\.\d{2}\.\d{2}/);
    } finally {
      await flaky.dispose();
    }
  });

  it("ends the jobs that are running or waiting when it is disposed", async () => {
    const other = new WasmEngine({ workers: 1 });
    const slow = "function f(n, a = 0) = n == 0 ? a : f(n - 1, a + 1); echo(f(1e9)); cube(1);";
    const jobs = [slow, "cube(1);"].map((code) => other.computeMesh(src(code)));
    await new Promise((r) => setTimeout(r, 300));
    await other.dispose();
    for (const r of await Promise.all(jobs)) expect(r).toMatchObject({ ok: false, log: { errors: ["ERROR: Engine disposed"] } });
  });

  it("enforces a timeout and recovers afterwards", async () => {
    const fast = new WasmEngine({ timeoutMs: 1000, workers: 1 });
    try {
      const slow = await fast.computeMesh(src("function f(n, a = 0) = n == 0 ? a : f(n - 1, a + 1); echo(f(1e9)); cube(1);"));
      expect(slow.ok).toBe(false);
      expect(slow.log.errors[0]).toMatch(/Timed out after 1s/);
      const after = await fast.computeMesh(src("cube(2);"));
      expect(after.ok).toBe(true);
      // validate asks for at most 30 s, but never more than the engine's own timeout.
      const slowCheck = await fast.validate(src("function f(n, a = 0) = n == 0 ? a : f(n - 1, a + 1); echo(f(1e9)); cube(1);"));
      expect(slowCheck.ok).toBe(false);
      expect(slowCheck.log.errors[0]).toMatch(/Timed out after 1s/);
    } finally {
      await fast.dispose();
    }
  });
});
