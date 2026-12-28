import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InMemoryTransport, type Session } from "@tmcp/transport-in-memory";
import type { CallToolResult } from "tmcp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { WasmEngine } from "../src/engine/wasm-engine.js";
import { createServer, type AppServer } from "../src/server.js";

type Result = CallToolResult<undefined>;
const textOf = (r: Result) => (r.content ?? []).filter((c) => c.type === "text").map((c) => (c as { text: string }).text).join("\n");

const SHELF = "cube([60, 20, 5]);";

describe("switch_viewer_tab", () => {
  const outDir = mkdtempSync(join(tmpdir(), "s3d-tab-"));
  const opened: string[] = [];
  let app: AppServer;
  let transport: InMemoryTransport;
  let session: Session;

  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const result = await session.callTool(name, args);
    if (!result) throw new Error(`tools/call ${name} returned a JSON-RPC error instead of a result`);
    return result;
  };

  /** A page. `received()` returns what arrived so far, after a round trip that puts everything sent before it in. */
  async function openPage() {
    const ws = new WebSocket(app.viewer.url!.replace("http", "ws"));
    const seen: Array<{ type: string; mode?: string }> = [];
    ws.on("message", (data) => seen.push(JSON.parse(data.toString())));
    await new Promise((resolve) => ws.once("open", resolve));
    const received = async () => {
      const pong = new Promise((resolve) => ws.once("pong", resolve));
      ws.ping();
      await pong;
      return seen;
    };
    return {
      tabs: async () => (await received()).filter((m) => m.type === "show-mode").map((m) => m.mode),
      types: async () => (await received()).map((m) => m.type),
      close: async () => {
        const closed = new Promise((resolve) => ws.once("close", resolve));
        ws.close();
        await closed;
      },
    };
  }

  beforeAll(async () => {
    app = createServer({ engine: new WasmEngine(), outputDir: outDir, openUrl: (u) => opened.push(u) });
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

  it("asks for a model before the tabs that need one", async () => {
    const r = await call("switch_viewer_tab", { tab: "stress" });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toMatch(/no model yet.*Render the model first/);
  });

  it("leaves the tab alone when tests run, and switches it when asked", async () => {
    await call("render", { code: SHELF, width: 64, height: 64 });
    const page = await openPage();
    await call("stress_test", { code: SHELF, supports: [{ at: { side: "left" }, kind: "fixed" }], loads: [{ at: { side: "right" }, force: [0, 0, -2] }], quality: "fast" });
    await call("physics_test", { code: SHELF, test: "stand" });
    expect(await page.types()).toContain("stress-status"); // the result did get there
    expect(await page.tabs()).toEqual([]);

    expect(textOf(await call("switch_viewer_tab", { tab: "stress" }))).toBe("The viewer now shows the Stress tab.");
    await call("switch_viewer_tab", { tab: "try_it" });
    await call("switch_viewer_tab", { tab: "model" });
    expect(await page.tabs()).toEqual(["stress", "table", "model"]);
    await page.close();
  });

  it("opens no browser, but keeps the tab for the next page only", async () => {
    await expect.poll(() => app.viewer.showTab("model")).toBe(false); // the server has noticed that the page closed
    const before = opened.length;
    await call("switch_viewer_tab", { tab: "try_it" });
    const r = await call("switch_viewer_tab", { tab: "stress" });
    expect(r.isError).toBeFalsy();
    expect(textOf(r)).toMatch(/not open in a browser.*start on the Stress tab.*open_viewer/);
    expect(opened).toHaveLength(before);

    const first = await openPage();
    expect(await first.tabs()).toEqual(["stress"]);
    const second = await openPage();
    expect(await second.tabs()).toEqual([]);
    await Promise.all([first.close(), second.close()]);
  });

  it("explains that 2D designs only have the Model tab", async () => {
    await call("render", { code: "square(10);", width: 64, height: 64 });
    const r = await call("switch_viewer_tab", { tab: "try_it" });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toMatch(/2D design.*only the Model tab/);
    expect((await call("switch_viewer_tab", { tab: "model" })).isError).toBeFalsy();
  });
});
