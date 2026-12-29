import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InMemoryTransport, type Session, type StatelessClient } from "@tmcp/transport-in-memory";
import type { CallToolResult } from "tmcp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { WasmEngine } from "../src/engine/wasm-engine.js";
import { INLINE_VIEW_URI, UI_EXTENSION, UI_MIME_TYPE } from "../src/inline/inline-view.js";
import { MESH_TOOL, PREVIEW_META, type Preview } from "../src/inline/protocol.js";
import { createServer, type AppServer } from "../src/server.js";
import { loadMeshes } from "../viewer/src/inline/load.js";

const UI = { extensions: { [UI_EXTENSION]: { mimeTypes: [UI_MIME_TYPE] } } };
const small = { width: 64, height: 64 };
const textOf = (r: CallToolResult<undefined>) => r.content!.map((c) => (c.type === "text" ? c.text : "")).join("\n");
const previewOf = (r: CallToolResult<undefined>) => r._meta?.[PREVIEW_META] as Preview | undefined;

describe("3D view in the chat (MCP Apps)", () => {
  const outDir = mkdtempSync(join(tmpdir(), "s3d-inline-"));
  const opened: string[] = [];
  let app: AppServer;
  let transport: InMemoryTransport;
  /** Clients with the view, over both versions of the protocol: one says so when it connects, the other with each request. */
  let session: Session;
  let stateless: StatelessClient;
  let plain: Session;

  beforeAll(async () => {
    app = createServer({ engine: new WasmEngine(), outputDir: outDir, openUrl: (u) => opened.push(u) });
    transport = new InMemoryTransport(app.server);
    session = transport.session();
    const init = await session.initialize("2025-06-18", UI, { name: "with-view", version: "0" });
    expect(init.capabilities).toMatchObject({ extensions: { [UI_EXTENSION]: {} } });
    stateless = transport.stateless({ clientCapabilities: UI });
    plain = transport.session();
    await plain.initialize("2025-06-18", {}, { name: "without-view", version: "0" });
  });

  afterAll(async () => {
    await transport.close();
    await app.close();
    rmSync(outDir, { recursive: true, force: true });
  });

  it("links the tools that show a model to the view, and offers its own tool to the view only", async () => {
    for (const client of [session, stateless]) {
      const { tools } = await client.listTools();
      const linked = tools.filter((t) => (t._meta?.ui as { resourceUri?: string } | undefined)?.resourceUri === INLINE_VIEW_URI).map((t) => t.name);
      expect(linked.sort()).toEqual(["render", "render_multiview", "render_turntable", "show_with_model"]);
      expect(tools.find((t) => t.name === MESH_TOOL)?._meta).toEqual({ ui: { visibility: ["app"] } });
    }
  });

  it("serves the view as one page that loads nothing from elsewhere", async () => {
    const { resources } = await session.listResources();
    expect(resources).toContainEqual(expect.objectContaining({ uri: INLINE_VIEW_URI, mimeType: UI_MIME_TYPE }));
    const { contents } = await session.readResource(INLINE_VIEW_URI);
    expect(contents).toEqual([expect.objectContaining({ uri: INLINE_VIEW_URI, mimeType: UI_MIME_TYPE, _meta: { ui: { prefersBorder: true } } })]);
    const html = (contents[0] as { text: string }).text;
    expect(html.slice(0, 15)).toBe("<!DOCTYPE html>");
    // One script and one style sheet, both in the page: nothing in them ends them early.
    expect(html.match(/<\/script/gi)).toHaveLength(1);
    expect(html.match(/<style>/gi)).toHaveLength(1);
    const withoutScript = html.replace(/<script type="module">.*<\/script>/s, "");
    expect(withoutScript.length).toBeLessThan(html.length / 2);
    expect(withoutScript.match(/.{0,40}(<link|<script|@import|url\((?!["']?(data:|#|%23))).{0,40}/i)?.[0]).toBeUndefined();
  });

  it("shows a render in the chat instead of the browser, over both versions of the protocol", async () => {
    for (const [i, client] of [session, stateless].entries()) {
      const r = await client.callTool("render", { code: `cube([${10 + i}, 20, 30]);`, title: `Box ${i}`, ...small });
      expect(textOf(r)).toMatch(/The user sees this model in the chat, in 3D\..* open_viewer: http:\/\/localhost:\d+/);
      expect(textOf(r)).not.toContain("Interactive viewer");
      expect(r.content!.some((c) => c.type === "image")).toBe(true); // for the AI, and for the view if it cannot load the model
      const preview = previewOf(r)!;
      expect(preview).toMatchObject({ title: `Box ${i}`, is2D: false, size: [10 + i, 20, 30], objects: [] });
      const host = { callTool: (name: string, args?: Record<string, unknown>) => client.callTool(name, args) as Promise<object> };
      const [mesh] = await loadMeshes(host, preview);
      expect(mesh.triangles).toBe(12);
    }
    expect(opened).toEqual([]);
    expect(textOf(await session.callTool("get_version"))).toContain("Viewer: http://localhost");
  });

  it("covers the other tools that show a model", async () => {
    const code = "cube(12);";
    expect(previewOf(await session.callTool("render_multiview", { code, width: 128, height: 128 }))).toMatchObject({ size: [12, 12, 12] });
    expect(previewOf(await session.callTool("render_turntable", { code, frames: 4, width: 128, height: 128 }))).toMatchObject({ spin: true });
    const shown = await session.callTool("show_with_model", { objects: [{ name: "Pin", code: "cylinder(d=2, h=20);", position: [0, 0, 12] }], ...small });
    expect(previewOf(shown)).toMatchObject({ objects: ["Pin"] });
    expect(textOf(shown)).toContain("The user sees this model in the chat");
    const together = await session.callTool("show_with_model", { code: "cube(11);", title: "Block", objects: [{ name: "Die", code: "cube(5);", count: 2 }], ...small });
    expect(previewOf(together)).toMatchObject({ title: "Block", size: [11, 11, 11], objects: ["Die", "Die 2"] });
    expect(textOf(together)).toMatch(/^Size: 11 × 11 × 11 mm[^]*Shown with Block[^]*The user sees this model in the chat/m);
    const host = { callTool: (name: string, args?: Record<string, unknown>) => session.callTool(name, args) as Promise<object> };
    expect((await loadMeshes(host, previewOf(together)!)).map((m) => m.triangles)).toEqual([12, 12, 12]);
    expect(opened).toEqual([]);
    const failed = await session.callTool("render", { code: "cube(" });
    expect(failed.isError).toBe(true);
    expect(previewOf(failed)).toBeUndefined();
  });

  it("loads a model while the AI's next tool call is still running", async () => {
    const preview = previewOf(await session.callTool("render", { code: "cube(13);", ...small }))!;
    let rendered = false;
    const next = session.callTool("render", { code: "sphere(9, $fn = 150);", ...small }).then(() => (rendered = true));
    expect(await session.callTool(MESH_TOOL, { preview: preview.id, offset: 0 })).toMatchObject({ structuredContent: { data: expect.any(String), total: expect.any(Number) } });
    expect(rendered).toBe(false);
    await next;
  });

  it("explains that a model is gone, for the view to show", async () => {
    const r = await session.callTool(MESH_TOOL, { preview: "from an old chat", offset: 0 });
    expect(r).toMatchObject({ isError: true, content: [{ type: "text", text: expect.stringContaining("no longer in memory") }] });
  });

  it("opens the browser viewer when asked to", async () => {
    await session.callTool("open_viewer");
    expect(opened).toEqual([app.viewer.url]);
    opened.length = 0;
  });

  it("changes nothing for clients without the view", async () => {
    const { tools } = await plain.listTools();
    expect(tools.map((t) => t.name)).not.toContain(MESH_TOOL);
    expect(tools.filter((t) => t._meta)).toEqual([]);
    const { resources } = await plain.listResources();
    expect(resources.map((r) => r.uri)).not.toContain(INLINE_VIEW_URI);
    const r = await plain.callTool("render", { code: "cube(14);", ...small });
    expect(r._meta).toBeUndefined();
    expect(textOf(r)).toMatch(/Interactive viewer: http:\/\/localhost:\d+/);
    const together = await plain.callTool("show_with_model", { code: "cube(15);", objects: [{ name: "Die", code: "cube(5);", count: 2 }], ...small });
    expect(together._meta).toBeUndefined();
    expect(textOf(together)).toMatch(/Interactive viewer: http:\/\/localhost:\d+/);
  });
});

describe("3D view in the chat: without it, the browser still opens", () => {
  it("opens on the first render of a client that cannot show the model", async () => {
    const opened: string[] = [];
    const app = createServer({ engine: new WasmEngine(), outputDir: tmpdir(), openUrl: (u) => opened.push(u) });
    const transport = new InMemoryTransport(app.server);
    const [withView, without] = [transport.session(), transport.session()];
    await withView.initialize("2025-06-18", UI, { name: "with-view", version: "0" });
    await without.initialize("2025-06-18", { extensions: { [UI_EXTENSION]: { mimeTypes: ["text/uri-list"] } } }, { name: "other-pages-only", version: "0" });
    try {
      await withView.callTool("render", { code: "cube(1);", ...small });
      expect(opened).toHaveLength(0);
      await without.callTool("render", { code: "cube(2);", ...small });
      expect(opened).toHaveLength(1);
    } finally {
      await transport.close();
      await app.close();
    }
  });
});
