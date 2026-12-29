import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InMemoryTransport, type Session } from "@tmcp/transport-in-memory";
import type { CallToolResult } from "tmcp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { WasmEngine } from "../src/engine/wasm-engine.js";
import { createServer, type AppServer } from "../src/server.js";

type Result = CallToolResult<undefined>;
const textsOf = (r: Result) => (r.content ?? []).filter((c) => c.type === "text").map((c) => (c as { text: string }).text);
const textOf = (r: Result) => textsOf(r).join("\n");

const V1 = "// First try\ncube([w, 20, 5]); // ```";
const V2 = "// Second try\ncube([60, 20, 8]);";

describe("reading earlier versions with stress_setup", () => {
  const outDir = mkdtempSync(join(tmpdir(), "s3d-history-"));
  let app: AppServer;
  let transport: InMemoryTransport;
  let session: Session;

  const call = async (name: string, args: Record<string, unknown> | undefined = {}) => {
    const result = await session.callTool(name, args);
    if (!result) throw new Error(`tools/call ${name} returned a JSON-RPC error instead of a result`);
    return result;
  };
  const render = (args: Record<string, unknown>) => call("render", { ...args, width: 64, height: 64 });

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

  it("asks for a model first", async () => {
    const r = await call("stress_setup", { version: 1 });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toBe("There is no model yet. Render one first.");
  });

  it("gives back a version's code and params as they were", async () => {
    await render({ code: V1, params: { w: 40 } });
    await render({ code: V2 });
    const r = await call("stress_setup", { version: 1 });
    expect(r.isError).toBeFalsy();
    const [about, code] = textsOf(r);
    expect(code).toBe(V1);
    expect(about).toMatch(/^Model: First try \(v1\)\nSize: 40 × 20 × 5 mm/);
    expect(about).toContain("Rendered with these `params`: w=40");
  });

  it("does not give an old version the setup of a newer one", async () => {
    await call("stress_test", { code: V2, supports: [{ at: { side: "left" }, kind: "fixed" }], loads: [{ at: { side: "right" }, force: [0, 0, -2] }], quality: "fast" });
    const [first] = textsOf(await call("stress_setup", { version: 1 }));
    expect(first).toContain("No force test was set up for this version.");
    expect(app.viewer.lab.existingSetup(1)).toBeUndefined();
    const [second] = textsOf(await call("stress_setup", { version: 2 }));
    expect(second).toContain("Held: left side (fixed)");
    expect(second).toContain("Last result:");
  });

  it("lists the versions, and which one the user is looking at", async () => {
    expect(textOf(await call("stress_setup"))).toContain("- v2 Second try (newest, the one the user is looking at)\n- v1 First try\n");
    const page = new WebSocket(app.viewer.url!.replace("http", "ws"));
    await new Promise((resolve) => page.once("open", resolve));
    page.send(JSON.stringify({ type: "request-model", version: 1 }));
    await expect.poll(() => app.viewer.focused?.version).toBe(1);
    const text = textOf(await call("stress_setup"));
    expect(text).toMatch(/^Model: First try \(v1\)/);
    expect(text).toContain("- v2 Second try (newest)\n- v1 First try (the one the user is looking at)\n");
    page.terminate();
    // The page shows v1 with the last setup, which was made for v2.
    expect(text).toContain("Held: left side (fixed)");
    expect(textOf(await call("stress_setup", { version: 1 }))).toContain("No force test was set up for this version.");
  });

  it("names the versions there are when asked for another", async () => {
    const r = await call("stress_setup", { version: 9 });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toContain("There is no version 9 in the history, which has v1 to v2.");
    expect((await call("stress_setup", { version: 0 })).isError).toBe(true);
  });

  it("says what a file's code leaves out, and shows no force test for a 2D design", async () => {
    const file = join(outDir, "plate.scad");
    writeFileSync(file, "square([30, 10]);");
    await render({ file });
    writeFileSync(file, "circle(4);");
    const [about, code] = textsOf(await call("stress_setup", { version: 3 }));
    expect(code).toBe("square([30, 10]);");
    expect(about).toContain(`Rendered from the file ${file}, which may have changed since.`);
    expect(about).toContain("2D design: 30 × 10 mm");
    expect(about).not.toMatch(/force test|stress_test/);
  });

  it("keeps the folder of a file from the page", async () => {
    expect(await (await fetch(`${app.viewer.url}/source/3`)).json()).toEqual({ code: "square([30, 10]);", file: "plate.scad" });
  });

  it("does not return code that is too large for a tool result", async () => {
    const file = join(outDir, "points.scad");
    writeFileSync(file, `cube(3);\n${"// 0123456789\n".repeat(160_000)}`);
    await render({ file });
    const r = await call("stress_setup", { version: 4 });
    expect(r.isError).toBeFalsy();
    expect(r.content).toHaveLength(1);
    expect(textOf(r)).toContain("Size: 3 × 3 × 3 mm");
    expect(textOf(r)).toContain(`Rendered from the file ${file}, which may have changed since.\n\nIts code is too large to return (2240009 bytes).`);
  });

  it("knows the file of a model that came with its objects", async () => {
    const file = join(outDir, "tray.scad");
    writeFileSync(file, "cube([w, 30, 4]);");
    await call("show_with_model", { file, params: { w: 50 }, objects: [{ name: "Die", code: "cube(8);", count: 2 }], width: 64, height: 64 });
    const [about, code] = textsOf(await call("stress_setup", { version: 5 }));
    expect(code).toBe("cube([w, 30, 4]);");
    expect(about).toContain(`Rendered from the file ${file}, which may have changed since.`);
    expect(about).toContain("Rendered with these `params`: w=50");
    expect(await (await fetch(`${app.viewer.url}/source/5`)).json()).toMatchObject({ file: "tray.scad" });
  });

  it("still takes a call without any arguments", async () => {
    const r = await session.callTool("stress_setup", undefined as never);
    expect(r?.isError).toBeFalsy();
    expect(textOf(r!)).toMatch(/\| pla \| /);
    const tool = (await session.listTools()).tools.find((t) => t.name === "stress_setup")!;
    expect(tool.inputSchema).toMatchObject({ type: "object", properties: { version: { type: "integer" } } });
    expect(tool.inputSchema).not.toHaveProperty("required");
  });
});
