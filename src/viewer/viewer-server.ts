/**
 * Local HTTP + WebSocket server for the interactive 3D viewer.
 *
 * Bound to 127.0.0.1 only. Requests must carry a localhost Host header
 * (blocks DNS rebinding) and, when a browser sends an Origin, it must be the
 * viewer's own origin (blocks other web pages from reading models over the
 * WebSocket or triggering the slicer endpoint).
 *
 * The page itself is a Vite + Svelte app (viewer/ in the repository), built
 * into dist/viewer-ui with three.js bundled in, so it needs no CDN.
 */

import { mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { platform, tmpdir } from "node:os";
import { extname, join } from "node:path";
import { WebSocketServer, type WebSocket } from "ws";
import { z } from "zod";
import { StressService } from "../fea/stress-service.js";
import { isDefaultColor } from "../geometry/mesh.js";
import { Lab } from "../lab/lab.js";
import { massOf, type PlacedObject } from "../lab/objects.js";
import { launch } from "../launch.js";
import { VIEWER_UI_DIR } from "../paths.js";
import { EVERYDAY_OBJECTS, type ObjectKind } from "../physics/objects.js";
import { changeTable, LOOSE_KEY, looseKey, NEW_TABLE, withModel, withNewObjects, withoutVersions, type TableContents } from "../physics/table-contents.js";
import { write3mf, writeBinaryStl } from "../geometry/writers.js";
import { handleLab } from "./lab-routes.js";
import { ViewerState, type AddVersionInput, type ModelVersion } from "./viewer-state.js";

const SLICERS: Record<string, { mac: string; win: string; linux: string }> = {
  bambu: { mac: "BambuStudio", win: "BambuStudio", linux: "bambu-studio" },
  orca: { mac: "OrcaSlicer", win: "orca-slicer", linux: "orca-slicer" },
  prusa: { mac: "PrusaSlicer", win: "prusa-slicer", linux: "prusa-slicer" },
  cura: { mac: "UltiMaker Cura", win: "UltiMaker-Cura", linux: "cura" },
  creality: { mac: "Creality Print", win: "Creality Print", linux: "creality-print" },
};

/** Only the names on the list: SLICERS.toString is not a slicer. */
const isSlicer = (slicer: string): boolean => slicer === "default" || Object.hasOwn(SLICERS, slicer);

export function buildSlicerCommand(slicer: string, filePath: string, os: string): { cmd: string; args: string[] } {
  if (!isSlicer(slicer)) throw new Error(`Unknown slicer: "${slicer}". Valid options: default, ${Object.keys(SLICERS).join(", ")}`);
  if (slicer === "default") {
    if (os === "darwin") return { cmd: "open", args: [filePath] };
    if (os === "win32") return { cmd: "cmd", args: ["/c", "start", "", filePath] };
    return { cmd: "xdg-open", args: [filePath] };
  }
  const entry = SLICERS[slicer];
  if (os === "darwin") return { cmd: "open", args: ["-a", entry.mac, filePath] };
  if (os === "win32") return { cmd: "cmd", args: ["/c", "start", "", entry.win, filePath] };
  return { cmd: entry.linux, args: [filePath] };
}

/**
 * The file "Open in slicer" hands over. A chosen slicer gets a 3MF: every listed
 * slicer opens it, its units are explicit, and Bambu Studio (2.5 and later) maps
 * its colours to filaments. The system default app gets an STL, the format most
 * likely to have an app registered for it.
 */
export function slicerFileFormat(slicer: string): "3mf" | "stl" {
  return slicer === "default" ? "stl" : "3mf";
}

function modelFile(model: ModelVersion, fmt: "3mf" | "stl"): Uint8Array {
  return fmt === "3mf" ? write3mf(model.mesh, { title: model.title }) : writeBinaryStl(model.mesh);
}

/** Binary mesh for the viewer: "S3DM", version, triangle count, flags, positions (f32×9n), colours (u8×4n, A=0 → default). */
export function encodeViewerMesh(model: Pick<ModelVersion, "mesh">): Buffer {
  const { positions: p, indices: idx, colors } = model.mesh;
  const n = idx.length / 3;
  const hasColors = !!colors;
  const buf = Buffer.alloc(16 + n * 36 + (hasColors ? n * 4 : 0));
  buf.write("S3DM", 0, "ascii");
  buf.writeUInt32LE(1, 4);
  buf.writeUInt32LE(n, 8);
  buf.writeUInt32LE(hasColors ? 1 : 0, 12);
  const pos = new Float32Array(buf.buffer, buf.byteOffset + 16, n * 9);
  for (let t = 0; t < n; t++) {
    for (let k = 0; k < 3; k++) {
      const v = idx[t * 3 + k] * 3;
      pos[t * 9 + k * 3] = p[v];
      pos[t * 9 + k * 3 + 1] = p[v + 1];
      pos[t * 9 + k * 3 + 2] = p[v + 2];
    }
  }
  if (colors) {
    const off = 16 + n * 36;
    for (let t = 0; t < n; t++) {
      const r = colors[t * 4], g = colors[t * 4 + 1], b = colors[t * 4 + 2];
      const def = isDefaultColor(r, g, b);
      buf[off + t * 4] = r;
      buf[off + t * 4 + 1] = g;
      buf[off + t * 4 + 2] = b;
      buf[off + t * 4 + 3] = def ? 0 : 255;
    }
  }
  return buf;
}

function safeFileName(title: string): string {
  return (title || "model").replace(/[^A-Za-z0-9 _.-]+/g, "").trim().replace(/\s+/g, "-").slice(0, 60) || "model";
}

// 'wasm-unsafe-eval' lets the page compile WebAssembly (the Rapier physics engine); it does not allow eval() of scripts.
const PAGE_CSP =
  "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; connect-src 'self' ws://localhost:* ws://127.0.0.1:*; img-src 'self' data:";

const CONTENT_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".json": "application/json",
  ".woff2": "font/woff2",
};

/**
 * Maps URL paths ("/index.html", "/assets/index-abc123.js") to the files of the
 * built page. Only files listed here are ever served, so request paths never
 * reach the filesystem. Empty when the page has not been built.
 */
async function listUiFiles(dir: string, prefix = ""): Promise<Map<string, string>> {
  const files = new Map<string, string>();
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return files;
  }
  for (const entry of entries) {
    const urlPath = `${prefix}/${entry.name}`;
    if (entry.isDirectory()) {
      for (const [k, v] of await listUiFiles(join(dir, entry.name), urlPath)) files.set(k, v);
    } else if (entry.isFile()) {
      files.set(urlPath, join(dir, entry.name));
    }
  }
  return files;
}

const itemId = z.string().min(1).max(40);
/** What a page may do to the table: TableChange in src/physics/table-contents.ts. */
const tableChangeSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("add"),
    item: z.discriminatedUnion("kind", [
      z.object({ id: itemId, kind: z.enum(Object.keys(EVERYDAY_OBJECTS) as [ObjectKind, ...ObjectKind[]]) }),
      z.object({ id: itemId, kind: z.literal("model"), version: z.number().int().nullable() }),
      z.object({ id: itemId, kind: z.literal("object"), of: z.string().regex(LOOSE_KEY) }),
    ]),
  }),
  z.object({ type: z.literal("remove"), id: itemId }),
  z.object({ type: z.literal("clear") }),
]);

/** The tabs of the page; "table" is labelled Try it. */
export type ViewerTab = "model" | "table" | "stress";

export interface ViewerServerOptions {
  maxVersions?: number;
  /** Directory of the built viewer page (default: dist/viewer-ui in this package). */
  uiDir?: string;
  /** Force simulator state (default: one with its own solver worker). */
  lab?: Lab;
  /** Starts a slicer (overridable for tests). */
  launch?: (cmd: string, args: string[]) => Promise<void>;
}

export class ViewerServer {
  private _server: Server | null = null;
  private _wss: WebSocketServer | null = null;
  private _url: string | null = null;
  private _port = 0;
  private _starting: Promise<string> | null = null;
  private readonly _clients = new Set<WebSocket>();
  private readonly _uiDir: string;
  private _uiFiles: Promise<Map<string, string>> | null = null;
  private readonly _uiCache = new Map<string, Buffer>();
  /** The version a page asked for last; undefined while pages follow the newest. */
  private _selected: number | undefined;
  /** The AI put objects around the selected version: pages that open start there and not at the newest, which lacks them. */
  private _selectedHasObjects = false;
  private _table: TableContents = NEW_TABLE;
  /** The versions each page was sent since the last one that went to all: its table can still hold any of them. */
  private readonly _shown = new WeakMap<WebSocket, Set<ModelVersion>>();
  /** A tab asked for while no page was connected; the next page to connect starts there. */
  private _pendingTab: ViewerTab | undefined;
  /** Where files for a slicer go: a folder of this server alone, made on first use. */
  private _slicerDir: Promise<string> | undefined;
  private readonly _launch: (cmd: string, args: string[]) => Promise<void>;
  readonly state: ViewerState;
  readonly lab: Lab;

  constructor(opts: ViewerServerOptions | number = {}) {
    const o = typeof opts === "number" ? { maxVersions: opts } : opts;
    this.state = new ViewerState(o.maxVersions ?? 30);
    this._uiDir = o.uiDir ?? VIEWER_UI_DIR;
    this.lab = o.lab ?? new Lab(new StressService());
    this._launch = o.launch ?? launch;
    this.lab.onMessage = (message) => this.broadcast(JSON.stringify(message));
  }

  get isRunning(): boolean {
    return this._server !== null && this._server.listening;
  }

  /** The version the user is looking at: the one picked from the history, else the newest. */
  get focused(): ModelVersion | undefined {
    return (this._selected !== undefined ? this.state.getVersion(this._selected) : undefined) ?? this.state.latest;
  }

  get url(): string | null {
    return this._url;
  }

  private allowedHost(host: string | undefined): boolean {
    return host === `localhost:${this._port}` || host === `127.0.0.1:${this._port}`;
  }

  private allowedOrigin(origin: string | undefined): boolean {
    // Non-browser clients send no Origin; browsers always do for WebSocket and POST.
    return origin === undefined || origin === `http://localhost:${this._port}` || origin === `http://127.0.0.1:${this._port}`;
  }

  async start(): Promise<string> {
    if (this._url) return this._url;
    this._starting ??= this.listen().finally(() => {
      this._starting = null;
    });
    return this._starting;
  }

  private listen(): Promise<string> {
    return new Promise((resolve, reject) => {
      const server = createServer((req, res) => {
        this.handle(req, res).catch(() => {
          if (!res.headersSent) res.writeHead(500);
          res.end("Internal error");
        });
      });

      const wss = new WebSocketServer({
        server,
        maxPayload: 64 * 1024,
        verifyClient: ({ req }: { req: IncomingMessage }) => this.allowedHost(req.headers.host) && this.allowedOrigin(req.headers.origin),
      });
      wss.on("connection", (ws) => this.onConnection(ws));

      server.on("error", reject);
      server.listen(0, "127.0.0.1", () => {
        const addr = server.address();
        if (addr && typeof addr === "object") {
          this._port = addr.port;
          this._url = `http://localhost:${addr.port}`;
          this._server = server;
          this._wss = wss;
          resolve(this._url);
        } else {
          reject(new Error("Failed to bind viewer server"));
        }
      });
    });
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (!this.allowedHost(req.headers.host)) {
      res.writeHead(403);
      res.end("Forbidden");
      return;
    }
    const url = new URL(req.url ?? "/", `http://localhost:${this._port}`);
    const path = url.pathname;

    if (req.method === "GET" && (await this.serveUi(path, res))) return;

    if (path.startsWith("/lab/")) {
      if (req.method !== "GET" && !this.allowedOrigin(req.headers.origin)) {
        res.writeHead(403);
        res.end("Forbidden");
        return;
      }
      if (!(await handleLab(req, res, path, this.lab, (version) => this.state.getVersion(version)))) this.notFound(res);
      return;
    }

    // The model, or with a second number one of the objects shown with it.
    let m = /^\/mesh\/(\d+)(?:\/(\d+))?$/.exec(path);
    if (req.method === "GET" && m) {
      const version = this.state.getVersion(Number(m[1]));
      const model = m[2] === undefined ? version : version?.objects[Number(m[2])];
      if (!model) return this.notFound(res);
      res.writeHead(200, { "Content-Type": "application/octet-stream", "Cache-Control": "no-cache" });
      res.end(encodeViewerMesh(model));
      return;
    }

    m = /^\/source\/(\d+)$/.exec(path);
    if (req.method === "GET" && m) {
      const source = this.state.getVersion(Number(m[1]))?.source;
      if (!source) return this.notFound(res);
      res.writeHead(200, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-cache" });
      res.end(JSON.stringify(source));
      return;
    }

    m = /^\/model\/(\d+)(?:\.(stl|3mf))?$/.exec(path);
    if (req.method === "GET" && m) {
      const model = this.state.getVersion(Number(m[1]));
      if (!model) return this.notFound(res);
      const fmt = m[2] === "3mf" ? "3mf" : "stl";
      const bytes = modelFile(model, fmt);
      res.writeHead(200, {
        "Content-Type": fmt === "3mf" ? "model/3mf" : "model/stl",
        "Content-Disposition": `attachment; filename="${safeFileName(model.title)}-v${model.version}.${fmt}"`,
      });
      res.end(Buffer.from(bytes));
      return;
    }

    m = /^\/open-in-slicer\/(\d+)$/.exec(path);
    if (req.method === "POST" && m) {
      if (!this.allowedOrigin(req.headers.origin)) {
        res.writeHead(403);
        res.end("Forbidden");
        return;
      }
      const model = this.state.getVersion(Number(m[1]));
      if (!model) return this.notFound(res);
      const slicer = url.searchParams.get("slicer") ?? "default";
      if (!isSlicer(slicer)) {
        res.writeHead(400);
        res.end(`Invalid slicer. Valid options: default, ${Object.keys(SLICERS).join(", ")}`);
        return;
      }
      const fmt = slicerFileFormat(slicer);
      const filePath = await this.writeForSlicer(`${safeFileName(model.title)}-v${model.version}.${fmt}`, modelFile(model, fmt));
      const command = buildSlicerCommand(slicer, filePath, platform());
      const opened = await this._launch(command.cmd, command.args).then(() => true, () => false);
      res.writeHead(opened ? 200 : 500);
      res.end(opened ? "OK" : "Failed to open slicer");
      return;
    }

    this.notFound(res);
  }

  /**
   * Writes a file for a slicer to open and returns its path. The folder is new, has a name nobody can
   * guess and is closed to other users: in a folder with a known name under a shared /tmp, someone else
   * could put a link first and have the file written wherever it points. The files stay when the server
   * stops, because the slicer may still be reading them.
   */
  private async writeForSlicer(name: string, bytes: Uint8Array): Promise<string> {
    for (let attempt = 0; ; attempt++) {
      const dir = (this._slicerDir ??= mkdtemp(join(tmpdir(), "sketchpad-3d-")));
      try {
        const path = join(await dir, name);
        await writeFile(path, bytes);
        return path;
      } catch (e) {
        if (this._slicerDir === dir) this._slicerDir = undefined;
        // The system clears away temporary folders that go unused for days: make a new one, once.
        if (attempt > 0 || (e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
      }
    }
  }

  /**
   * Serves a file of the built page; returns false when `path` is not one.
   * Every page load lists the build again, so a first build or a rebuild of
   * the viewer needs no server restart. Only files under /assets/ are kept in
   * memory: Vite puts a content hash in their names.
   */
  private async serveUi(path: string, res: ServerResponse): Promise<boolean> {
    const isPage = path === "/" || path === "/index.html";
    if (isPage || !this._uiFiles) this._uiFiles = listUiFiles(this._uiDir);
    const files = await this._uiFiles;
    const urlPath = isPage ? "/index.html" : path;
    const file = files.get(urlPath);
    const hashed = urlPath.startsWith("/assets/");
    let body = hashed ? this._uiCache.get(urlPath) : undefined;
    if (file && !body) {
      try {
        body = await readFile(file);
        if (hashed) this._uiCache.set(urlPath, body);
      } catch {
        // Deleted since it was listed (a rebuild is under way).
      }
    }
    if (!body) {
      if (!isPage) return false;
      res.writeHead(503, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("The viewer page has not been built. Run `npm run build`.");
      return true;
    }
    res.writeHead(200, {
      "Content-Type": CONTENT_TYPES[extname(urlPath)] ?? "application/octet-stream",
      "Cache-Control": hashed ? "max-age=31536000, immutable" : "no-cache",
      ...(isPage ? { "Content-Security-Policy": PAGE_CSP } : {}),
      "X-Content-Type-Options": "nosniff",
    });
    res.end(body);
    return true;
  }

  private notFound(res: ServerResponse): void {
    res.writeHead(404);
    res.end("Not found");
  }

  private updateMessage(model: ModelVersion): string {
    return JSON.stringify({
      type: "model-update",
      version: model.version,
      title: model.title,
      timestamp: model.timestamp,
      is2D: model.is2D,
      stats: model.stats,
      objects: model.objects.map((o) => ({ name: o.name, color: o.color, entry: o.entry, held: o.held, anywhere: o.anywhere, printed: o.grams === undefined, mass: massOf(o, this.lab.setup(model.version).print) })),
      objectsRevision: model.objectsRevision,
    });
  }

  /** What is on the table of the Try it tab, in every page. */
  get table(): TableContents {
    return this._table;
  }

  private setTable(contents: TableContents): void {
    if (contents === this._table) return;
    this._table = contents;
    this.broadcast(this.tableMessage());
  }

  private tableMessage(): string {
    return JSON.stringify({ type: "table", contents: this._table });
  }

  /** Replaces the objects shown with a version and tells connected viewers. */
  setObjects(entry: ModelVersion, objects: PlacedObject[]): void {
    this.state.setObjects(entry, objects);
    this._selected = entry.version; // pages go to this version
    this._selectedHasObjects = objects.length > 0;
    this.setTable(withModel(withNewObjects(this._table))); // what the model holds shows only with the model
    this.broadcastModel(entry);
  }

  private onConnection(ws: WebSocket): void {
    this._clients.add(ws);
    ws.on("close", () => this._clients.delete(ws));
    ws.on("error", () => this._clients.delete(ws));
    ws.send(JSON.stringify({ type: "model-history", versions: this.state.getHistory() }));
    ws.send(this.tableMessage());
    if (!this._selectedHasObjects) this._selected = undefined; // a page that opens or reloads starts at the newest version
    const { focused } = this;
    if (focused) this.sendModel(ws, focused);
    if (this._pendingTab) {
      ws.send(JSON.stringify({ type: "show-mode", mode: this._pendingTab }));
      this._pendingTab = undefined;
    }
    ws.on("message", (data) => {
      try {
        const msg = JSON.parse(data.toString());
        if (msg.type === "request-model" && typeof msg.version === "number") {
          const model = this.state.getVersion(msg.version);
          if (model) {
            if (model.version !== this._selected) this._selectedHasObjects = false;
            this._selected = model.version;
            this.setTable(withModel(this._table));
            this.sendModel(ws, model);
          }
        } else if (msg.type === "table-change") {
          const change = tableChangeSchema.parse(msg.change);
          if (change.type === "add" && change.item.kind === "object" && !this.shows(ws, change.item.of)) return;
          this.setTable(withoutVersions(changeTable(this._table, change), (v) => this.state.getVersion(v) !== undefined));
        }
      } catch {
        // ignore malformed messages
      }
    });
  }

  /** A model and the state of its force test, for a page that just opened or switched versions. */
  private sendModel(ws: WebSocket, model: ModelVersion): void {
    this._shown.set(ws, new Set(this._shown.get(ws)).add(model));
    ws.send(this.updateMessage(model));
    // A page that lost its connection missed what the AI changed meanwhile.
    ws.send(JSON.stringify({ type: "stress-setup", version: model.version, setup: this.lab.setup(model.version) }));
    ws.send(JSON.stringify({ type: "stress-status", version: model.version, status: this.lab.status(model.version) }));
  }

  private broadcastModel(model: ModelVersion): void {
    for (const ws of this._clients) this._shown.set(ws, new Set([model]));
    this.broadcast(this.updateMessage(model));
  }

  /**
   * Whether a page can have this loose object on its table, also when it is about to show another version or cannot.
   * It can ask for a copy just when the AI replaces the objects: that copy would go with the old ones, but it comes
   * too late for that, and would take up a place with nothing to see.
   */
  private shows(ws: WebSocket, key: string): boolean {
    return [...(this._shown.get(ws) ?? [])].some((model) => model.objects.filter((o) => !o.held).some((_, i) => looseKey(model.objectsRevision, i) === key));
  }

  /** Records a model version and notifies connected viewers. */
  pushModel(input: AddVersionInput): ModelVersion {
    const oldest = this.state.versions[0];
    const { entry, added } = this.state.addVersion(input);
    if (added || input.title) {
      let table = withoutVersions(this._table, (v) => this.state.getVersion(v) !== undefined);
      if (input.objects) table = withNewObjects(table); // as in setObjects(); pages start at the newest version, which has them
      const jumps = added || input.objects !== undefined || (this._selected !== undefined && this._selected !== entry.version);
      this.setTable(jumps ? withModel(table) : table); // the same version again, or a new name for it, puts nothing back
      this._selected = undefined; // pages jump to this version
      this._selectedHasObjects = false;
      // The oldest version made room for this one: pages must not go on listing it.
      if (oldest && this.state.versions[0] !== oldest) this.broadcast(JSON.stringify({ type: "model-history", versions: this.state.getHistory() }));
      this.broadcastModel(entry);
    }
    return entry;
  }

  /**
   * Switches connected pages to a tab. Without one, the next page to connect
   * starts there. Returns whether there was a page to switch.
   */
  showTab(tab: ViewerTab): boolean {
    const connected = this._clients.size > 0;
    this._pendingTab = connected ? undefined : tab;
    if (connected) this.broadcast(JSON.stringify({ type: "show-mode", mode: tab }));
    return connected;
  }

  private broadcast(message: string): void {
    for (const client of this._clients) {
      try {
        client.send(message);
      } catch {
        // client went away
      }
    }
  }

  async stop(): Promise<void> {
    // A start that is under way would otherwise go on to listen after this.
    await this._starting?.catch(() => {});
    for (const client of this._clients) {
      try {
        client.terminate();
      } catch {
        // ignore
      }
    }
    this._clients.clear();
    await this.lab.dispose();
    if (this._wss) {
      this._wss.close();
      this._wss = null;
    }
    if (this._server) {
      const server = this._server;
      this._server = null;
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    this._url = null;
  }
}
