import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WebSocket } from "ws";
import { computeStats } from "../../src/geometry/stats.js";
import type { PlacedObject } from "../../src/lab/objects.js";
import { looseKey, type TableChange, type TableContents } from "../../src/physics/table-contents.js";
import { buildSlicerCommand, slicerFileFormat, ViewerServer } from "../../src/viewer/viewer-server.js";
import { box, lShape } from "../helpers/meshes.js";

function rawGet(url: string, path: string, headers: Record<string, string>): Promise<number> {
  const { port } = new URL(url);
  return new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port, path, headers }, (res) => {
      res.resume();
      resolve(res.statusCode ?? 0);
    });
    req.on("error", reject);
    req.end();
  });
}

describe("ViewerServer", () => {
  let server: ViewerServer | null = null;
  afterEach(async () => {
    await server?.stop();
    server = null;
  });

  const push = (s: ViewerServer, title = "Test") => {
    const mesh = lShape();
    return s.pushModel({ mesh, stats: computeStats(mesh), title, key: title });
  };

  it("starts once on a random localhost port and serves the page", async () => {
    server = new ViewerServer();
    const [a, b] = await Promise.all([server.start(), server.start()]);
    expect(a).toMatch(/^http:\/\/localhost:\d+$/);
    expect(b).toBe(a);
    const res = await fetch(a);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/html");
    expect(res.headers.get("cache-control")).toBe("no-cache");
    const csp = res.headers.get("content-security-policy") ?? "";
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("script-src 'self' 'wasm-unsafe-eval';"); // WebAssembly for the physics engine, but no eval()
    expect(csp).not.toContain("unsafe-inline");
    const html = await res.text();
    expect(html).toMatch(/<script type="module"[^>]* src="\/assets\/[^"]+\.js"/);
    expect(html).not.toMatch(/https?:\/\//); // everything is served locally
  });

  it("serves the page's bundled scripts and styles (three.js included)", async () => {
    server = new ViewerServer();
    const url = await server.start();
    const html = await (await fetch(url)).text();
    const assets = [...html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map((m) => m[1]);
    expect(assets.some((a) => a.endsWith(".js"))).toBe(true);
    expect(assets.some((a) => a.endsWith(".css"))).toBe(true);
    for (const path of assets) {
      const res = await fetch(url + path);
      expect(res.status, path).toBe(200);
      expect(res.headers.get("content-type"), path).toMatch(path.endsWith(".js") ? /javascript/ : /text\/css/);
      expect(res.headers.get("cache-control"), path).toContain("immutable");
      expect(res.headers.get("x-content-type-options"), path).toBe("nosniff");
      if (path.endsWith(".js")) expect(await res.text()).toContain("Three.js Authors"); // MIT notice kept
    }
    for (const path of ["/assets/../../package.json", "/assets/%2e%2e/%2e%2e/package.json", "/assets/", "/vendor/three/three.module.js"]) {
      expect(await rawGet(url, path, { Host: new URL(url).host }), path).toBe(404);
    }
  });

  it("explains a missing page build, and picks up builds and rebuilds without a restart", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "viewer-ui-"));
    const uiDir = join(tmp, "viewer-ui");
    const build = (hash: string) => {
      rmSync(uiDir, { recursive: true, force: true });
      mkdirSync(join(uiDir, "assets"), { recursive: true });
      writeFileSync(join(uiDir, "index.html"), `<script type="module" src="/assets/index-${hash}.js"></script>`);
      writeFileSync(join(uiDir, "assets", `index-${hash}.js`), `console.log("${hash}")`);
    };
    try {
      server = new ViewerServer({ uiDir });
      const url = await server.start();
      const missing = await fetch(url);
      expect(missing.status).toBe(503);
      expect(await missing.text()).toContain("npm run build");

      build("aaa");
      expect(await (await fetch(url)).text()).toContain("index-aaa.js");
      expect(await (await fetch(`${url}/assets/index-aaa.js`)).text()).toContain("aaa");

      build("bbb");
      expect(await (await fetch(url)).text()).toContain("index-bbb.js");
      expect((await fetch(`${url}/assets/index-bbb.js`)).status).toBe(200);
      expect((await fetch(`${url}/assets/index-aaa.js`)).status).toBe(200); // served from memory: same hash, same bytes

      rmSync(uiDir, { recursive: true, force: true });
      expect((await fetch(url)).status).toBe(503);
      expect((await fetch(`${url}/assets/index-ccc.js`)).status).toBe(404);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("rejects requests with a foreign Host header (DNS rebinding)", async () => {
    server = new ViewerServer();
    const url = await server.start();
    const port = new URL(url).port;
    expect(await rawGet(url, "/", { Host: "evil.example" })).toBe(403);
    expect(await rawGet(url, "/", { Host: `127.0.0.1:${port}` })).toBe(200);
  });

  it("rejects WebSocket connections from other origins", async () => {
    server = new ViewerServer();
    const url = await server.start();
    const connect = (options: ConstructorParameters<typeof WebSocket>[2]) => {
      const ws = new WebSocket(url.replace("http", "ws"), options);
      return new Promise<number>((resolve) => {
        ws.on("unexpected-response", (_req, res) => resolve(res.statusCode ?? 0));
        ws.on("open", () => {
          ws.close();
          resolve(101);
        });
      });
    };
    expect(await connect({ origin: "https://evil.example" })).not.toBe(101);
    expect(await connect({ headers: { Origin: "" } })).not.toBe(101); // as for a POST: an Origin that is there must be ours
    expect(await connect({ origin: url })).toBe(101);
    expect(await connect({})).toBe(101); // a program, not a web page
  });

  it("rejects cross-origin POSTs to the slicer endpoint", async () => {
    server = new ViewerServer();
    const url = await server.start();
    push(server);
    const res = await fetch(`${url}/open-in-slicer/1?slicer=prusa`, { method: "POST", headers: { Origin: "https://evil.example" } });
    expect(res.status).toBe(403);
    const bad = await fetch(`${url}/open-in-slicer/1?slicer=nope`, { method: "POST" });
    expect(bad.status).toBe(400);
  });

  it("hands the slicer a file in a folder of its own, where nobody else can put a link first", async () => {
    // The system's temporary folder, for this test: on Linux it is shared by everyone on the computer.
    const tmp = mkdtempSync(join(tmpdir(), "viewer-slicer-"));
    const names = ["TMPDIR", "TEMP", "TMP"] as const;
    const before = names.map((name) => process.env[name]);
    for (const name of names) process.env[name] = tmp;
    let made: string | undefined;
    try {
      // Where the file used to go. Someone else could have made that folder, with a link in it.
      const known = join(tmp, "sketchpad-3d-model-mcp", "slicer");
      const victim = join(tmp, "victim.txt");
      writeFileSync(victim, "keep me");
      mkdirSync(known, { recursive: true });
      if (process.platform !== "win32") symlinkSync(victim, join(known, "Test-v1.3mf"));

      const launched: string[][] = [];
      server = new ViewerServer({ launch: async (cmd, args) => void launched.push([cmd, ...args]) });
      const url = await server.start();
      push(server);
      expect((await fetch(`${url}/open-in-slicer/1?slicer=prusa`, { method: "POST" })).status).toBe(200);
      const file = launched[0].at(-1)!;
      made = dirname(file);
      expect(basename(file)).toBe("Test-v1.3mf"); // the slicer shows this name
      expect(readFileSync(file).readUInt32LE(0)).toBe(0x04034b50);
      expect(readFileSync(victim, "utf8")).toBe("keep me");
      expect(made).not.toBe(known);
      if (process.platform !== "win32") expect(statSync(made).mode & 0o077).toBe(0); // closed to other users

      // The same folder for the next one, and a new one when the system has cleared it away meanwhile.
      expect((await fetch(`${url}/open-in-slicer/1`, { method: "POST" })).status).toBe(200);
      expect(launched[1].at(-1)).toBe(join(made, "Test-v1.stl"));
      rmSync(made, { recursive: true });
      expect((await fetch(`${url}/open-in-slicer/1`, { method: "POST" })).status).toBe(200);
      made = dirname(launched[2].at(-1)!);
      expect(statSync(launched[2].at(-1)!).size).toBeGreaterThan(84);
    } finally {
      names.forEach((name, i) => (before[i] === undefined ? delete process.env[name] : (process.env[name] = before[i])));
      if (made) rmSync(made, { recursive: true, force: true });
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("starts no program for a slicer that is not on its list", async () => {
    const launched: string[][] = [];
    server = new ViewerServer({ launch: async (cmd, args) => void launched.push([cmd, ...args]) });
    const url = await server.start();
    push(server);
    for (const slicer of ["nope", "toString", "constructor", "__proto__"]) {
      expect((await fetch(`${url}/open-in-slicer/1?slicer=${slicer}`, { method: "POST" })).status, slicer).toBe(400);
    }
    expect(launched).toEqual([]);
  });

  it("tells pages which versions are left when the oldest one makes room", async () => {
    server = new ViewerServer({ maxVersions: 2 });
    const url = await server.start();
    const ws = new WebSocket(url.replace("http", "ws"), { origin: url });
    const messages: any[] = [];
    ws.on("message", (d) => messages.push(JSON.parse(String(d))));
    await new Promise<void>((resolve) => ws.on("open", () => resolve()));
    for (const title of ["A", "B", "C"]) push(server, title);
    await expect.poll(() => messages.some((m) => m.type === "model-update" && m.version === 3)).toBe(true);
    // What the page lists after these messages, as in viewer/src/lib/connection.svelte.ts.
    let listed: number[] = [];
    for (const m of messages) {
      if (m.type === "model-history") listed = m.versions.map((v: { version: number }) => v.version);
      else if (m.type === "model-update" && !listed.includes(m.version)) listed.push(m.version);
    }
    expect(listed).toEqual(server.state.getHistory().map((v) => v.version));
    expect(listed).toEqual([2, 3]);
    ws.close();
  });

  it("stays stopped when it is stopped while it starts", async () => {
    server = new ViewerServer();
    const starting = server.start();
    await server.stop();
    const url = await starting;
    expect(server.isRunning).toBe(false);
    expect(server.url).toBeNull();
    await expect(fetch(url)).rejects.toThrow();
  });

  it("notifies WebSocket clients with stats and serves the mesh", async () => {
    server = new ViewerServer();
    const url = await server.start();
    const ws = new WebSocket(url.replace("http", "ws"), { origin: url });
    const messages: any[] = [];
    ws.on("message", (d) => messages.push(JSON.parse(String(d))));
    await new Promise<void>((resolve) => ws.on("open", () => resolve()));

    push(server, "Bracket");
    await new Promise((r) => setTimeout(r, 100));
    const update = messages.find((m) => m.type === "model-update");
    expect(update).toMatchObject({ version: 1, title: "Bracket" });
    expect(update.stats.size).toEqual([30, 25, 30]);
    expect(update.stlBase64).toBeUndefined(); // mesh is fetched over HTTP, not pushed as base64
    ws.close();

    const mesh = Buffer.from(await (await fetch(`${url}/mesh/1`)).arrayBuffer());
    expect(mesh.toString("ascii", 0, 4)).toBe("S3DM");
    const tris = mesh.readUInt32LE(8);
    expect(tris).toBe(36);
    expect(mesh.readUInt32LE(12) & 1).toBe(1); // has colours
    expect(mesh.length).toBe(16 + tris * 36 + tris * 4);
  });

  describe("with several pages open", () => {
    const pin = (name: string): PlacedObject => {
      const mesh = box([0, 0, 0], [1, 1, 1]);
      return { name, key: name, color: "#808080", mesh, mass: { mass: 0.001, center: [0, 0, 0], inertia: [0, 0, 0, 0, 0, 0] }, grams: 1, held: false, entry: 0, anywhere: false };
    };

    /** A page's side of the WebSocket: what it was told last, and what it says. */
    async function openPage(s: ViewerServer) {
      const ws = new WebSocket(s.url!.replace("http", "ws"), { origin: s.url! });
      const page = {
        table: undefined as TableContents | undefined,
        version: undefined as number | undefined,
        tables: 0,
        send: (message: unknown) => ws.send(typeof message === "string" ? message : JSON.stringify(message)),
        change: (change: TableChange) => page.send({ type: "table-change", change }),
      };
      ws.on("message", (data) => {
        const message = JSON.parse(String(data));
        if (message.type === "table") {
          page.table = message.contents;
          page.tables++;
        }
        if (message.type === "model-update") page.version = message.version;
      });
      await vi.waitFor(() => expect(page.table).toBeDefined());
      return page;
    }
    const ids = (page: { table?: TableContents }) => page.table!.items.map((i) => i.id);

    it("tells all of them, and those that open later, what one put on the table or took off it", async () => {
      server = new ViewerServer();
      await server.start();
      push(server, "A");
      const [a, b] = [await openPage(server), await openPage(server)];
      a.change({ type: "add", item: { id: "x", kind: "mug" } });
      a.change({ type: "add", item: { id: "y", kind: "model", version: 1 } });
      await vi.waitFor(() => expect(ids(b)).toEqual(["model", "x", "y"]));
      await vi.waitFor(() => expect(ids(a)).toEqual(ids(b))); // the page that asked hears it too
      expect(ids(await openPage(server))).toEqual(["model", "x", "y"]);
      b.change({ type: "remove", id: "x" });
      b.change({ type: "remove", id: "object 1/0" });
      await vi.waitFor(() => expect(a.table).toMatchObject({ removed: ["object 1/0"], cleared: 0 }));
      expect(ids(a)).toEqual(["model", "y"]);
      b.change({ type: "clear" });
      await vi.waitFor(() => expect(a.table).toMatchObject({ items: [{ id: "model" }], removed: [], cleared: 1 }));
    });

    it("ignores changes that make no sense", async () => {
      server = new ViewerServer();
      await server.start();
      push(server, "A");
      const page = await openPage(server);
      page.send("not JSON");
      for (const change of [undefined, { type: "add", item: { id: "a", kind: "piano" } }, { type: "add", item: { id: "b", kind: "model", version: 7 } }, { type: "add", item: { id: "c", kind: "object", of: "../x" } }, { type: "add", item: { id: "d".repeat(100), kind: "mug" } }, { type: "remove", id: "nothing" }])
        page.send({ type: "table-change", change });
      for (let i = 0; i < 25; i++) page.change({ type: "add", item: { id: `phone ${i}`, kind: "phone" } });
      page.change({ type: "remove", id: "phone 0" });
      // 20 things at most, so the last six found no room.
      await vi.waitFor(() => expect(ids(page)).toEqual(["model", ...Array.from({ length: 18 }, (_, i) => `phone ${i + 1}`)]));
    });

    it("puts a new version on the table when the last one was taken off, and drops copies of versions that are gone", async () => {
      server = new ViewerServer({ maxVersions: 2 });
      await server.start();
      push(server, "A");
      const page = await openPage(server);
      page.change({ type: "add", item: { id: "old", kind: "model", version: 1 } });
      page.change({ type: "remove", id: "model" });
      await vi.waitFor(() => expect(ids(page)).toEqual(["old"]));
      push(server, "A"); // the same model under the same name puts nothing back
      expect(server.table.items.map((i) => i.id)).toEqual(["old"]);
      push(server, "B");
      expect(server.table.items.map((i) => i.id)).toEqual(["model", "old"]);
      push(server, "C");
      expect(server.table.items.map((i) => i.id)).toEqual(["model"]);
    });

    it("puts the model back on the table with the objects the AI shows around it", async () => {
      server = new ViewerServer();
      await server.start();
      push(server, "A");
      const page = await openPage(server);
      page.change({ type: "remove", id: "model" });
      await vi.waitFor(() => expect(ids(page)).toEqual([]));
      // Held by the model, so without it there would be nothing to see of the phone.
      server.setObjects(server.focused!, [{ ...pin("Phone"), held: true }]);
      await vi.waitFor(() => expect(ids(page)).toEqual(["model"]));
    });

    it("does the same when the model comes with its objects, also when it is the same model again", async () => {
      server = new ViewerServer();
      await server.start();
      push(server, "A");
      server.setObjects(server.focused!, [pin("Pin")]);
      const page = await openPage(server);
      const show = (title: string, object: PlacedObject) => {
        const mesh = lShape();
        return server!.pushModel({ mesh, stats: computeStats(mesh), title, key: title, objects: [object] });
      };
      for (const title of ["B", "B"]) {
        page.change({ type: "add", item: { id: "copy", kind: "object", of: looseKey(server.focused!.objectsRevision, 0) } });
        page.change({ type: "remove", id: "model" });
        await vi.waitFor(() => expect(ids(page)).toEqual(["copy"]));
        const { version } = show(title, pin("Peg"));
        // The copy goes with the objects it was made of.
        await vi.waitFor(() => expect([ids(page), page.version]).toEqual([["model"], version]));
        expect((await openPage(server)).table).toEqual(page.table);
      }
      expect(server.state.versions.map((v) => v.title)).toEqual(["A", "B"]);
    });

    it("takes no copy of an object that the AI has just replaced, but one of an older version that a page shows", async () => {
      server = new ViewerServer();
      await server.start();
      push(server, "A");
      server.setObjects(server.focused!, [{ ...pin("Phone"), held: true }, pin("Pin"), pin("Peg")]);
      const page = await openPage(server), old = server.focused!.objectsRevision;
      const mesh = lShape();
      server.pushModel({ mesh, stats: computeStats(mesh), title: "B", key: "B", objects: [pin("Nut")] });
      // Sent before the page heard of it. On the list it would take up a place with nothing to see.
      page.change({ type: "add", item: { id: "late", kind: "object", of: looseKey(old, 1) } });
      page.change({ type: "add", item: { id: "mug", kind: "mug" } });
      await vi.waitFor(() => expect(ids(page)).toEqual(["model", "mug"]));
      page.send({ type: "request-model", version: 1 });
      page.change({ type: "add", item: { id: "none", kind: "object", of: looseKey(old, 2) } }); // the phone is held
      page.change({ type: "add", item: { id: "peg", kind: "object", of: looseKey(old, 1) } });
      await vi.waitFor(() => expect(ids(page)).toEqual(["model", "mug", "peg"]));
    });

    it("leaves the model off the table when the version on show is rendered again, also after it was picked", async () => {
      server = new ViewerServer();
      await server.start();
      push(server, "A");
      const page = await openPage(server);
      page.send({ type: "request-model", version: 1 });
      page.change({ type: "remove", id: "model" });
      await vi.waitFor(() => expect(ids(page)).toEqual([]));
      push(server, "A");
      expect(server.table.items).toEqual([]);
      // From an older version, the page goes to this one: that puts it on the table.
      push(server, "B");
      page.send({ type: "request-model", version: 1 });
      await vi.waitFor(() => expect(page.version).toBe(1));
      page.change({ type: "remove", id: "model" });
      await vi.waitFor(() => expect(ids(page)).toEqual([]));
      push(server, "B");
      expect(server.table.items.map((i) => i.id)).toEqual(["model"]);
    });

    it("takes a copy of an object that is still on the table after another version was picked", async () => {
      server = new ViewerServer();
      await server.start();
      push(server, "Thin");
      push(server, "A");
      server.setObjects(server.focused!, [pin("Pin")]);
      const page = await openPage(server), of = looseKey(server.focused!.objectsRevision, 0);
      page.send({ type: "request-model", version: 1 }); // still loading, or refused by the table: the pin is still there
      page.change({ type: "add", item: { id: "copy", kind: "object", of } });
      await vi.waitFor(() => expect(ids(page)).toEqual(["model", "copy"]));
    });

    it("opens on the version the AI put objects around, until there is a new one or another one is picked", async () => {
      server = new ViewerServer();
      await server.start();
      push(server, "A");
      push(server, "B");
      const first = await openPage(server);
      first.send({ type: "request-model", version: 1 });
      await vi.waitFor(() => expect(first.version).toBe(1));
      server.setObjects(server.focused!, [pin("Pin")]);
      const later = await openPage(server);
      await vi.waitFor(() => expect(later.version).toBe(1));
      expect(server.focused!.version).toBe(1);
      later.send({ type: "request-model", version: 2 });
      await vi.waitFor(() => expect(later.version).toBe(2));
      const next = await openPage(server);
      await vi.waitFor(() => expect(next.version).toBe(2));
      push(server, "C");
      await vi.waitFor(() => expect([first.version, later.version, next.version]).toEqual([3, 3, 3]));
    });
  });

  it("offers STL and 3MF downloads", async () => {
    server = new ViewerServer();
    const url = await server.start();
    server.pushModel({ mesh: box([0, 0, 0], [1, 1, 1]), stats: computeStats(box([0, 0, 0], [1, 1, 1])), title: "My part!" });
    const stl = await fetch(`${url}/model/1.stl`);
    expect(stl.headers.get("content-disposition")).toBe('attachment; filename="My-part-v1.stl"');
    expect((await stl.arrayBuffer()).byteLength).toBe(84 + 12 * 50);
    const threeMf = await fetch(`${url}/model/1.3mf`);
    expect(Buffer.from(await threeMf.arrayBuffer()).readUInt32LE(0)).toBe(0x04034b50);
    expect((await fetch(`${url}/model/99`)).status).toBe(404);
  });

  it("serves each version's source, read-only, as JSON", async () => {
    server = new ViewerServer();
    const url = await server.start();
    const mesh = box([0, 0, 0], [1, 1, 1]);
    const source = { code: "w = 1;\ncube(w);\n", file: "part.scad", params: ["w=2"] };
    server.pushModel({ mesh, stats: computeStats(mesh), title: "With source", key: "a", source });
    server.pushModel({ mesh, stats: computeStats(mesh), title: "Without", key: "b" });
    const res = await fetch(`${url}/source/1`);
    expect(res.headers.get("content-type")).toContain("application/json");
    expect(await res.json()).toEqual(source);
    expect((await fetch(`${url}/source/2`)).status).toBe(404);
    expect((await fetch(`${url}/source/99`)).status).toBe(404);
    expect(await rawGet(url, "/source/1", { Host: "evil.example" })).toBe(403);
  });

  it("reports running state", async () => {
    server = new ViewerServer();
    expect(server.isRunning).toBe(false);
    await server.start();
    expect(server.isRunning).toBe(true);
    await server.stop();
    expect(server.isRunning).toBe(false);
    expect(server.url).toBeNull();
  });
});

describe("buildSlicerCommand", () => {
  it("builds platform commands and rejects unknown slicers", () => {
    expect(buildSlicerCommand("default", "/m.stl", "darwin")).toEqual({ cmd: "open", args: ["/m.stl"] });
    expect(buildSlicerCommand("prusa", "/m.stl", "darwin")).toEqual({ cmd: "open", args: ["-a", "PrusaSlicer", "/m.stl"] });
    expect(buildSlicerCommand("orca", "C:\\m.stl", "win32")).toEqual({ cmd: "cmd", args: ["/c", "start", "", "orca-slicer", "C:\\m.stl"] });
    expect(buildSlicerCommand("cura", "/m.stl", "linux")).toEqual({ cmd: "cura", args: ["/m.stl"] });
    expect(() => buildSlicerCommand("evil; rm -rf /", "/m.stl", "linux")).toThrow(/Unknown slicer/);
    expect(() => buildSlicerCommand("toString", "/m.stl", "darwin")).toThrow(/Unknown slicer/);
  });

  it("hands chosen slicers a 3MF (colours included) and the system default app an STL", () => {
    expect(slicerFileFormat("bambu")).toBe("3mf");
    expect(slicerFileFormat("prusa")).toBe("3mf");
    expect(slicerFileFormat("default")).toBe("stl");
  });
});
