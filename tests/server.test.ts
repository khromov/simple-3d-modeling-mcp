import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InMemoryTransport, type Session } from "@tmcp/transport-in-memory";
import type { CallToolResult, InitializeResult } from "tmcp";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { WasmEngine } from "../src/engine/wasm-engine.js";
import { decodePng } from "../src/rendering/png.js";
import { createServer, enforceInlineLimit, MAX_INLINE_BYTES, type AppServer } from "../src/server.js";

type Result = CallToolResult<undefined>;
const contentOf = (r: Result) => r.content ?? [];
const textOf = (r: Result) => contentOf(r).filter((c) => c.type === "text").map((c) => (c as { text: string }).text).join("\n");
const imageOf = (r: Result) => {
  const img = contentOf(r).find((c) => c.type === "image") as { data: string } | undefined;
  return img ? Buffer.from(img.data, "base64") : undefined;
};

/** Connects an in-memory MCP client session to the server and runs the initialize handshake. */
async function connect(app: AppServer) {
  const transport = new InMemoryTransport(app.server);
  const session = transport.session();
  const init = await session.initialize("2025-06-18", {}, { name: "test", version: "0" });
  return { transport, session, init };
}

describe("MCP server", () => {
  const outDir = mkdtempSync(join(tmpdir(), "s3d-server-"));
  const opened: string[] = [];
  const engine = new WasmEngine();
  let app: AppServer;
  let transport: InMemoryTransport;
  let session: Session;
  let init: InitializeResult;

  /** The in-memory client resolves JSON-RPC errors to undefined; tool calls must never produce one. */
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const result = await session.callTool(name, args);
    if (!result) throw new Error(`tools/call ${name} returned a JSON-RPC error instead of a result`);
    return result;
  };

  beforeAll(async () => {
    app = createServer({ engine, outputDir: outDir, openUrl: (u) => opened.push(u) });
    ({ transport, session, init } = await connect(app));
  });

  afterAll(async () => {
    session.close();
    await transport.close();
    await app.close();
    rmSync(outDir, { recursive: true, force: true });
  });

  it("lists tools with titles and annotations, and provides instructions", async () => {
    const { tools } = await session.listTools();
    const byName = Object.fromEntries(tools.map((t) => [t.name, t]));
    expect(Object.keys(byName).sort()).toEqual(
      ["cheatsheet", "export", "get_version", "library_docs", "list_libraries", "open_viewer", "physics_test", "read_scad_file", "render", "render_multiview", "render_turntable", "save_scad_file", "show_with_model", "stress_setup", "stress_test", "switch_viewer_tab", "validate"].sort(),
    );
    expect(byName.render.title).toBe("Render preview");
    expect(byName.render.annotations?.readOnlyHint).toBe(true);
    expect(byName.export.annotations?.readOnlyHint).toBe(false);
    expect(byName.render.inputSchema.properties).toHaveProperty("file");
    expect(byName.get_version.inputSchema).toMatchObject({ type: "object", properties: {} });
    // Input-side schemas, as the MCP SDK sent them: unknown keys are stripped, not rejected.
    expect(byName.render.inputSchema).toMatchObject({ $schema: "http://json-schema.org/draft-07/schema#", type: "object" });
    expect(byName.render.inputSchema).not.toHaveProperty("additionalProperties");
    expect(init.capabilities).toMatchObject({ tools: {}, resources: {} });
    expect(init.instructions).toMatch(/OpenSCAD/);
    // What a render is in the Try it tab, and what to use instead for separate things.
    for (const about of [byName.render.description, byName.switch_viewer_tab.description, init.instructions]) {
      expect(about).toMatch(/one render is one rigid body/i);
      expect(about).toContain("show_with_model");
    }
  });

  it("serves the cheatsheet as a markdown resource", async () => {
    const { resources } = await session.listResources();
    expect(resources).toEqual([expect.objectContaining({ uri: "openscad://cheatsheet", name: "cheatsheet", mimeType: "text/markdown" })]);
    const { contents } = await session.readResource("openscad://cheatsheet");
    expect(contents[0]).toMatchObject({ uri: "openscad://cheatsheet", mimeType: "text/markdown" });
    expect((contents[0] as { text: string }).text).toContain("BOSL2");
  });

  it("looks up BOSL2", async () => {
    expect(textOf(await call("library_docs", { query: "threaded_rod" }))).toContain("include <BOSL2/threading.scad>");
    expect(textOf(await call("library_docs", { query: "worm gear" }))).toContain("- worm_gear() — ");
    expect((await call("library_docs", { query: " " })).isError).toBe(true);
  });

  it("render returns an image, dimensions and echo output, and opens the viewer once", async () => {
    const r = await call("render", { code: '// Test block\necho("w", 40);\ncube([40, 20, 10]);', width: 320, height: 240 });
    expect(r.isError).toBeFalsy();
    expect(decodePng(imageOf(r)!).width).toBe(320);
    const t = textOf(r);
    expect(t).toContain("Size: 40 × 20 × 10 mm");
    expect(t).toContain('"w", 40');
    expect(t).toMatch(/Interactive viewer: http:\/\/localhost:\d+/);
    expect(app.viewer.state.latest?.title).toBe("Test block");
    expect(app.viewer.state.latest?.source).toEqual({ code: '// Test block\necho("w", 40);\ncube([40, 20, 10]);' });

    await call("render", { code: "cube(3);", width: 64, height: 64 });
    expect(opened).toHaveLength(1);
  });

  it("re-renders cached geometry without re-evaluating", async () => {
    const code = "sphere(5, $fn = 24);";
    await call("render", { code, width: 64, height: 64 });
    const again = await call("render", { code, width: 64, height: 64, view: "top" });
    expect(textOf(again)).toContain("cached (no re-evaluation)");
  });

  it("returns OpenSCAD's real error message with a hint", async () => {
    const syntax = await call("render", { code: "cube([10, 10, 10);" });
    expect(syntax.isError).toBe(true);
    expect(textOf(syntax)).toMatch(/Parser error: syntax error in file input\.scad, line 1/);
    expect(textOf(syntax)).toMatch(/Hint: Check for a missing semicolon/);
    const empty = await call("render", { code: "difference() { cube(5); cube(10); }" });
    expect(textOf(empty)).toMatch(/top level object is empty[\s\S]*Hint: The model produced no geometry/);
  });

  it("hints at bundled libraries when an include is missing", async () => {
    const r = await call("render", { code: "include <MCAD/boxes.scad>\nroundedBox([10, 10, 10], 2, true);" });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toMatch(/Can't find include file 'MCAD\/boxes\.scad'[\s\S]*Hint: Relative paths only resolve when rendering with `file`, from the folder of the file that uses them\. Bundled libraries: BOSL2/);
  });

  it("reports bad parameter names as input errors", async () => {
    const r = await call("render", { code: "cube(1);", params: { "bad-name": 1 } });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toBe('Invalid parameter name "bad-name" (must be an OpenSCAD identifier)');
  });

  it("validates inputs", async () => {
    expect(textOf(await call("render", { code: "cube(1);", view: "sideways" }))).toMatch(/Invalid view/);
    expect(textOf(await call("render", {}))).toMatch(/Provide OpenSCAD source/);
    const tooBig = await call("render", { code: "cube(1);", width: 100000 });
    expect(tooBig.isError).toBe(true);
  });

  it("render_multiview returns a labelled grid and its layout", async () => {
    const r = await call("render_multiview", { code: "cube([10, 20, 30]);", width: 128, height: 128 });
    expect(decodePng(imageOf(r)!).width).toBe(258);
    expect(textOf(r)).toContain("Layout: row 1 col 1: front (ortho)");
    const two = await call("render_multiview", { code: "cube(1);", views: ["iso", "bottom"], width: 128, height: 128 });
    expect(textOf(two)).toContain("perspective; row 1 col 2: bottom (ortho)");
  });

  it("render_turntable returns an animated PNG", async () => {
    const r = await call("render_turntable", { code: "cube(5);", frames: 4, width: 128, height: 128 });
    expect(imageOf(r)!.includes(Buffer.from("acTL"))).toBe(true);
  });

  it("render_turntable views from below, and rejects negative elevations", async () => {
    const small = { code: "cube(5);", frames: 4, width: 128, height: 128 };
    expect((await call("render_turntable", { ...small, elevation: 125 })).isError).toBeFalsy();
    expect((await call("render_turntable", { ...small, elevation: -55 })).isError).toBe(true);
  });

  it("stops a turntable that would be too large, and says how many frames fit", async () => {
    // 1,600 blocks in scattered colours compress badly: about 200 KB per 1024 px frame.
    const code =
      "for (i = [0:39], j = [0:39]) color([((i * 37 + j * 11) % 17) / 16, ((i * 13 + j * 29) % 19) / 18, ((i * 7 + j * 23) % 13) / 12])" +
      " translate([i * 1.5, j * 1.5, 0]) cube([1.2, 1.2, 1 + (i * 7 + j * 13) % 9]);";
    const r = await call("render_turntable", { code, frames: 72, width: 1024, height: 1024 });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toMatch(
      /^A 72-frame 1024×1024 turntable of this model would be about [\d.]+ MB, over the 2 MB limit for inline images \(stopped after \d+ frames\)\. Use \d+ frames or fewer at 1024×1024, or a smaller width\/height\.$/,
    );
  });

  it("rejects cameras without a direction", async () => {
    const r = await call("render", { code: "cube(1);", view: "1,1,1,1,1,1" });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toMatch(/the eye and the center are the same point/);
  });

  it("exports to the output folder without overwriting", async () => {
    const code = 'color("red") cube(10);';
    const a = await call("export", { code, format: "3mf", title: "Red cube" });
    expect(a.isError).toBeFalsy();
    const first = join(outDir, "Red-cube.3mf");
    expect(existsSync(first)).toBe(true);
    expect(textOf(a)).toContain(first);
    expect(contentOf(a).find((c) => c.type === "resource_link")).toMatchObject({ name: "Red-cube.3mf", mimeType: "model/3mf" });

    await call("export", { code, format: "3mf", title: "Red cube" });
    expect(existsSync(join(outDir, "Red-cube-1.3mf"))).toBe(true);

    await call("export", { code, path: "Red-cube.3mf", overwrite: true });
    expect(existsSync(join(outDir, "Red-cube-2.3mf"))).toBe(false);
  });

  it("runs parallel tool calls one at a time, in the order they were sent", async () => {
    // Two models exported under one name: both files are kept.
    const sizes = [11, 12, 13];
    await Promise.all(sizes.map((size) => call("export", { code: `cube(${size});`, path: "parallel.stl" })));
    const widths = ["parallel.stl", "parallel-1.stl", "parallel-2.stl"].map((name) => {
      const stl = readFileSync(join(outDir, name));
      return Math.max(...Array.from({ length: stl.readUInt32LE(80) }, (_, t) => stl.readFloatLE(84 + t * 50 + 12)));
    });
    expect(widths).toEqual(sizes);

    // Two saves to one path: the second is refused.
    const file = join(outDir, "parallel.scad");
    const saves = await Promise.all([21, 22].map((size) => call("save_scad_file", { path: file, code: `cube(${size});` })));
    expect(saves.map((r) => !!r.isError)).toEqual([false, true]);
    expect(readFileSync(file, "utf8")).toBe("cube(21);");

    // A render sent right after a save shows what was saved.
    const [, render] = await Promise.all([
      call("save_scad_file", { path: file, code: "cube(23);", overwrite: true }),
      call("render", { file, width: 64, height: 64 }),
    ]);
    expect(textOf(render)).toContain("Size: 23 × 23 × 23 mm");

    // The viewer ends on the model that was sent last, even when the one before it is slower.
    await Promise.all([
      call("render", { code: "sphere(9, $fn = 120);", title: "Slow", width: 64, height: 64 }),
      call("render", { code: "cube(24);", title: "Quick", width: 64, height: 64 }),
    ]);
    expect(app.viewer.state.latest?.title).toBe("Quick");
  });

  it("never runs two OpenSCAD jobs at once for parallel tool calls", async () => {
    const run = engine.run.bind(engine);
    let running = 0;
    let most = 0;
    const spy = vi.spyOn(engine, "run").mockImplementation(async (job) => {
      most = Math.max(most, ++running);
      try {
        return await run(job);
      } finally {
        running--;
      }
    });
    try {
      await Promise.all([31, 32, 33].map((size) => call("validate", { code: `cube(${size});` })));
      expect(spy).toHaveBeenCalledTimes(3);
      expect(most).toBe(1);
    } finally {
      spy.mockRestore();
    }
  });

  it("validates code with data files whose names it puts together", async () => {
    const file = join(outDir, "config.scad");
    writeFileSync(join(outDir, "config1.json"), '{"size": 30}');
    writeFileSync(file, 'c = import(str("config", 1, ".json")); assert(c.size == 30); cube(c.size);');
    expect(textOf(await call("validate", { file }))).toBe("Code is valid — no errors.");
    expect(textOf(await call("render", { file, width: 64, height: 64 }))).toContain("Size: 30 × 30 × 30 mm");
  });

  it("infers the format from the path and rejects mismatches", async () => {
    const target = join(outDir, "nested", "part.stl");
    const r = await call("export", { code: "cube(2);", path: target });
    expect(r.isError).toBeFalsy();
    expect(readFileSync(target).length).toBe(84 + 12 * 50); // binary STL
    expect(textOf(await call("export", { code: "cube(1);", path: "x.3mf", format: "stl" }))).toMatch(/Make them match/);
  });

  it("embeds small files only on request", async () => {
    const r = await call("export", { code: "cube(1);", format: "stl", embed: true, title: "embedded" });
    const res = contentOf(r).find((c) => c.type === "resource") as { resource: { blob: string } };
    expect(Buffer.from(res.resource.blob, "base64").length).toBe(84 + 12 * 50);
  });

  it("writes but does not embed files over the inline limit", async () => {
    // ~3.7 MB STL: big enough to overflow tmcp's base64 check if it were embedded.
    const r = await call("export", { code: "sphere(10, $fn = 280);", format: "stl", embed: true, title: "big sphere" });
    expect(r.isError).toBeFalsy();
    expect(contentOf(r).some((c) => c.type === "resource")).toBe(false);
    expect(textOf(r)).toContain(`(Not embedded: larger than ${MAX_INLINE_BYTES / 1024 / 1024} MB.)`);
    expect(readFileSync(join(outDir, "big-sphere.stl")).length).toBeGreaterThan(MAX_INLINE_BYTES);
  });

  it("turns oversized inline images into isError results", () => {
    const png = (bytes: number) => ({ type: "image" as const, data: Buffer.alloc(bytes).toString("base64"), mimeType: "image/png" });
    const small = { content: [png(1024), { type: "text" as const, text: "ok" }] };
    expect(enforceInlineLimit(small)).toBe(small);
    const big = enforceInlineLimit({ content: [png(MAX_INLINE_BYTES + 3), { type: "text" as const, text: "summary" }] });
    expect(big.isError).toBe(true);
    expect(textOf(big)).toMatch(/image is 2\.0 MB, over the 2 MB limit[\s\S]*smaller width\/height/);
  });

  it("exports 2D designs as SVG and refuses mesh formats for them", async () => {
    const svg = await call("export", { code: "square([20, 10]);", format: "svg", title: "plate" });
    expect(readFileSync(join(outDir, "plate.svg"), "utf8")).toContain("<svg");
    expect(svg.isError).toBeFalsy();
    expect(textOf(await call("export", { code: "square([20, 10]);", format: "stl" }))).toMatch(/This is a 2D design/);
  });

  it("saves, reads and renders .scad files with relative includes", async () => {
    const lib = await call("save_scad_file", { path: "proj/parts/lib.scad", code: "module part(s) { cube(s); }\n" });
    expect(lib.isError).toBeFalsy();
    await call("save_scad_file", { path: "proj/main.scad", code: "use <parts/lib.scad>\npart(6);\n" });
    const main = join(outDir, "proj", "main.scad");
    expect(textOf(await call("read_scad_file", { path: main }))).toContain("part(6)");
    expect(textOf(await call("save_scad_file", { path: main, code: "cube(1);" }))).toMatch(/already exists/);
    const r = await call("render", { file: main, width: 64, height: 64 });
    expect(textOf(r)).toContain("Size: 6 × 6 × 6 mm");
    expect(app.viewer.state.latest?.title).toBe("main");
    expect(app.viewer.state.latest?.source).toMatchObject({ code: "use <parts/lib.scad>\npart(6);\n", file: "main.scad" });

    await call("render", { file: main, params: { s: 4 }, width: 64, height: 64 });
    expect(app.viewer.state.latest?.source?.params).toEqual(["s=4"]);
  });

  it("does not let a model read a hidden file", async () => {
    const home = mkdtempSync(join(tmpdir(), "s3d-home-"));
    try {
      mkdirSync(join(home, ".keys"));
      const token = join(home, ".keys", "token.json");
      writeFileSync(token, '{"token": "s3cr3t"}');
      for (const tool of ["render", "validate"]) {
        const r = await call(tool, { code: `d = import(${JSON.stringify(token)}); echo(d); cube(1);` });
        expect(r.isError, tool).toBe(true);
        expect(textOf(r), tool).toMatch(/token\.json is a hidden file/);
        expect(textOf(r), tool).not.toContain("s3cr3t");
      }
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("only reads .scad files", async () => {
    writeFileSync(join(outDir, "secret.txt"), "x");
    expect(textOf(await call("read_scad_file", { path: join(outDir, "secret.txt") }))).toMatch(/not a .scad file/);
    expect(textOf(await call("save_scad_file", { path: join(outDir, "x.sh"), code: "rm -rf /" }))).toMatch(/must end in .scad/);
  });

  // Making a link needs a privilege on Windows.
  const itWithLinks = process.platform === "win32" ? it.skip : it;

  itWithLinks("does not write through a link that points nowhere unless told to overwrite", async () => {
    const elsewhere = mkdtempSync(join(tmpdir(), "s3d-elsewhere-"));
    try {
      symlinkSync(join(elsewhere, "a.stl"), join(outDir, "link.stl"));
      const first = await call("export", { code: "cube(1);", path: "link.stl" });
      expect(textOf(first)).toContain(join(outDir, "link-1.stl"));

      // A numbered name can be such a link too.
      writeFileSync(join(outDir, "taken.stl"), "x");
      symlinkSync(join(elsewhere, "b.stl"), join(outDir, "taken-1.stl"));
      expect(textOf(await call("export", { code: "cube(1);", path: "taken.stl" }))).toContain(join(outDir, "taken-2.stl"));

      symlinkSync(join(elsewhere, "c.scad"), join(outDir, "link.scad"));
      const saved = await call("save_scad_file", { path: "link.scad", code: "cube(1);" });
      expect(saved.isError).toBe(true);
      expect(textOf(saved)).toMatch(/already exists/);
      expect(readdirSync(elsewhere)).toEqual([]);

      // Asked to overwrite, it writes where the link points, as any program does.
      expect((await call("save_scad_file", { path: "link.scad", code: "cube(1);", overwrite: true })).isError).toBeFalsy();
      expect(readdirSync(elsewhere)).toEqual(["c.scad"]);
    } finally {
      rmSync(elsewhere, { recursive: true, force: true });
    }
  });

  it("says what is wrong with a path that is a folder, or has a file in the way", async () => {
    const folder = join(outDir, "folder.scad");
    mkdirSync(folder);
    for (const r of [
      await call("read_scad_file", { path: folder }),
      await call("save_scad_file", { path: folder, code: "cube(1);" }),
      await call("save_scad_file", { path: folder, code: "cube(1);", overwrite: true }),
    ]) {
      expect(r.isError).toBe(true);
      expect(textOf(r)).toBe(`${folder} is a folder, not a file.`);
    }

    writeFileSync(join(outDir, "blocker"), "x");
    for (const r of [
      await call("export", { code: "cube(1);", path: "blocker/part.stl" }),
      await call("save_scad_file", { path: "blocker/part.scad", code: "cube(1);" }),
    ]) {
      expect(r.isError).toBe(true);
      expect(textOf(r)).toMatch(/^Could not write .*blocker.part\.\w+: E[A-Z]+: /);
    }
  });

  // Nothing is out of bounds for root, and Windows has no such permission bits.
  const itWithPermissions = process.platform === "win32" || process.getuid?.() === 0 ? it.skip : it;

  itWithPermissions("says so when it may not read or write a file", async () => {
    const locked = join(outDir, "locked.scad");
    writeFileSync(locked, "cube(1);");
    chmodSync(locked, 0o000);
    const lockedFolder = join(outDir, "locked");
    mkdirSync(lockedFolder, { mode: 0o500 });
    try {
      for (const read of [await call("read_scad_file", { path: locked }), await call("render", { file: locked }), await call("validate", { file: locked })]) {
        expect(read.isError).toBe(true);
        expect(textOf(read)).toMatch(/^Could not read .*locked\.scad: EACCES: permission denied/);
      }
      for (const r of [
        await call("save_scad_file", { path: locked, code: "cube(2);", overwrite: true }),
        await call("export", { code: "cube(1);", path: "locked/part.stl" }),
      ]) {
        expect(r.isError).toBe(true);
        expect(textOf(r)).toMatch(/^Could not write .*: EACCES: permission denied/);
      }
    } finally {
      chmodSync(locked, 0o600);
      chmodSync(lockedFolder, 0o700);
    }
  });

  it("puts an export into the folder that the path names", async () => {
    const slash = await call("export", { code: "cube(1);", path: "into/", title: "Peg" });
    expect(textOf(slash)).toContain(`to ${join(outDir, "into", "Peg.stl")} `);
    const existing = await call("export", { code: "cube(1);", path: join(outDir, "into"), format: "3mf", title: "Peg" });
    expect(textOf(existing)).toContain(`to ${join(outDir, "into", "Peg.3mf")} `);
    // "." and ".." are folders too, also when the folder is not there yet.
    expect(textOf(await call("export", { code: "cube(1);", path: "fresh/.", title: "Peg" }))).toContain(`to ${join(outDir, "fresh", "Peg.stl")} `);
    expect(textOf(await call("export", { code: "cube(1);", path: "fresh/sub/..", title: "Pin" }))).toContain(`to ${join(outDir, "fresh", "Pin.stl")} `);
    // A dot in a folder's name is not a format.
    mkdirSync(join(outDir, "v1.2"));
    expect(textOf(await call("export", { code: "cube(1);", path: "v1.2", title: "Peg" }))).toContain(`to ${join(outDir, "v1.2", "Peg.stl")} `);
    expect(readdirSync(outDir).filter((name) => name.startsWith("."))).toEqual([]);
  });

  it("names a model after the comment on its first line, and not after code", async () => {
    const exported = async (code: string) => /to (.+) \(/.exec(textOf(await call("export", { code })))?.[1].slice(outDir.length + 1);
    expect(await exported("// Cable clip\ncube(1);")).toBe("Cable-clip.stl");
    expect(await exported("//\ncube([1, 2, 3]);")).toMatch(/^Model(-\d+)?\.stl$/);
  });

  it("gives exports names that are not hidden, and not a device on Windows", async () => {
    const exported = async (args: Record<string, unknown>) => /to (.+) \(/.exec(textOf(await call("export", { code: "cube(1);", ...args })))?.[1].slice(outDir.length + 1);
    expect(await exported({ title: ".." })).toMatch(/^model(-\d+)?\.stl$/i);
    expect(await exported({ title: ".plan." })).toBe("plan.stl");
    expect(await exported({ title: "CON" })).toBe("CON_.stl");
    expect(await exported({ title: "aux.v2" })).toBe("aux_.v2.stl");
    expect(await exported({ title: "console" })).toBe("console.stl");
    expect(await exported({ path: "dotted." })).toBe("dotted.stl");
  });

  it("allows inline images and files of exactly the limit", () => {
    const file = (bytes: number) => ({
      content: [{ type: "resource" as const, resource: { uri: "file:///part.stl", mimeType: "model/stl", blob: Buffer.alloc(bytes).toString("base64") } }],
    });
    for (const bytes of [MAX_INLINE_BYTES - 2, MAX_INLINE_BYTES - 1, MAX_INLINE_BYTES]) expect(enforceInlineLimit(file(bytes)).isError).toBeFalsy();
    expect(enforceInlineLimit(file(MAX_INLINE_BYTES + 1)).isError).toBe(true);
  });

  it("validate reports assert failures and echo output", async () => {
    expect(textOf(await call("validate", { code: 'echo("ok"); cube(1);' }))).toMatch(/Code is valid[\s\S]*"ok"/);
    const bad = await call("validate", { code: 'assert(false, "too thin");' });
    expect(bad.isError).toBe(true);
    expect(textOf(bad)).toMatch(/too thin/);
  });

  it("describes the engine and libraries", async () => {
    const v = textOf(await call("get_version"));
    expect(v).toMatch(/Engine: WASM/);
    expect(v).toMatch(/Backend: Manifold/);
    expect(v).toContain(`Export folder: ${outDir}`);
    expect(textOf(await call("list_libraries"))).toMatch(/BOSL2 v2\.\d+\.\d+ — include <BOSL2\/std\.scad>/);
    expect(textOf(await call("cheatsheet"))).toContain("BOSL2");
  });

  it("open_viewer opens the browser explicitly", async () => {
    const before = opened.length;
    const r = await call("open_viewer");
    expect(textOf(r)).toMatch(/http:\/\/localhost:\d+/);
    expect(opened.length).toBe(before + 1);
  });
});

describe("MCP server with auto-open disabled", () => {
  it("never opens the browser on render", async () => {
    const opened: string[] = [];
    const app = createServer({ engine: new WasmEngine(), outputDir: tmpdir(), autoOpenViewer: false, openUrl: (u) => opened.push(u) });
    const { transport, session } = await connect(app);
    const r = await session.callTool("render", { code: "cube(1);", width: 64, height: 64 });
    expect(textOf(r)).toMatch(/Interactive viewer: http/);
    expect(opened).toEqual([]);
    session.close();
    await transport.close();
    await app.close();
  });
});
