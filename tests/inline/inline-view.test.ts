import { describe, expect, it, vi } from "vitest";
import type { Mesh } from "../../src/geometry/mesh.js";
import { computeStats } from "../../src/geometry/stats.js";
import { PreviewStore, supportsInlineView, UI_EXTENSION, UI_MIME_TYPE } from "../../src/inline/inline-view.js";
import { MESH_TOOL } from "../../src/inline/protocol.js";
import type { PlacedObject } from "../../src/lab/objects.js";
import { ViewerState } from "../../src/viewer/viewer-state.js";
import { Host, type HostEvents } from "../../viewer/src/inline/host.js";
import { loadMeshes } from "../../viewer/src/inline/load.js";
import { box, lShape } from "../helpers/meshes.js";

const version = (mesh: Mesh, state = new ViewerState()) => state.addVersion({ mesh, stats: computeStats(mesh), title: "Part" }).entry;
const object = (name: string, mesh: Mesh): PlacedObject => ({ name, mesh, key: name, color: "#303338", mass: { mass: 1, center: [0, 0, 0], inertia: [1, 1, 1] } as unknown as PlacedObject["mass"], held: true, entry: 0, anywhere: false });

/** The view's connection to a store, as if a client passed the tool calls on. */
function connectedTo(store: PreviewStore) {
  const callTool = vi.fn(async (_name: string, args: Record<string, unknown> = {}) => {
    try {
      return { structuredContent: await store.read(args.preview as string, args.offset as number) };
    } catch (e) {
      return { isError: true, content: [{ type: "text", text: (e as Error).message }] };
    }
  });
  return { callTool };
}

describe("inline view: which clients have it", () => {
  it("goes by the page type in the MCP Apps extension", () => {
    expect(supportsInlineView({ extensions: { [UI_EXTENSION]: { mimeTypes: [UI_MIME_TYPE] } } })).toBe(true);
    expect(supportsInlineView({ extensions: { [UI_EXTENSION]: { mimeTypes: ["text/uri-list"] } } })).toBe(false);
    expect(supportsInlineView({ extensions: { [UI_EXTENSION]: {} } })).toBe(false);
    expect(supportsInlineView({})).toBe(false);
    expect(supportsInlineView(undefined)).toBe(false);
  });
});

describe("inline view: loading a model", () => {
  it("gets the model and the objects shown with it", async () => {
    const store = new PreviewStore();
    const state = new ViewerState();
    const entry = version(lShape(), state);
    state.setObjects(entry, [object("Pen", box([0, 0, 0], [1, 2, 3], [255, 0, 0]))]);
    const preview = store.add(entry);
    expect(preview).toMatchObject({ title: "Part", is2D: false, objects: ["Pen"] });

    const [model, pen, ...rest] = await loadMeshes(connectedTo(store), preview);
    expect(rest).toEqual([]);
    expect(model.triangles).toBe(36);
    expect(pen.triangles).toBe(12);
    expect(Math.max(...pen.positions)).toBe(3);
    expect(Array.from(pen.colors.subarray(0, 3))).toEqual([1, 0, 0]);
  });

  it("loads a large model in pieces that every client lets through", async () => {
    // Random corners hardly compress.
    const corners = 60_000;
    const mesh: Mesh = { positions: Float32Array.from({ length: corners * 3 }, () => Math.random() * 100), indices: Uint32Array.from({ length: corners }, (_, i) => i) };
    const store = new PreviewStore();
    const client = connectedTo(store);
    const [model] = await loadMeshes(client, store.add(version(mesh)));
    expect(model.positions).toEqual(mesh.positions);
    expect(client.callTool.mock.calls.length).toBeGreaterThan(1);
    for (const { value } of client.callTool.mock.results) expect(JSON.stringify(await value).length).toBeLessThan(1024 * 1024);
  });

  it("keeps showing what the result was about when the objects change", async () => {
    const store = new PreviewStore();
    const state = new ViewerState();
    const entry = version(box([0, 0, 0], [1, 1, 1]), state);
    state.setObjects(entry, [object("Pen", lShape())]);
    const before = store.add(entry);
    state.setObjects(entry, []);
    const after = store.add(entry);
    expect(after.id).not.toBe(before.id);
    expect(await loadMeshes(connectedTo(store), before)).toHaveLength(2);
    expect(await loadMeshes(connectedTo(store), after)).toHaveLength(1);
  });

  it("explains why an old model cannot be loaded, also after a restart of the server", async () => {
    const state = new ViewerState();
    const store = new PreviewStore(2);
    const [first, second, third] = [1, 2, 3].map((size) => store.add(version(box([0, 0, 0], [size, size, size]), state)));
    await expect(loadMeshes(connectedTo(store), first)).rejects.toThrow("no longer in memory");
    expect(await loadMeshes(connectedTo(store), second)).toHaveLength(1);

    const restarted = new PreviewStore();
    restarted.add(version(lShape()));
    await expect(loadMeshes(connectedTo(restarted), third)).rejects.toThrow("no longer in memory");
  });
});

describe("inline view: talking to the client", () => {
  function setUp() {
    const sent: Record<string, any>[] = [];
    const events = { oncontext: vi.fn(), onresult: vi.fn(), oncancelled: vi.fn(), onteardown: vi.fn() } satisfies HostEvents;
    const host = new Host((message) => sent.push(message), events);
    const receive = (message: object) => host.receive({ jsonrpc: "2.0", ...message });
    return { host, sent, events, receive };
  }

  it("introduces itself, and is ready only after the client has answered", async () => {
    const { host, sent, events, receive } = setUp();
    const connected = host.connect();
    expect(sent).toEqual([
      { jsonrpc: "2.0", id: 1, method: "ui/initialize", params: { protocolVersion: "2026-01-26", appInfo: expect.objectContaining({ name: expect.any(String), version: expect.any(String) }), appCapabilities: { availableDisplayModes: ["inline", "fullscreen"] } } },
    ]);
    receive({ id: 1, result: { hostCapabilities: { serverTools: {} }, hostContext: { theme: "dark", displayMode: "inline" } } });
    await connected;
    expect(host.canCallTools).toBe(true);
    expect(events.oncontext).toHaveBeenCalledWith({ theme: "dark", displayMode: "inline" });
    expect(sent[1]).toMatchObject({ method: "ui/notifications/initialized" });

    receive({ method: "ui/notifications/host-context-changed", params: { theme: "light" } });
    expect(events.oncontext).toHaveBeenLastCalledWith({ theme: "light", displayMode: "inline" });
  });

  it("calls tools, and passes on how the call it belongs to ended", async () => {
    const { host, sent, events, receive } = setUp();
    const [good, bad] = [host.callTool(MESH_TOOL, { offset: 0 }), host.callTool("open_viewer")];
    expect(sent[0]).toMatchObject({ method: "tools/call", params: { name: MESH_TOOL, arguments: { offset: 0 } } });
    receive({ id: sent[1].id, error: { code: -32000, message: "Denied" } });
    receive({ id: sent[0].id, result: { content: [] } });
    await expect(good).resolves.toEqual({ content: [] });
    await expect(bad).rejects.toThrow("Denied");

    receive({ method: "ui/notifications/tool-result", params: { isError: true } });
    receive({ method: "ui/notifications/tool-cancelled", params: {} });
    expect(events.onresult).toHaveBeenCalledWith({ isError: true });
    expect(events.oncancelled).toHaveBeenCalledOnce();
  });

  it("shows the size that the client chose, not the one it asked for", async () => {
    const { host, sent, events, receive } = setUp();
    const changed = host.setDisplayMode("fullscreen");
    receive({ id: sent[0].id, result: { mode: "inline" } });
    await changed;
    expect(events.oncontext).toHaveBeenLastCalledWith({ displayMode: "inline" });
  });

  it("answers the client's requests, and ignores what is not for it", () => {
    const { host, sent, events, receive } = setUp();
    receive({ id: 7, method: "ui/resource-teardown", params: {} });
    receive({ id: "a", method: "ping" });
    receive({ id: 8, method: "tools/list" });
    expect(events.onteardown).toHaveBeenCalledOnce();
    expect(sent).toEqual([
      { jsonrpc: "2.0", id: 7, result: {} },
      { jsonrpc: "2.0", id: "a", result: {} },
      { jsonrpc: "2.0", id: 8, error: expect.objectContaining({ code: -32601 }) },
    ]);
    receive({ id: 99, result: {} });
    host.receive("setImmediate$0" as never);
    host.receive(null as never);
    expect(sent).toHaveLength(3);
  });
});
