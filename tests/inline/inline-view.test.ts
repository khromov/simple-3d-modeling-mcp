import { existsSync, mkdtempSync, readdirSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Mesh } from "../../src/geometry/mesh.js";
import { computeStats } from "../../src/geometry/stats.js";
import { PreviewStore, supportsInlineView, UI_EXTENSION, UI_MIME_TYPE, viewerRuns } from "../../src/inline/inline-view.js";
import { MESH_TOOL } from "../../src/inline/protocol.js";
import type { PlacedObject } from "../../src/lab/objects.js";
import { ViewerState } from "../../src/viewer/viewer-state.js";
import { Host, type HostEvents } from "../../viewer/src/inline/host.js";
import { loadMeshes } from "../../viewer/src/inline/load.js";
import { box, lShape } from "../helpers/meshes.js";

const version = (mesh: Mesh, state = new ViewerState()) => state.addVersion({ mesh, stats: computeStats(mesh), title: "Part" }).entry;
const object = (name: string, mesh: Mesh): PlacedObject => ({ name, mesh, key: name, color: "#303338", mass: { mass: 1, center: [0, 0, 0], inertia: [1, 1, 1] } as unknown as PlacedObject["mass"], held: true, entry: 0, anywhere: false });

const dirs: string[] = [];
/** A folder for the files of a store, which is not there yet. */
function newDir() {
  dirs.push(mkdtempSync(join(tmpdir(), "s3d-previews-")));
  return join(dirs.at(-1)!, "previews");
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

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
    const store = new PreviewStore(30, newDir());
    const state = new ViewerState();
    const entry = version(lShape(), state);
    state.setObjects(entry, [object("Pen", box([0, 0, 0], [1, 2, 3], [255, 0, 0]))]);
    const preview = await store.add(entry);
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
    const dir = newDir(), store = new PreviewStore(30, dir);
    const preview = await store.add(version(mesh));
    // From memory, and in another process from the file.
    for (const client of [connectedTo(store), connectedTo(new PreviewStore(30, dir))]) {
      const [model] = await loadMeshes(client, preview);
      expect(model.positions).toEqual(mesh.positions);
      expect(client.callTool.mock.calls.length).toBeGreaterThan(1);
      for (const { value } of client.callTool.mock.results) expect(JSON.stringify(await value).length).toBeLessThan(1024 * 1024);
    }
  });

  it("keeps showing what the result was about when the objects change", async () => {
    const store = new PreviewStore(30, newDir());
    const state = new ViewerState();
    const entry = version(box([0, 0, 0], [1, 1, 1]), state);
    state.setObjects(entry, [object("Pen", lShape())]);
    const before = await store.add(entry);
    state.setObjects(entry, []);
    const after = await store.add(entry);
    expect(after.id).not.toBe(before.id);
    expect(await loadMeshes(connectedTo(store), before)).toHaveLength(2);
    expect(await loadMeshes(connectedTo(store), after)).toHaveLength(1);
  });

  it("explains why an old model cannot be loaded", async () => {
    const state = new ViewerState(), dir = newDir();
    const store = new PreviewStore(2, dir);
    const previews = [];
    for (const size of [1, 2, 3]) {
      previews.push(await store.add(version(box([0, 0, 0], [size, size, size]), state)));
      // As if they were made one after the other: file times can be too coarse to tell.
      for (const name of readdirSync(dir)) utimesSync(join(dir, name), new Date(), new Date(statSync(join(dir, name)).mtimeMs - 1000));
    }
    expect(readdirSync(dir)).toHaveLength(2);
    for (const other of [store, new PreviewStore(2, dir)]) {
      await expect(loadMeshes(connectedTo(other), previews[0])).rejects.toThrow("no longer in memory");
      expect(await loadMeshes(connectedTo(other), previews[1])).toHaveLength(1);
    }
  });

  it("loads a model that another process made, also after that one has ended, but never a different one", async () => {
    const dir = newDir();
    const theirs = await new PreviewStore(30, dir).add(version(lShape()));
    const other = new PreviewStore(30, dir);
    await other.add(version(box([0, 0, 0], [1, 1, 1]))); // has the same number there
    expect((await loadMeshes(connectedTo(other), theirs))[0].triangles).toBe(36);
    // Not from elsewhere on the disk, whatever the client asks for.
    for (const id of ["../secret", `${theirs.id}/../../secret`, theirs.id.replace("/", "_")]) await expect(other.read(id, 0)).rejects.toThrow("no longer in memory");
  });

  it("shares models with nobody but the user, and throws them away after a week", async () => {
    const dir = newDir(), store = new PreviewStore(30, dir), state = new ViewerState();
    await store.add(version(lShape(), state));
    const [old] = readdirSync(dir).map((name) => join(dir, name));
    if (process.platform !== "win32") expect([dir, old].map((path) => statSync(path).mode & 0o777)).toEqual([0o700, 0o600]);
    const lastMonth = new Date(Date.now() - 30 * 24 * 3600 * 1000);
    utimesSync(old, lastMonth, lastMonth);
    await store.add(version(box([0, 0, 0], [1, 1, 1]), state));
    expect(existsSync(old)).toBe(false);
    expect(readdirSync(dir)).toHaveLength(1);
  });

  it("keeps the model it just saved, also when the others seem to be newer", async () => {
    const dir = newDir(), state = new ViewerState(), store = new PreviewStore(2, dir);
    for (const size of [1, 2]) await store.add(version(box([0, 0, 0], [size, size, size]), state));
    const later = new Date(Date.now() + 3600 * 1000); // the clock was set back
    for (const name of readdirSync(dir)) utimesSync(join(dir, name), later, later);
    const preview = await new PreviewStore(2, dir).add(version(lShape()));
    expect(readdirSync(dir)).toHaveLength(2);
    expect(await loadMeshes(connectedTo(new PreviewStore(2, dir)), preview)).toHaveLength(1);
  });

  it("clears up what an interrupted save left, but not what another process is writing", async () => {
    const dir = newDir(), store = new PreviewStore(30, dir), state = new ViewerState();
    await store.add(version(lShape(), state));
    const [left, current] = ["1", "2"].map((n) => join(dir, `${n.repeat(8)}-1111-1111-1111-111111111111_1.0.gz.tmp`));
    for (const path of [left, current]) writeFileSync(path, "part");
    const yesterday = new Date(Date.now() - 24 * 3600 * 1000);
    utimesSync(left, yesterday, yesterday);
    await store.add(version(box([0, 0, 0], [1, 1, 1]), state));
    expect([left, current].map((path) => existsSync(path))).toEqual([false, true]);
  });

  it.skipIf(process.platform === "win32")("clears up the rest when another process was faster with one of the files", async () => {
    const dir = newDir(), state = new ViewerState(), store = new PreviewStore(1, dir);
    await store.add(version(lShape(), state));
    symlinkSync(join(dir, "gone"), join(dir, "00000000-1111-1111-1111-111111111111_1.0.gz")); // listed, but not there
    await store.add(version(box([0, 0, 0], [1, 1, 1]), state));
    expect(readdirSync(dir).filter((name) => existsSync(join(dir, name)))).toHaveLength(1);
  });

  it("still shows models when it cannot write files", async () => {
    const store = new PreviewStore(30, join(process.execPath, "previews")); // inside a file
    expect(await loadMeshes(connectedTo(store), await store.add(version(lShape())))).toHaveLength(1);
  });
});

describe("inline view: which viewer the button opens", () => {
  it("takes a viewer that is busy for one that runs, and one that is gone for gone", async () => {
    const busy = createServer(() => {}); // a render can keep it from answering for seconds
    await new Promise<void>((r) => busy.listen(0, "127.0.0.1", r));
    const url = `http://localhost:${(busy.address() as AddressInfo).port}`;
    try {
      expect(await viewerRuns(url, 100)).toBe(true);
    } finally {
      busy.closeAllConnections();
      await new Promise((r) => busy.close(r));
    }
    expect(await viewerRuns(url, 100)).toBe(false);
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
