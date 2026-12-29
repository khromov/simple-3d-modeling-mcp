/**
 * The Try it table of several pages with the real server between them, from the AI's tool call to
 * what lies on each page's table. Only what draws and what needs a web worker is stood in for.
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import RAPIER from "@dimforge/rapier3d-simd-compat";
import { InMemoryTransport, type Session } from "@tmcp/transport-in-memory";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { WebSocket } from "ws";
import { WasmEngine } from "../../src/engine/wasm-engine.js";
import { DEFAULT_PRINT } from "../../src/lab/materials.js";
import { createServer, type AppServer } from "../../src/server.js";
import { decodeViewerMesh } from "../../viewer/src/lib/mesh.js";
import type { ModelUpdate, ServerMessage } from "../../viewer/src/lib/protocol.js";
import { EMPTY, TablePlay, type Snapshot } from "../../viewer/src/table/play.js";

vi.mock("../../viewer/src/table/stage.js", () => ({
  TableStage: class {
    canvas = { style: {}, addEventListener() {}, setPointerCapture() {}, ownerDocument: { addEventListener() {} } };
    view = [0, 1, 0];
    target = [0, 0];
    addModel() {}
    addObject() {}
    remove() {}
    setPose() {}
    setThread() {}
    setArrow() {}
    setRing() {}
    frame() {}
    resetView() {}
    dispose() {}
    project() {}
  },
}));

vi.mock("../../viewer/src/table/shapes.js", async () => {
  const { default: R } = await import("@dimforge/rapier3d-simd-compat");
  const { buildCollisionShape } = await import("../../src/physics/world.js");
  return {
    ShapeBuilder: class {
      async build(positions: Float32Array) {
        return buildCollisionShape(R, { positions });
      }
      dispose() {}
    },
  };
});

describe("the table in several pages of one viewer", () => {
  const outDir = mkdtempSync(join(tmpdir(), "s3d-pages-"));
  let app: AppServer;
  let transport: InMemoryTransport;
  let session: Session;
  let pages: Page[] = [];

  /**
   * Not "localhost": where that is 127.0.0.1 first and ::1 second, Node gives each a fraction of a second to connect.
   * Server and pages share this process, which is busy for longer than that on a slow machine, and the request fails.
   */
  const address = () => app.viewer.url!.replace("localhost", "127.0.0.1");

  /** Does what the page does with the server's messages (App.svelte, connection.svelte.ts and TableMode.svelte). */
  class Page {
    last: Snapshot = EMPTY;
    readonly #ws = new WebSocket(address().replace("http", "ws"), { origin: address() });
    readonly #play = new TablePlay(
      (snapshot) => (this.last = snapshot),
      () => {},
      (change) => this.#ws.send(JSON.stringify({ type: "table-change", change })),
      (version) => `Version ${version}`,
    );
    #latest = 0;
    /** Models on their way: until they are here, the table shows the one before. */
    loading = 0;

    constructor() {
      pages.push(this);
      this.#ws.on("message", (data) => {
        const message = JSON.parse(String(data)) as ServerMessage;
        if (message.type === "table") void this.#play.arrange(message.contents);
        if (message.type === "model-update") {
          this.loading++;
          void this.#follow(message).finally(() => this.loading--);
        }
      });
    }

    async #follow(info: ModelUpdate) {
      const request = ++this.#latest;
      const load = async (path: string) => decodeViewerMesh(await (await fetch(path)).arrayBuffer());
      const [mesh, ...meshes] = await Promise.all([`/mesh/${info.version}`, ...info.objects.map((_, i) => `/mesh/${info.version}/${i}`)].map(load));
      if (request !== this.#latest) return;
      await this.#play.follow(
        { version: info.version, title: info.title, mesh, objects: info.objects.map((o, i) => ({ ...o, mesh: meshes[i] })), revision: info.objectsRevision },
        { settings: DEFAULT_PRINT, friction: 0.3 },
      );
    }

    get names() {
      return this.last.things.map((t) => (t.holds.length > 0 ? `${t.name} with ${t.holds.join(", ")}` : t.name)).sort();
    }
    remove(name: string) {
      this.#play.remove(this.last.things.find((t) => t.name === name)!.id);
    }
    copy(name: string) {
      this.#play.duplicate(this.last.things.find((t) => t.name === name)!.id);
    }
    close() {
      this.#ws.terminate();
      this.#play.dispose();
      pages = pages.filter((p) => p !== this);
    }
  }

  const show = async (args: Record<string, unknown>) => {
    const r = await session.callTool("show_with_model", { width: 64, height: 64, ...args });
    expect(r!.isError).toBeFalsy();
  };
  /** What every open page has on its table in the end, with nothing left to do and nothing to complain about. */
  const all = async (names: string[]) => {
    await vi.waitFor(() => {
      for (const page of pages) {
        // Together, so that a page that is stuck says why.
        expect({ names: page.names, loading: page.loading, working: page.last.working, problem: page.last.problem }).toEqual({ names, loading: 0, working: null, problem: null });
      }
    }, { timeout: 20_000 });
    expect(pages.length).toBeGreaterThan(1);
  };

  beforeAll(async () => {
    // The page loads the engine once; two loads at a time would leave the table with the wrong one.
    await RAPIER.init();
    app = createServer({ engine: new WasmEngine(), outputDir: outDir, openUrl: () => {} });
    await app.viewer.start();
    transport = new InMemoryTransport(app.server);
    session = transport.session();
    await session.initialize("2025-06-18", {}, { name: "test", version: "0" });
    // The page's addresses are relative to the viewer's. A connection for each request, also because this process is
    // busy for seconds at a time: a kept one can be past its time when it is used again, and is then reset.
    const { fetch } = globalThis;
    vi.stubGlobal("fetch", (path: string, init?: RequestInit) =>
      fetch(new URL(path, address()), { ...init, headers: { origin: address(), connection: "close" } }).catch((e) => {
        throw new Error(`${init?.method ?? "GET"} ${path}: ${e.cause?.code ?? e.message}`, { cause: e }); // "fetch failed" alone says nothing
      }),
    );
  });
  afterEach(() => {
    for (const page of pages) page.close();
  });
  afterAll(async () => {
    vi.unstubAllGlobals();
    session.close();
    await transport.close();
    await app.close();
    rmSync(outDir, { recursive: true, force: true });
  });

  const BOX = "difference() { cube([60, 60, 20]); translate([3, 3, 3]) cube([54, 54, 20]); }";
  const DICE = { name: "Die", code: "cube(12);", count: 3 };

  it("has three of a kind from one call in each page, and takes just the one off that was removed in one of them", async () => {
    const [a, b] = [new Page(), new Page()];
    await show({ code: BOX, title: "Box", objects: [DICE] });
    await all(["Box", "Die", "Die 2", "Die 3"]);
    a.remove("Die 2");
    await all(["Box", "Die", "Die 3"]);
    b.copy("Die 3");
    await all(["Box", "Die", "Die 3", "Die 3"]);
    // After a reload too.
    b.close();
    new Page();
    await all(["Box", "Die", "Die 3", "Die 3"]);
    // The next version takes the objects over, without the one that was taken off. New objects are all there.
    await session.callTool("render", { code: BOX.replace("20]", "25]"), title: "Higher box", width: 64, height: 64 });
    await all(["Die", "Die 3", "Die 3", "Higher box"]);
    await show({ objects: [DICE] });
    await all(["Die", "Die 2", "Die 3", "Higher box"]);
  });

  it("puts the model back with what it holds when one call brings both, also when it is the same model", async () => {
    const phone = (height: number) => ({ name: "Phone", code: `cube([50, 50, ${height}]);`, position: [5, 5, 3.1], weight_g: 185 });
    const [a, b] = [new Page(), new Page()];
    await show({ code: BOX, title: "Tray", objects: [] });
    await all(["Tray"]);
    const deeper = BOX.replace("20]", "30]");
    for (const height of [8, 9]) {
      a.remove(a.last.things[0].name);
      await all([]);
      const before = app.viewer.state.latest!.version;
      await show({ code: deeper, title: "Case", objects: [phone(height)] });
      await all(["Case with Phone"]);
      expect(app.viewer.state.latest!.version).toBe(height === 8 ? before + 1 : before);
    }
    b.remove("Case");
    await all([]);
  });
});
