/**
 * MCP server: tool definitions and wiring between the engine, the model
 * cache, the preview renderer and the browser viewer.
 */

import { statSync, type Stats } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { platform } from "node:os";
import { basename, dirname, extname, isAbsolute, join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { McpServer, type CallToolResult } from "tmcp";
import { JsonSchemaAdapter } from "tmcp/adapter";
import { z } from "zod";
import { OPENSCAD_CHEATSHEET, SERVER_INSTRUCTIONS } from "./cheatsheet.js";
import { formatLog } from "./engine/output.js";
import { paramAssignments } from "./engine/params.js";
import { evaluateSource, expandHome, missingFile, prepareSource, resolveScadPath } from "./engine/source.js";
import type { Engine, EngineLog, Params, PreparedSource } from "./engine/types.js";
import { UserError } from "./errors.js";
import { DEFAULT_FACE_COLOR, isDefaultColor, mergeMeshes, type Mesh } from "./geometry/mesh.js";
import { computeStats, fmtMm, formatStats } from "./geometry/stats.js";
import { write3mf, writeBinaryStl, writeObj, writeOff } from "./geometry/writers.js";
import { DEFAULT_PRINT, MATERIALS } from "./lab/materials.js";
import { collides, layOut, mainColor, massOf, OBJECT_COLORS, objectMass, overlapVolume, placeMesh, type PlacedObject } from "./lab/objects.js";
import { renderStressPng } from "./lab/picture.js";
import { describePrint, describeResult, describeSetup, materialTable } from "./lab/report.js";
import { changePrint, loadSchema, printSchema, supportSchema, vec3, vec3Of } from "./lab/setup.js";
import type { StressSetup } from "./lab/types.js";
import { INLINE_VIEW_URI, inlineViewPage, PreviewStore, supportsInlineView, UI_EXTENSION, UI_MIME_TYPE, viewerRuns } from "./inline/inline-view.js";
import { MESH_TOOL, PREVIEW_META, VIEWER_TOOL } from "./inline/protocol.js";
import { launch } from "./launch.js";
import { bundledLibraryDocs } from "./library-docs.js";
import { ModelService, type Model } from "./model-service.js";
import { bundledLibraries, bundledLibraryVersion, PACKAGE_NAME, PACKAGE_VERSION } from "./paths.js";
import { PhysicsService } from "./physics/physics-service.js";
import type { TableTest } from "./physics/physics-worker.js";
import { tableScene } from "./physics/tests.js";
import { MAX_THINGS } from "./physics/table-contents.js";
import { parseView, resolvePreset, VIEW_HELP, VIEW_NAMES, type PresetView } from "./rendering/camera.js";
import { renderMultiView, renderTurntable, TurntableTooLargeError } from "./rendering/previews.js";
import { renderMeshPng, THEME } from "./rendering/software-renderer.js";
import { ViewerServer } from "./viewer/index.js";
import type { ModelVersion } from "./viewer/viewer-state.js";

// ---------------------------------------------------------------------------
// Options
// ---------------------------------------------------------------------------

export interface CreateServerOptions {
  engine: Engine;
  /** Default folder for exports and relative save paths. */
  outputDir: string;
  /** Open the browser viewer automatically on the first render (default true). Never done for clients that show the model in the chat. */
  autoOpenViewer?: boolean;
  viewer?: ViewerServer;
  /** Where models for the 3D view in the chat are kept, also for other processes (default: PREVIEW_DIR, in the user's cache folder). */
  previewDir?: string;
  /** Opens a URL in the user's browser (overridable for tests). */
  openUrl?: (url: string) => void;
  /** Notes about configuration shown by get_version. */
  notes?: string[];
}

export type AppMcpServer = McpServer<z.ZodType>;

export interface AppServer {
  server: AppMcpServer;
  viewer: ViewerServer;
  close(): Promise<void>;
}

export function openInBrowser(url: string): void {
  const os = platform();
  const [cmd, args] =
    os === "darwin" ? ["open", [url]] : os === "win32" ? ["cmd", ["/c", "start", "", url]] : ["xdg-open", [url]];
  launch(cmd as string, args as string[]).catch(() => {
    // Opening a browser is best-effort (e.g. headless machines).
  });
}

// ---------------------------------------------------------------------------
// Schemas
// ---------------------------------------------------------------------------

const MESH_FORMATS = ["stl", "3mf", "obj", "off"] as const;
const EXPORT_FORMATS = [...MESH_FORMATS, "dxf", "svg", "csg"] as const;
const MIME: Record<string, string> = {
  stl: "model/stl",
  "3mf": "model/3mf",
  obj: "model/obj",
  off: "text/plain",
  dxf: "image/vnd.dxf",
  svg: "image/svg+xml",
  csg: "text/plain",
};
/**
 * Largest binary payload (image or embedded file) returned inline. tmcp checks
 * every result's base64 with a regex that overflows V8's stack at about 3.2 MiB
 * of data, which would turn the result into a JSON-RPC error.
 */
export const MAX_INLINE_BYTES = 2 * 1024 * 1024;
const MAX_INLINE_MB = MAX_INLINE_BYTES / 1024 / 1024;

const scalar = z.union([z.string(), z.number(), z.boolean()]);
const paramsSchema = z
  .record(z.string(), z.union([scalar, z.array(z.union([scalar, z.array(z.number())]))]))
  .optional()
  .describe('Variable overrides (like OpenSCAD -D), e.g. {"width": 40, "label": "A", "size": [10, 20, 5]}');

const sourceShape = {
  code: z.string().optional().describe("OpenSCAD source code. Provide this or `file`."),
  file: z
    .string()
    .optional()
    .describe("Absolute path to a .scad file to use instead of `code`. Relative include/use/import paths resolve from its folder."),
};

const titleSchema = z.string().max(80).optional().describe("Short name for this version, shown in the viewer history (e.g. \"phone stand v2\")");

/** `_meta` of a tool that has the client show its result in the 3D view, in the chat. Only for clients with the view. */
const SHOWS_MODEL = { ui: { resourceUri: INLINE_VIEW_URI } };

const viewEnum = z.enum(["front", "back", "right", "left", "top", "bottom", "perspective", "iso"]);

/** Degrees like OpenSCAD's rotate([x, y, z]). */
const angles = vec3Of(z.number());

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

type ToolResult = CallToolResult<undefined>;
type Content = NonNullable<ToolResult["content"]>[number];

function text(t: string): Content {
  return { type: "text", text: t };
}

function image(png: Uint8Array): Content {
  return { type: "image", data: Buffer.from(png).toString("base64"), mimeType: "image/png" };
}

function errorResult(message: string): ToolResult {
  return { content: [text(message)], isError: true };
}

type JsonSchema = Awaited<ReturnType<JsonSchemaAdapter<z.ZodType>["toJsonSchema"]>>;

/**
 * zod → JSON Schema for tool inputs. `io: "input"` describes what a tool
 * accepts: objects get no `additionalProperties: false` (unknown keys are
 * stripped, not rejected), matching the schemas the MCP SDK used to send.
 */
class ZodInputSchemaAdapter extends JsonSchemaAdapter<z.ZodType> {
  override async toJsonSchema(schema: z.ZodType): Promise<JsonSchema> {
    return z.toJSONSchema(schema, { target: "draft-7", io: "input" }) as JsonSchema;
  }
}

/** Turns a result whose image or embedded file is too big to send inline into an isError result. */
export function enforceInlineLimit(result: ToolResult): ToolResult {
  for (const item of result.content ?? []) {
    const base64 =
      item.type === "image" ? item.data
      : item.type === "resource" && "blob" in item.resource ? item.resource.blob
      : undefined;
    if (base64 === undefined) continue;
    const padding = base64.endsWith("==") ? 2 : base64.endsWith("=") ? 1 : 0;
    const bytes = Math.floor((base64.length * 3) / 4) - padding;
    if (bytes <= MAX_INLINE_BYTES) continue;
    const advice =
      item.type === "image" ? "Use a smaller width/height (or fewer frames for render_turntable)." : "Export without embed and use the file on disk.";
    return errorResult(
      `The ${item.type === "image" ? "image" : "embedded file"} is ${(bytes / 1024 / 1024).toFixed(1)} MB, over the ${MAX_INLINE_MB} MB limit for inline results. ${advice}`,
    );
  }
  return result;
}

function hintsFor(log: EngineLog): string[] {
  const all = [...log.errors, ...log.warnings].join("\n");
  const hints: string[] = [];
  if (/top level object is empty/i.test(all)) {
    hints.push("The model produced no geometry — e.g. difference() removed everything, every object is disabled with *, or a module is defined but never called.");
  }
  if (/parser error/i.test(all)) hints.push("Check for a missing semicolon, bracket or comma at or just before that line.");
  if (/can't (open|find) (include|library)/i.test(all) || [...log.errors, ...log.warnings].some(missingFile)) {
    hints.push(`Relative paths only resolve when rendering with \`file\`, from the folder of the file that uses them. Bundled libraries: ${bundledLibraries().join(", ") || "none"} (e.g. include <BOSL2/std.scad>).`);
  }
  if (/timed out/i.test(all)) hints.push("Simplify the model or lower $fn; minkowski() and high $fn are common culprits.");
  return hints;
}

function failure(header: string, log: EngineLog): ToolResult {
  const body = formatLog(log) || "OpenSCAD reported no details.";
  const hints = hintsFor(log);
  return errorResult(`${header}\n\n${body}${hints.length ? `\n\nHint: ${hints.join("\nHint: ")}` : ""}`);
}

/** The mesh with glassy faces, for pictures of what is inside. */
function seeThrough(mesh: Mesh): Mesh {
  const triangles = mesh.indices.length / 3;
  const colors = mesh.colors ? mesh.colors.slice() : new Uint8Array(triangles * 4).map((_, i) => DEFAULT_FACE_COLOR[i % 4] ?? 255);
  for (let t = 0; t < triangles * 4; t += 4) {
    if (isDefaultColor(colors[t], colors[t + 1], colors[t + 2])) colors.set(THEME.model, t);
    colors[t + 3] = 80;
  }
  return { positions: mesh.positions, indices: mesh.indices, colors };
}

function defaultTitle(src: PreparedSource): string {
  if (src.path) return basename(src.path, extname(src.path));
  // The comment that the code starts with, when it says something on its first line.
  const first = src.code.trimStart().match(/^\/\/[ \t]*(\S.*)/);
  return first ? first[1].trim().slice(0, 60) : "Model";
}

function summary(model: Model, cached: boolean, extra: string[] = []): string {
  const timing = cached ? "cached (no re-evaluation)" : `evaluated in ${(model.timeMs / 1000).toFixed(2)}s`;
  const parts = [formatStats(model.stats, { is2D: model.is2D }), `Geometry ${timing}.`];
  const log = formatLog({ errors: [], warnings: model.log.warnings, echo: model.log.echo });
  if (log) parts.push(log);
  if (model.solids > 1) {
    parts.push(`This render has ${model.solids} separate solids that are not joined to each other. In the viewer's Try it tab they are one rigid body and move together. If they are meant to be separate things, such as a box and what goes into it, render only the main one and add the others with show_with_model.`);
  }
  parts.push(...extra.filter(Boolean));
  return parts.join("\n\n");
}

function isFolder(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/**
 * A file tool's work on disk. What the file system refuses (a file in the way of a folder, no permission,
 * a full disk) is for the caller to put right, so it is reported as it is and not as an internal error.
 */
async function onDisk<T>(action: "read" | "write", path: string, work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (typeof code !== "string" || !/^E[A-Z0-9]+$/.test(code)) throw e;
    throw new UserError(`Could not ${action} ${path}: ${(e as Error).message}`);
  }
}

/**
 * Writes a file that is not there yet. False when the name is taken, also by a link that points nowhere:
 * to existsSync() there is no such file, but writing would follow the link.
 */
async function writeNew(path: string, data: string | Uint8Array): Promise<boolean> {
  try {
    await writeFile(path, data, { flag: "wx" });
    return true;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw e;
  }
}

/** Writes to `path`, or else to the first numbered name beside it that is free. Returns the name it used. */
async function writeUnique(path: string, data: Uint8Array): Promise<string> {
  const ext = extname(path);
  const stem = path.slice(0, path.length - ext.length);
  for (let i = 0; i < 10_000; i++) {
    const candidate = i === 0 ? path : `${stem}-${i}${ext}`;
    if (await writeNew(candidate, data)) return candidate;
  }
  throw new UserError(`Could not find a free file name for ${path}`);
}

/** Windows opens these as devices, whatever comes after the first dot: "CON.stl" is the console. */
const DEVICE_NAME = /^(con|prn|aux|nul|com\d|lpt\d)(?=\.|$)/i;

/** A file name from a model's title. Dots at either end go: no hidden files, and no "name..stl". */
function sanitizeName(name: string): string {
  const clean = name.replace(/[^A-Za-z0-9 _.-]+/g, "").trim().replace(/\s+/g, "-").slice(0, 80).replace(/^\.+|\.+$/g, "");
  return clean.replace(DEVICE_NAME, "$1_") || "model";
}

/** Objects are told apart by their names, in the report and in the viewer: a second "Pin" becomes "Pin 2". */
function numberDuplicates(names: string[]): string[] {
  const used = new Set<string>();
  return names.map((name) => {
    let unique = name;
    for (let n = 2; used.has(unique); n++) unique = `${name} ${n}`;
    used.add(unique);
    return unique;
  });
}

// ---------------------------------------------------------------------------
// Server
// ---------------------------------------------------------------------------

export function createServer(opts: CreateServerOptions): AppServer {
  const server: AppMcpServer = new McpServer(
    { name: "sketchpad-3d-model-mcp", version: PACKAGE_VERSION },
    {
      adapter: new ZodInputSchemaAdapter(),
      capabilities: { tools: { listChanged: true }, resources: { listChanged: true }, extensions: { [UI_EXTENSION]: {} } },
      instructions: SERVER_INSTRUCTIONS,
    },
  );
  const viewer = opts.viewer ?? new ViewerServer();
  const openUrl = opts.openUrl ?? openInBrowser;
  const autoOpen = opts.autoOpenViewer ?? true;
  const engine = opts.engine;
  const models = new ModelService(engine);
  const physics = new PhysicsService();
  const previews = new PreviewStore(undefined, opts.previewDir);
  let browserOpened = false;

  /** Whether the client that sent the current request shows models in the chat. Newer clients say so with every request, not once per session. */
  const showsInline = () => supportsInlineView(server.ctx.sessionInfo?.clientCapabilities);

  /** Settles when the last tool call that came in is done. */
  let lastCall: Promise<unknown> = Promise.resolve();

  /** Runs a handler: user errors and oversized payloads become isError results instead of protocol errors. */
  async function guarded(run: () => Promise<ToolResult>): Promise<ToolResult> {
    try {
      return enforceInlineLimit(await run());
    } catch (e) {
      if (e instanceof UserError) return errorResult(e.message);
      return errorResult(`Internal error: ${(e as Error).message ?? e}`);
    }
  }

  /**
   * Wraps a handler. Tool calls run one at a time, in the order they arrive. The transport starts them in parallel, but a
   * save must finish before the render sent after it, two exports must not pick the same free file name,
   * and two OpenSCAD jobs at once can crash Node 26 (SIGILL).
   */
  const handle =
    <A extends unknown[]>(fn: (...args: A) => Promise<ToolResult>) =>
    (...args: A): Promise<ToolResult> => {
      const result = lastCall.then(() => guarded(() => fn(...args)));
      lastCall = result.catch(() => {});
      return result;
    };

  async function loadModel(args: { code?: string; file?: string }, params?: Params) {
    const { src, result: outcome } = await evaluateSource(args, (s) => models.getModel(s, params), (o) => (o.ok ? o.model.log : o.log));
    return { src, outcome };
  }

  /** Adds the model to the viewer's history, without needing the viewer to run. */
  function record(model: Model, src: PreparedSource, title?: string, params?: Params, objects?: PlacedObject[]): ModelVersion {
    const overrides = paramAssignments(params);
    const source = { code: src.code, file: src.path ? basename(src.path) : undefined, params: overrides.length ? overrides : undefined };
    // Looking at or testing the same model again without a title must not rename it.
    const latest = viewer.state.latest;
    const known = latest?.key === model.key ? latest.title : defaultTitle(src);
    return viewer.pushModel({ mesh: model.mesh, stats: model.stats, is2D: model.is2D, title: title?.trim() || known, key: model.key, source, path: src.path, objects });
  }

  /** Starts the viewer, and opens it in the browser the first time, unless the user sees the model in the chat. */
  async function startViewer(): Promise<string | undefined> {
    try {
      if (!viewer.isRunning) await viewer.start();
      if (autoOpen && !browserOpened && !showsInline() && viewer.url) {
        browserOpened = true;
        openUrl(viewer.url);
      }
      return viewer.url ?? undefined;
    } catch {
      return undefined; // the viewer is a convenience; never fail a render because of it
    }
  }

  /** The line of a result that says where the user sees the model. */
  function whereShown(url: string | undefined): string {
    if (!showsInline()) return url ? `Interactive viewer: ${url}` : "";
    const browser = url ? ` The viewer in the browser has more (history, Try it, Stress, slicers) and only opens when asked for, with open_viewer: ${url}` : "";
    return `The user sees this model in the chat, in 3D.${browser}`;
  }

  /** The part of a result that tells the view in the chat which model to load. */
  async function preview(version: ModelVersion, spin?: boolean): Promise<Pick<ToolResult, "_meta">> {
    return showsInline() ? { _meta: { [PREVIEW_META]: { ...(await previews.add(version)), spin, viewer: viewer.url ?? undefined } } } : {};
  }

  /** Adds the model to the viewer. The notes are lines for the result: how the objects shown with it fit, and where the user sees it. */
  async function publish(model: Model, src: PreparedSource, title?: string, params?: Params): Promise<{ version: ModelVersion; notes: string[] }> {
    const version = record(model, src, title, params);
    const url = await startViewer();
    const objects = await describeObjects(version);
    return { version, notes: [objects ? `Shown with it (not part of the model; change with show_with_model):\n${objects}` : "", whereShown(url)] };
  }

  /** Tries an object on a table of its own, built like the viewer's: what fails here would be an error in the Try it tab. */
  async function findTableProblem(o: PlacedObject, version: ModelVersion): Promise<string | null> {
    try {
      await physics.run(o.mesh, o.key, viewer.lab.setup(version.version).print, { test: "place", held: o.held });
      return null;
    } catch (e) {
      return (e as Error).message;
    }
  }

  /**
   * One line per object, with a fresh fit check when this version has not had one. The checks run one after
   * another: two worker threads inside WebAssembly at once can crash Node 26, see handle().
   */
  async function describeObjects(version: ModelVersion): Promise<string> {
    const lines: string[] = [];
    for (const o of version.objects) {
      if (o.overlap === undefined) o.overlap = await overlapVolume(engine, version.mesh, o.mesh);
      if (o.tableProblem === undefined) {
        // Copies share the answer: it depends on the shape, not on the place.
        const copy = version.objects.find((p) => p.entry === o.entry && p.tableProblem !== undefined);
        o.tableProblem = copy ? copy.tableProblem : await findTableProblem(o, version);
      }
      const fit =
        o.anywhere ? "on a free place beside the model"
        : o.overlap === null ? "could not check whether it fits (is its shape closed?)"
        : collides(o.overlap, version.mesh, o.mesh) ? `DOES NOT FIT: cuts ${o.overlap >= 1000 ? `${(o.overlap / 1000).toFixed(2)} cm³` : `${o.overlap.toFixed(1)} mm³`} into the model`
        : "fits: does not cut into the model";
      const table = o.tableProblem ? ` · CANNOT GO ON THE VIEWER'S TABLE: "${o.tableProblem}" The user gets this error in the Try it tab. Simplify the object, without details thinner than 0.1 mm.` : "";
      const { min, max } = computeStats(o.mesh);
      const range = ["X", "Y", "Z"].map((axis, k) => `${axis} ${fmtMm(min[k])} … ${fmtMm(max[k])}`).join(" · ");
      lines.push(`- ${o.name}: ${range} · ${(massOf(o, viewer.lab.setup(version.version).print).mass * 1000).toFixed(0)} g · ${o.held ? "moves with the model" : "loose"} · ${fit}${table}`);
    }
    return lines.join("\n");
  }

  /** Whether two things are in each other's way where they are now. What cannot be compared counts as in the way. */
  async function clash(a: Mesh, b: Mesh): Promise<boolean> {
    const overlap = await overlapVolume(engine, a, b);
    return overlap === null || collides(overlap, a, b);
  }

  // -- Resources ------------------------------------------------------------

  server.resource(
    {
      name: "cheatsheet",
      uri: "openscad://cheatsheet",
      title: "OpenSCAD cheatsheet",
      description: "OpenSCAD language quick reference and modelling tips",
      mimeType: "text/markdown",
    },
    async (uri) => ({ contents: [{ uri, text: OPENSCAD_CHEATSHEET, mimeType: "text/markdown" }] }),
  );

  // -- The 3D view in the chat ------------------------------------------------

  server.resource(
    {
      name: "inline-view",
      uri: INLINE_VIEW_URI,
      title: "3D view",
      description: "Shows a rendered model in the chat, to turn and zoom",
      mimeType: UI_MIME_TYPE,
      enabled: showsInline,
    },
    // The page needs nothing from elsewhere, so it asks for no `csp`: clients then block all network access.
    async (uri) => ({ contents: [{ uri, text: await inlineViewPage(), mimeType: UI_MIME_TYPE, _meta: { ui: { prefersBorder: true } } }] }),
  );

  server.tool(
    {
      name: MESH_TOOL,
      title: "Load a model into the 3D view",
      description: "Used by the 3D view in the chat to load the model it shows, piece by piece.",
      schema: z.object({
        preview: z.string().describe("Which model, from the result of the tool that rendered it"),
        offset: z.number().int().min(0).describe("Where the piece starts, in bytes"),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
      _meta: { ui: { visibility: ["app"] } },
      // Clients without the view would offer it to the AI.
      enabled: showsInline,
    },
    // Not through handle(): it only reads what is there already, and the user should not wait for the AI's next render to see this one.
    ({ preview: id, offset }) =>
      guarded(async () => {
        const chunk = await previews.read(id, offset);
        return { content: [text("A piece of the model, for the 3D view.")], structuredContent: chunk } as unknown as ToolResult;
      }),
  );

  server.tool(
    {
      name: VIEWER_TOOL,
      title: "Open the 3D view's model in the browser",
      description: "Used by the 3D view in the chat to open the viewer that has the model it shows.",
      schema: z.object({ viewer: z.string().regex(/^http:\/\/localhost:\d{1,5}$/).optional().describe("Address of that viewer, from the result of the tool that rendered the model") }),
      annotations: { readOnlyHint: true, openWorldHint: false },
      _meta: { ui: { visibility: ["app"] } },
      enabled: showsInline,
    },
    // Not through handle(), for the same reason. The model can be in the viewer of another process: see PreviewStore.
    ({ viewer: address }) =>
      guarded(async () => {
        const url = address && (await viewerRuns(address)) ? address : await viewer.start();
        openUrl(url);
        return { content: [text(`Interactive 3D viewer: ${url}`)] };
      }),
  );

  // -- render -----------------------------------------------------------------

  server.tool(
    {
      name: "render",
      title: "Render preview",
      description:
        "Render OpenSCAD code (or a .scad file) to a PNG preview. Returns the image plus the model's size, bounds, volume, echo() output and warnings. Also updates the live 3D viewer. One render is one rigid body in the viewer's Try it tab, even when its parts do not touch: for separate objects that the user can pick up one by one, such as a box, its lid and what goes into it, use show_with_model.",
      schema: z.object({
        ...sourceShape,
        view: z.string().optional().describe(`Camera: ${VIEW_HELP}. Default: iso.`),
        projection: z.enum(["perspective", "orthographic"]).optional().describe("Default perspective; orthographic is better for checking alignment."),
        width: z.number().int().min(64).max(2048).optional().describe("Image width in pixels (default 1024)"),
        height: z.number().int().min(64).max(2048).optional().describe("Image height in pixels (default 768)"),
        params: paramsSchema,
        title: titleSchema,
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
      get _meta() {
        return showsInline() ? SHOWS_MODEL : undefined;
      },
    },
    handle(async (args) => {
      const camera = parseView(args.view);
      const { src, outcome } = await loadModel(args, args.params);
      if (!outcome.ok) return failure("Render failed.", outcome.log);
      const { model } = outcome;
      const { version, notes } = await publish(model, src, args.title, args.params);
      const png = renderMeshPng(model.mesh, {
        camera,
        projection: args.projection ?? "perspective",
        width: args.width ?? 1024,
        height: args.height ?? 768,
      });
      return {
        content: [
          image(png),
          text(summary(model, outcome.cached, notes)),
        ],
        ...(await preview(version)),
      };
    }),
  );

  // -- render_multiview -------------------------------------------------------

  server.tool(
    {
      name: "render_multiview",
      title: "Render multiple views",
      description:
        "Render several labelled views in one image (default: front, right, top in orthographic projection + a perspective view). Best way to check proportions and alignment. Also returns size/bounds.",
      schema: z.object({
        ...sourceShape,
        views: z.array(viewEnum).min(1).max(6).optional().describe(`Views to include (default front, right, top, perspective). Options: ${VIEW_NAMES.join(", ")}, iso`),
        projection: z.enum(["auto", "perspective", "orthographic"]).optional().describe("auto (default): orthographic for front/back/left/right/top/bottom, perspective for the 3D view"),
        width: z.number().int().min(128).max(1024).optional().describe("Width of each cell in pixels (default 512)"),
        height: z.number().int().min(128).max(1024).optional().describe("Height of each cell in pixels (default 512)"),
        params: paramsSchema,
        title: titleSchema,
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
      get _meta() {
        return showsInline() ? SHOWS_MODEL : undefined;
      },
    },
    handle(async (args) => {
      const views = (args.views ?? ["front", "right", "top", "perspective"]).map((v) => resolvePreset(v) as PresetView);
      const { src, outcome } = await loadModel(args, args.params);
      if (!outcome.ok) return failure("Multi-view render failed.", outcome.log);
      const { model } = outcome;
      const { version, notes } = await publish(model, src, args.title, args.params);
      const result = renderMultiView(model.mesh, {
        views,
        cellWidth: args.width ?? 512,
        cellHeight: args.height ?? 512,
        projection: args.projection ?? "auto",
      });
      return {
        content: [
          image(result.png),
          text(summary(model, outcome.cached, [`Layout: ${result.layout}`, ...notes])),
        ],
        ...(await preview(version)),
      };
    }),
  );

  // -- render_turntable -------------------------------------------------------

  server.tool(
    {
      name: "render_turntable",
      title: "Render turntable animation",
      description:
        "Render a 360° turntable animation (animated PNG) for the user to look at. Note: you may only see the first frame yourself — use render_multiview to inspect the geometry.",
      schema: z.object({
        ...sourceShape,
        frames: z.number().int().min(4).max(72).optional().describe("Number of frames (default 24)"),
        width: z.number().int().min(128).max(1024).optional().describe("Image width (default 512)"),
        height: z.number().int().min(128).max(1024).optional().describe("Image height (default 512)"),
        elevation: z
          .number()
          .min(0)
          .max(180)
          .optional()
          .describe("Camera tilt from the top view in degrees: 0 looks straight down, 90 from the side, over 90 from below (default 55)"),
        params: paramsSchema,
        title: titleSchema,
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
      get _meta() {
        return showsInline() ? SHOWS_MODEL : undefined;
      },
    },
    handle(async (args) => {
      const { src, outcome } = await loadModel(args, args.params);
      if (!outcome.ok) return failure("Turntable render failed.", outcome.log);
      const { model } = outcome;
      const { version, notes } = await publish(model, src, args.title, args.params);
      const frames = args.frames ?? 24, width = args.width ?? 512, height = args.height ?? 512;
      let apng: Uint8Array;
      try {
        apng = renderTurntable(model.mesh, { frames, width, height, elevation: args.elevation ?? 55, maxBytes: MAX_INLINE_BYTES });
      } catch (e) {
        if (!(e instanceof TurntableTooLargeError)) throw e;
        // Stopped as soon as it passed the limit. Suggest a frame count from the frames rendered so far,
        // with 10% to spare: frames from other angles can be larger.
        const fixedBytes = e.estimatedBytes - e.bytesPerFrame * frames;
        const fit = Math.floor((0.9 * MAX_INLINE_BYTES - fixedBytes) / e.bytesPerFrame);
        const advice = fit >= 4 ? `Use ${fit} frames or fewer at ${width}×${height}, or a smaller width/height.` : "Use a smaller width/height.";
        throw new UserError(
          `A ${frames}-frame ${width}×${height} turntable of this model would be about ${(e.estimatedBytes / 1024 / 1024).toFixed(1)} MB, over the ${MAX_INLINE_MB} MB limit for inline images (stopped after ${e.framesRendered} frames). ${advice}`,
        );
      }
      return {
        content: [image(apng), text(summary(model, outcome.cached, notes))],
        ...(await preview(version, true)),
      };
    }),
  );

  // -- export -----------------------------------------------------------------

  server.tool(
    {
      name: "export",
      title: "Export model file",
      description:
        "Export the model to a file on disk (STL, 3MF with colours, OBJ, OFF; DXF/SVG for 2D designs; CSG). Writes to `path`, or to the default output folder, and never overwrites unless overwrite=true.",
      schema: z.object({
        ...sourceShape,
        format: z.enum(EXPORT_FORMATS).optional().describe("File format (default: taken from `path`'s extension, else stl). 3mf keeps color() colours."),
        path: z
          .string()
          .optional()
          .describe("Output file: absolute path (\"~/\" allowed) or a file name inside the default output folder. Default: <title or model>.<format>, also inside a folder given here (one that exists, or a path ending in \"/\")."),
        overwrite: z.boolean().optional().describe("Replace an existing file (default false: a numbered name is used instead)"),
        params: paramsSchema,
        title: z.string().max(80).optional().describe("Model name, used for the default file name and 3MF metadata"),
        embed: z.boolean().optional().describe(`Also return the file contents inline (only for files up to ${MAX_INLINE_MB} MB). Default false.`),
      }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    },
    handle(async (args) => {
      const src = prepareSource(args);

      const given = args.path ? expandHome(args.path.trim()) : "";
      const givenFull = given ? resolve(isAbsolute(given) ? given : join(opts.outputDir, given)) : "";
      // A folder, by the slash at its end or because it is one already: the file goes into it under its default name.
      // So is "." and "..", also before the export folder exists.
      const intoFolder = given !== "" && (given.endsWith("/") || given.endsWith(sep) || /(^|[\\/])\.\.?$/.test(given) || isFolder(givenFull));
      let target = given && !intoFolder ? givenFull : undefined;
      const pathExt = target ? extname(target).slice(1).toLowerCase() : "";
      const format = (args.format ?? (pathExt || "stl")).toLowerCase();
      if (!(EXPORT_FORMATS as readonly string[]).includes(format)) {
        throw new UserError(`Unsupported format "${format}". Use one of: ${EXPORT_FORMATS.join(", ")}`);
      }
      if (target && pathExt && pathExt !== format) {
        throw new UserError(`The path ends in .${pathExt} but format is ${format}. Make them match.`);
      }
      const name = sanitizeName(args.title ?? defaultTitle(src));
      if (!target) target = join(intoFolder ? givenFull : opts.outputDir, `${name}.${format}`);
      // "part." is the file "part", not "part..stl".
      else if (!pathExt) target = join(dirname(target), `${basename(target).replace(/\.+$/, "") || name}.${format}`);

      let bytes: Uint8Array;
      let model: Model | undefined;
      let log: EngineLog;
      if ((MESH_FORMATS as readonly string[]).includes(format)) {
        const { outcome } = await loadModel(args, args.params);
        if (!outcome.ok) return failure("Export failed.", outcome.log);
        model = outcome.model;
        if (model.is2D) {
          throw new UserError(`This is a 2D design. Export it as svg or dxf, or linear_extrude() it to make a 3D ${format.toUpperCase()}.`);
        }
        log = model.log;
        bytes =
          format === "3mf" ? write3mf(model.mesh, { title: args.title ?? defaultTitle(src) })
          : format === "obj" ? writeObj(model.mesh)
          : format === "off" ? writeOff(model.mesh)
          : writeBinaryStl(model.mesh);
      } else {
        if (!engine.capabilities.exportFormats.includes(format)) {
          throw new UserError(`The ${engine.name} engine cannot export ${format}. Supported: ${[...new Set([...MESH_FORMATS, ...engine.capabilities.exportFormats])].join(", ")}`);
        }
        const { result: r } = await evaluateSource(args, (s) => engine.exportFormat(s, format, args.params), (e) => e.log);
        if (!r.ok || !r.bytes) return failure("Export failed.", r.log);
        bytes = r.bytes;
        log = r.log;
      }

      const wanted = target;
      target = await onDisk("write", wanted, async () => {
        await mkdir(dirname(wanted), { recursive: true });
        if (!args.overwrite) return writeUnique(wanted, bytes);
        await writeFile(wanted, bytes);
        return wanted;
      });

      const size = bytes.length >= 1024 * 1024 ? `${(bytes.length / 1024 / 1024).toFixed(1)} MB` : `${(bytes.length / 1024).toFixed(1)} KB`;
      const lines = [`Exported ${format.toUpperCase()} to ${target} (${size}).`];
      if (model) lines.push(formatStats(model.stats));
      const logText = formatLog({ errors: [], warnings: log.warnings, echo: log.echo });
      if (logText) lines.push(logText);
      const content: Content[] = [
        { type: "resource_link", uri: pathToFileURL(target).href, name: basename(target), mimeType: MIME[format], description: `Exported ${format.toUpperCase()} model` },
      ];
      if (args.embed) {
        if (bytes.length <= MAX_INLINE_BYTES) {
          content.push({ type: "resource", resource: { uri: pathToFileURL(target).href, mimeType: MIME[format], blob: Buffer.from(bytes).toString("base64") } });
        } else {
          lines.push(`(Not embedded: larger than ${MAX_INLINE_MB} MB.)`);
        }
      }
      content.push(text(lines.join("\n\n")));
      return { content };
    }),
  );

  // -- show_with_model --------------------------------------------------------

  server.tool(
    {
      name: "show_with_model",
      title: "Show other objects with the model",
      description:
        "Show other OpenSCAD objects together with the model, for example a phone inside the phone case you made, a plant in a pot, or a box with its lid and the things that go into it. This is the way to put several separate things on the table of the viewer's Try it tab: each object with a `count` or with moves_with_model: false is a body of its own there, which the user can pick up by itself. Checks whether each one fits, meaning whether it cuts into the model, and whether the table can take it. They stay while you improve the model, and are never part of the model, its export or its force test. Each call replaces the earlier objects; an empty list removes them.",
      schema: z.object({
        code: z.string().optional().describe("OpenSCAD source code of the model itself, to render it in the same call. Leave out `code` and `file` to use the current model."),
        file: z.string().optional().describe("The model itself as an absolute path to a .scad file, instead of `code`"),
        params: paramsSchema,
        title: titleSchema,
        objects: z
          .array(
            z.object({
              name: z.string().min(1).max(40).describe('What it is, e.g. "Phone"'),
              ...sourceShape,
              params: paramsSchema,
              count: z
                .number()
                .int()
                .min(1)
                .max(MAX_THINGS - 1)
                .optional()
                .describe("How many of it to put on the table, each a separate thing. Implies moves_with_model: false."),
              position: vec3
                .optional()
                .describe("Where its origin goes, in the model's coordinates, mm. Default: [0, 0, 0], but a separate thing that would be in the way there goes on a free place beside the model, as do all copies after the first."),
              rotation: angles.optional().describe("Turned first, in degrees like OpenSCAD's rotate([x, y, z])"),
              color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional().describe('For parts without color(), e.g. "#303338"'),
              weight_g: z.number().min(0.1).max(100_000).optional().describe("Real weight in grams, e.g. 185 for a phone. Default: as if printed like the model."),
              moves_with_model: z
                .boolean()
                .optional()
                .describe("true (default without `count`): held by the model, like a phone in its case; the two are one body on the table. false: a separate thing on the table that can be picked up, slide and fall."),
            }),
          )
          .max(8),
        see_through_model: z.boolean().optional().describe("Draw the model see-through in the returned picture, to look at what is inside"),
        view: z.string().optional().describe(`Camera: ${VIEW_HELP}. Default: iso.`),
        width: z.number().int().min(64).max(2048).optional().describe("Image width in pixels (default 1024)"),
        height: z.number().int().min(64).max(2048).optional().describe("Image height in pixels (default 768)"),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
      get _meta() {
        return showsInline() ? SHOWS_MODEL : undefined;
      },
    },
    handle(async (args) => {
      const camera = parseView(args.view);
      const UNCHANGED = "Nothing was changed.";
      const loose = (o: (typeof args.objects)[number]) => !(o.moves_with_model ?? o.count === undefined);
      for (const o of args.objects) {
        if ((o.count ?? 1) > 1 && !loose(o)) {
          throw new UserError(`"${o.name}" has a count of ${o.count} and moves with the model, but copies are separate things. Leave out moves_with_model, or list each one the model holds with its own position. ${UNCHANGED}`);
        }
      }
      const separate = args.objects.filter(loose).reduce((n, o) => n + (o.count ?? 1), 0);
      if (separate > MAX_THINGS - 1) {
        throw new UserError(`These are ${separate} separate things, but the table takes ${MAX_THINGS - 1} besides the model. ${UNCHANGED}`);
      }

      // The model: from this call, or the one on show.
      const own = args.code !== undefined || args.file !== undefined ? await loadModel(args, args.params) : undefined;
      if (own && !own.outcome.ok) return failure(`The model could not be built. ${UNCHANGED}`, own.outcome.log);
      if (!own && (args.params || args.title)) throw new UserError("`params` and `title` are for a model in the same call: pass its `code` or `file` too. An object has `params` of its own.");
      const built = own?.outcome.ok ? { ...own.outcome, src: own.src } : undefined;
      const onShow = viewer.focused; // asked once: the user can pick another version while the objects are built
      const model = built?.model ?? onShow;
      if (!model) throw new UserError("There is no model yet. Pass the model as `code` or `file` too, or render it first.");
      if (model.is2D) throw new UserError(`The ${built ? "" : "current "}model is a 2D design. Objects can only be shown with a 3D model.`);

      const placed: PlacedObject[] = [];
      const given: boolean[] = [];
      const clumps: { entry: number; solids: number }[] = [];
      for (const [entry, o] of args.objects.entries()) {
        const { src, outcome } = await loadModel(o, o.params);
        if (!outcome.ok) return failure(`"${o.name}" could not be built. ${UNCHANGED}`, outcome.log);
        if (outcome.model.is2D) throw new UserError(`"${o.name}" is a 2D design. linear_extrude() it. ${UNCHANGED}`);
        const position = o.position ?? [0, 0, 0], rotation = o.rotation ?? [0, 0, 0];
        const color = o.color ?? OBJECT_COLORS[entry % OBJECT_COLORS.length];
        const mesh = placeMesh(outcome.model.mesh, position, rotation, color);
        given.push(o.position !== undefined || !loose(o));
        if (loose(o) && outcome.model.solids > 1) clumps.push({ entry, solids: outcome.model.solids });
        placed.push({
          name: o.name.trim() || defaultTitle(src),
          key: `${outcome.model.key}@${JSON.stringify([position, rotation])}`,
          entry,
          color: mainColor(mesh), mesh,
          mass: objectMass(mesh, DEFAULT_PRINT, o.weight_g), // without a weight of its own, massOf() weighs it by the model's settings
          grams: o.weight_g,
          held: !loose(o),
          anywhere: false,
        });
      }
      // Without a position a separate thing stays where it was drawn, unless something is there already: then it goes beside the model.
      const inPlace = [{ mesh: model.mesh }, ...placed.filter((_, i) => given[i])];
      const moved: number[] = [];
      for (const o of placed.filter((_, i) => !given[i])) {
        for (const other of inPlace) if (!o.anywhere) o.anywhere = await clash(other.mesh, o.mesh);
        if (o.anywhere) moved.push(o.entry);
        else inPlace.push(o);
      }
      const objects = layOut(model.mesh, placed.flatMap((o) => Array.from({ length: args.objects[o.entry].count ?? 1 }, (_, copy) => ({ ...o, anywhere: o.anywhere || copy > 0 }))));
      for (const [i, name] of numberDuplicates(objects.map((o) => o.name)).entries()) objects[i].name = name;
      const nameOf = (entry: number) => objects.find((o) => o.entry === entry)!.name; // as in the list, where no two are the same

      let version: ModelVersion;
      if (built) version = record(built.model, built.src, args.title, args.params, objects);
      else viewer.setObjects((version = onShow!), objects);
      const report = await describeObjects(version);
      const viewerUrl = await startViewer();
      const shown = args.see_through_model ? seeThrough(version.mesh) : version.mesh;
      const png = renderMeshPng(mergeMeshes([shown, ...version.objects.map((o) => o.mesh)]), { camera, projection: "perspective", width: args.width ?? 1024, height: args.height ?? 768 });
      const lines = built ? [summary(built.model, built.cached)] : [];
      lines.push(version.objects.length > 0 ? `Shown with ${version.title} (v${version.version}):\n${report}` : `Only ${version.title} (v${version.version}) is shown now.`);
      if (moved.length > 0) lines.push(`Beside the model because they have no position and something is in the way where they were drawn: ${moved.map(nameOf).join(", ")}. Pass a position to put one in its place, for example a lid on its box.`);
      if (clumps.length > 0) lines.push(`Made of solids that are not joined to each other, but one body on the table: ${clumps.map((c) => `${nameOf(c.entry)} (${c.solids} solids)`).join(", ")}. Give each solid an entry of its own, or draw one and use count, to let the user pick them up one by one.`);
      lines.push(whereShown(viewerUrl));
      return { content: [image(png), text(lines.filter(Boolean).join("\n\n"))], ...(await preview(version)) };
    }),
  );

  // -- physics_test -----------------------------------------------------------

  server.tool(
    {
      name: "physics_test",
      title: "Test on a table",
      description:
        "Put the 3D-printed model on a simulated wooden table and see what happens. stand: does it stay up by itself. tip: how far the table can be tilted before it slides or falls over, per direction. push: how hard it can be pushed before it slides or tips. drop: how hard it lands and how it comes to rest. Uses real weight and balance for the plastic, walls and infill. The user can play with the same model by hand in the viewer's Try it mode. For strength and bending use stress_test.",
      schema: z.object({
        ...sourceShape,
        test: z.enum(["stand", "tip", "push", "drop"]),
        rotation: angles
          .optional()
          .describe("Turn the model before it is put down, in degrees like OpenSCAD's rotate([x, y, z]). Default: as modelled."),
        directions: z
          .array(z.number().min(-360).max(360))
          .min(1)
          .max(8)
          .optional()
          .describe("Directions for tip and push, in degrees seen from above: 0 = right (+X), 90 = back (+Y). Default: 0, 90, 180 and 270 for tip, 0 for push."),
        height_mm: z
          .number()
          .min(0)
          .max(2000)
          .optional()
          .describe("push: height above the table where it is pushed (default: halfway up). drop: how high it is dropped from (default 100)."),
        print: printSchema.partial().optional().describe("Print settings to change (default: PLA, 3 walls, 15% infill)"),
        width: z.number().int().min(256).max(2048).optional().describe("Image width in pixels (default 800)"),
        height: z.number().int().min(256).max(2048).optional().describe("Image height in pixels (default 600)"),
        params: paramsSchema,
        title: titleSchema,
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    handle(async (args) => {
      const { src, outcome } = await loadModel(args, args.params);
      if (!outcome.ok) return failure("The model could not be built, so there is nothing to test.", outcome.log);
      const { model } = outcome;
      if (model.is2D) throw new UserError("This is a 2D design. linear_extrude() it to put it on the table.");
      const version = record(model, src, args.title, args.params);
      const viewerUrl = await startViewer();
      const setup = viewer.lab.setup(version.version);
      const print = changePrint(setup.print, args.print);

      const held = version.objects.filter((o) => o.held), loose = version.objects.filter((o) => !o.held);
      const { rotation } = args;
      const run: TableTest =
        args.test === "stand" ? { test: "stand", rotation }
        : args.test === "tip" ? { test: "tip", rotation, directions: args.directions }
        : args.test === "push" ? { test: "push", rotation, directions: args.directions, height: args.height_mm }
        : { test: "drop", rotation, height: args.height_mm ?? 100 };
      const { report, pose, mass, friction, volumeRatio } = await physics.run(
        model.mesh, model.key, print, run,
        held.map((o) => ({ key: o.key, mesh: o.mesh, mass: massOf(o, print) })),
      );
      // Only now: a test that could not run leaves the setup that the viewer shows as it was. Read again,
      // because the user may have changed it in the viewer while the test ran.
      if (args.print) {
        const now = viewer.lab.setup(version.version);
        viewer.lab.setSetup(version.version, { ...now, print: changePrint(now.print, args.print) });
      }

      const lines = [
        report,
        `Weight: ${(mass.mass * 1000).toFixed(1)} g · Centre of mass: [${mass.center.map((v) => Math.round(v * 10) / 10).join(", ")}] in model coordinates · Friction on wood: about ${friction}\nPrint: ${describePrint(print)}`,
      ];
      if (held.length > 0) lines.push(`Tested together with: ${held.map((o) => `${o.name} (${(o.mass.mass * 1000).toFixed(0)} g)`).join(", ")}`);
      if (loose.length > 0) lines.push(`Not part of this test, because it does not move with the model: ${loose.map((o) => o.name).join(", ")}`);
      if (volumeRatio < 0.97) {
        lines.push("Note: walls this thin are partly missing from the simplified shape used for contacts, so treat the result as rough.");
      } else if (volumeRatio > 1.3) {
        lines.push("Note: some inner corners and narrow gaps are filled in the simplified shape used for contacts. That matters for things that go inside the part, less for how it stands.");
      }
      if (viewerUrl) lines.push(`Try it by hand (Try it mode): ${viewerUrl}`);
      const png = renderMeshPng(tableScene(held.length > 0 ? mergeMeshes([model.mesh, ...held.map((o) => o.mesh)]) : model.mesh, pose), { projection: "perspective", width: args.width ?? 800, height: args.height ?? 600 });
      return { content: [image(png), text(lines.join("\n\n"))] };
    }),
  );

  // -- stress_test ------------------------------------------------------------

  const PLACES =
    '{"side": "top"} (bottom/top/left/right/front/back), {"point": [x, y, z]} for the face nearest to that point (add "radius" for a round patch of it), or {"box": {"min": [x, y, z], "max": [x, y, z]}} for all surface in a box. Model coordinates in mm.';

  server.tool(
    {
      name: "stress_test",
      title: "Test strength and bending",
      description:
        "Simulate a load on the 3D-printed model: will it break, how far does it bend, and how much does it sag when the load stays on for days to years (PLA creeps a lot). Accounts for plastic, walls, infill and print direction. Returns a safety factor, stress, bending, sag over time and a picture of the bent part. Anything you leave out keeps the setup shown in the viewer, which the user can edit by clicking faces; call stress_setup to read it. The viewer gets the setup and the result but stays on its tab; switch_viewer_tab shows them to the user.",
      schema: z.object({
        ...sourceShape,
        supports: z.array(supportSchema).min(1).max(32).optional().describe(`What the part is attached to. A side stands for a surface of the room: bottom = floor, top = ceiling, left/right/front/back = walls. at: ${PLACES}`),
        loads: z.array(loadSchema).max(32).optional().describe("Forces on the part. `at` works as in supports."),
        print: printSchema.partial().optional().describe("Print settings to change (default: PLA, 3 walls, 15% infill, printed Z up)"),
        ownWeight: z.boolean().optional().describe("Include the part's own weight (default true)"),
        temperature: z.number().min(-40).max(200).optional().describe("Room temperature in °C (default 23). A parked car in the sun reaches 60 or more."),
        quality: z.enum(["fast", "normal", "fine"]).optional().describe("Finer grids take longer. Use fine for thin walls and final checks."),
        view: z.string().optional().describe(`Camera: ${VIEW_HELP}. Default: iso.`),
        width: z.number().int().min(256).max(2048).optional().describe("Image width in pixels (default 1024)"),
        height: z.number().int().min(256).max(2048).optional().describe("Image height in pixels (default 768)"),
        params: paramsSchema,
        title: titleSchema,
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    handle(async (args) => {
      const camera = parseView(args.view);
      const { src, outcome } = await loadModel(args, args.params);
      if (!outcome.ok) return failure("The model could not be built, so there is nothing to test.", outcome.log);
      const version = record(outcome.model, src, args.title, args.params);
      const viewerUrl = await startViewer();

      const current = viewer.lab.setup(version.version);
      const setup: StressSetup = {
        print: changePrint(current.print, args.print),
        supports: args.supports ?? current.supports,
        loads: args.loads ?? current.loads,
        ownWeight: args.ownWeight ?? current.ownWeight,
        temperature: args.temperature ?? current.temperature,
        quality: args.quality ?? current.quality,
      };
      if (setup.loads.length === 0 && !setup.ownWeight) throw new UserError("There is nothing to test: add a load, or set ownWeight to true.");
      viewer.lab.check(version, setup); // before it replaces what the user set up
      viewer.lab.setSetup(version.version, setup);

      const result = await viewer.lab.run(version);
      const { png, exaggeration } = renderStressPng(result, {
        camera,
        projection: "perspective",
        width: args.width ?? 1024,
        height: args.height ?? 768,
      });
      const lines = [describeResult(setup, result.summary, exaggeration, outcome.model.mesh)];
      if (setup.loads.length === 0) lines.push("Only the part's own weight was tested. Pass `loads` to test it in use.");
      if (version.objects.length > 0) lines.push(`${version.objects.map((o) => o.name).join(", ")}: not part of the force test. Add the weight as a load if the part carries it.`);
      if (viewerUrl) lines.push(`Interactive result (Stress mode): ${viewerUrl}`);
      return { content: [image(png), text(lines.join("\n\n"))] };
    }),
  );

  // -- stress_setup -----------------------------------------------------------

  /** The versions the viewer still has, newest first, for the AI to pick one from. */
  function describeHistory(): string {
    const focused = viewer.focused, latest = viewer.state.latest;
    const lines = [...viewer.state.versions].reverse().map((v) => {
      const notes = [v === latest ? "newest" : "", v === focused ? "the one the user is looking at" : ""].filter(Boolean);
      return `- v${v.version} ${v.title}${notes.length > 0 ? ` (${notes.join(", ")})` : ""}`;
    });
    return `History (pass \`version\` to read the code of one):\n${lines.join("\n")}`;
  }

  /** A version's force test: its setup, the same as JSON, and the last result. */
  function describeForceTest(version: ModelVersion, setup: StressSetup): string[] {
    const result = viewer.lab.result(version.version);
    const none = viewer.lab.resultDropped(version.version) ? "It was tested with this setup, but only the results of the last few versions are kept. Run stress_test again to see it." : "Not tested with this setup yet.";
    return [
      describeSetup(setup),
      `As JSON, for stress_test: ${JSON.stringify(setup)}`,
      result ? `Last result:\n${describeResult(setup, result.summary, 1).split("\n\n").slice(0, 2).join("\n")}` : none,
    ];
  }

  /** One version from the history, with the code to go back to it. */
  function readVersion(number: number): ToolResult {
    const { versions } = viewer.state;
    if (versions.length === 0) throw new UserError("There is no model yet. Render one first.");
    const version = viewer.state.getVersion(number);
    if (!version) throw new UserError(`There is no version ${number} in the history, which has v${versions[0].version} to v${versions.at(-1)!.version}. Call stress_setup without \`version\` for their names.`);

    const { source, path, objects } = version;
    const parts = [`Model: ${version.title} (v${version.version})\n${formatStats(version.stats, { is2D: version.is2D })}`];
    if (objects.length > 0) parts.push(`Shown with it: ${objects.map((o) => o.name).join(", ")}`);
    if (!version.is2D) {
      // Not setup(): that would give a version nobody tested the setup of a later one, and say it was its own.
      const setup = viewer.lab.existingSetup(version.version);
      parts.push(...(setup ? describeForceTest(version, setup) : ["No force test was set up for this version."]));
    }
    if (!source) return { content: [text([...parts, "Its code was not kept."].join("\n\n"))] };
    if (source.params) parts.push(`Rendered with these \`params\`: ${source.params.join("; ")}`);
    if (path) parts.push(`Rendered from the file ${path}, which may have changed since.`);
    const size = Buffer.byteLength(source.code);
    if (size > MAX_INLINE_BYTES) return { content: [text([...parts, `Its code is too large to return (${size} bytes).`].join("\n\n"))] };
    if (path) parts.push("Files that it includes or imports are not part of the code below, and their relative paths only work from its folder. If it has any, save the code as a new file in that folder and render that with `file`.");
    parts.push("To go back to this version, render its code again. The code:");
    // On its own, so that it can be used as it is.
    return { content: [text(parts.join("\n\n")), text(source.code)] };
  }

  server.tool(
    {
      name: "stress_setup",
      title: "Read the force test setup and earlier versions",
      description:
        "Read what is in the viewer. Without `version`: the force test of the model the user is looking at (the faces they clicked to hold or load, the print settings and the last result), the supported plastics and their properties, and the list of earlier versions. Use it before stress_test when the user set something up themselves. With `version`: that version's OpenSCAD code, size and force test, e.g. to go back to it or to see what changed.",
      // Clients may leave out the arguments of a tool that needs none, which an object alone would refuse.
      schema: z.preprocess(
        (args: { version?: number }) => args ?? {},
        z.object({ version: z.number().int().min(1).optional().describe("Number of a version in the viewer's history, e.g. 3 for v3") }),
      ),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    handle(async ({ version }) => {
      if (version !== undefined) return readVersion(version);
      const latest = viewer.focused;
      const parts: string[] = [];
      if (latest) {
        const [setup, ...rest] = describeForceTest(latest, viewer.lab.setup(latest.version));
        parts.push(`Model: ${latest.title} (v${latest.version})\n${setup}`, ...rest);
        if (!viewer.lab.hasEditedSetup) parts.push("Nobody has changed the setup yet: these are the defaults.");
        parts.push(describeHistory());
      } else {
        parts.push("No model yet. Render one first.");
      }
      parts.push(materialTable(Object.values(MATERIALS)));
      return { content: [text(parts.join("\n\n"))] };
    }),
  );

  // -- validate ---------------------------------------------------------------

  server.tool(
    {
      name: "validate",
      title: "Validate code",
      description: "Parse and evaluate OpenSCAD code without building geometry. Fast check for syntax errors, failed assert()s, unknown variables/modules, and echo() output.",
      schema: z.object({ ...sourceShape, params: paramsSchema }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    handle(async (args) => {
      const { result: r } = await evaluateSource(args, (s) => engine.validate(s, args.params), (v) => v.log);
      if (!r.ok) return failure("Validation found errors.", r.log);
      const detail = formatLog(r.log);
      return { content: [text(`Code is valid — no errors.${detail ? `\n\n${detail}` : ""}`)] };
    }),
  );

  // -- open_viewer ------------------------------------------------------------

  server.tool(
    {
      name: "open_viewer",
      title: "Open 3D viewer",
      description: "Open the interactive 3D viewer in the user's browser (rotate/zoom/pan, history, dimensions, STL/3MF download, open in slicer). It updates automatically on every render.",
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    handle(async () => {
      const url = await viewer.start();
      browserOpened = true;
      openUrl(url);
      return {
        content: [text(`Interactive 3D viewer: ${url}\n\nControls: drag to rotate, scroll to zoom, right-drag to pan. It updates automatically on each render.`)],
      };
    }),
  );

  // -- switch_viewer_tab ------------------------------------------------------

  const TABS = {
    model: { mode: "model", label: "Model" },
    try_it: { mode: "table", label: "Try it" },
    stress: { mode: "stress", label: "Stress" },
  } as const;

  server.tool(
    {
      name: "switch_viewer_tab",
      title: "Switch the viewer's tab",
      description:
        "Switch the 3D viewer in the user's browser to another tab. No other tool does this, so use it when you want the user to see something there, e.g. the result of a stress_test. It changes what the user is looking at, so don't switch without a reason. In the Try it tab one render is one rigid body: to let the user handle several separate objects there, add them with show_with_model first.",
      schema: z.object({
        tab: z
          .enum(["model", "try_it", "stress"])
          .describe("model: the model with dimensions, history, code and export. try_it: play with the model on a table by hand. stress: the force test's setup and result."),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    handle(async ({ tab }) => {
      const { mode, label } = TABS[tab];
      if (mode !== "model") {
        const version = viewer.focused;
        if (!version) throw new UserError(`There is no model yet, so the ${label} tab has nothing to show. Render the model first.`);
        if (version.is2D) throw new UserError(`The current model is a 2D design, which only the Model tab can show. linear_extrude() it to use the ${label} tab.`);
      }
      return {
        content: [
          text(
            viewer.showTab(mode)
              ? `The viewer now shows the ${label} tab.`
              : `The viewer is not open in a browser. It will start on the ${label} tab when it is opened; call open_viewer to open it now.`,
          ),
        ],
      };
    }),
  );

  // -- cheatsheet -------------------------------------------------------------

  server.tool(
    {
      name: "cheatsheet",
      title: "OpenSCAD cheatsheet",
      description: "OpenSCAD language quick reference: primitives, transformations, BOSL2 basics and modelling tips.",
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async () => ({ content: [text(OPENSCAD_CHEATSHEET)] }),
  );

  // -- library_docs -----------------------------------------------------------

  server.tool(
    {
      name: "library_docs",
      title: "Look up BOSL2",
      description:
        "Look up the bundled BOSL2 library in its own documentation, which matches the bundled version. A name such as threaded_rod or cuboid gives its usage, arguments, examples and the include lines it needs; so does a term its text refers to, such as \"Specifying Edges\". Other words search the library, e.g. \"snap fit\" or \"worm gear\". A file name such as gears.scad lists what is in it, and BOSL2 lists the files. Check here before using a BOSL2 module you don't know by heart.",
      schema: z.object({
        query: z.string().trim().min(1).max(100).describe('A name, words to search for, or a file name, e.g. "threaded_rod"'),
        examples: z.boolean().optional().describe("Include every example, which can be long (default false: the first ones)"),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    handle(async ({ query, examples }) => ({ content: [text(bundledLibraryDocs().lookup(query, { examples }))] })),
  );

  // -- list_libraries ---------------------------------------------------------

  server.tool(
    {
      name: "list_libraries",
      title: "List OpenSCAD libraries",
      description: "List the OpenSCAD libraries available to models (bundled BOSL2).",
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    handle(async () => {
      const lines: string[] = [];
      const bundled = bundledLibraries();
      if (bundled.length) {
        lines.push("## Bundled (always available)");
        for (const lib of bundled) {
          lines.push(`- ${lib} ${bundledLibraryVersion(lib) ?? ""} — include <${lib}/std.scad>`.replace("  ", " "));
        }
      }
      lines.push("", "For other libraries, render a .scad file with `file` and include them by relative path.");
      return { content: [text(lines.join("\n"))] };
    }),
  );

  // -- get_version ------------------------------------------------------------

  server.tool(
    {
      name: "get_version",
      title: "Engine info",
      description: "Show the OpenSCAD engine (bundled WASM), its version, backend, bundled libraries and server settings.",
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    handle(async () => {
      const info = await engine.describe();
      const rows = Object.entries({
        Server: `${PACKAGE_NAME} ${PACKAGE_VERSION}`,
        ...info,
        "Export folder": opts.outputDir,
        Viewer: viewer.url ?? (showsInline() ? "in the chat; open_viewer opens the one in the browser" : autoOpen ? "opens on first render" : "starts on first render (auto-open disabled)"),
      });
      const notes = opts.notes?.length ? `\n\nNotes:\n${opts.notes.map((n) => `- ${n}`).join("\n")}` : "";
      return { content: [text(rows.map(([k, v]) => `${k}: ${v}`).join("\n") + notes)] };
    }),
  );

  // -- read_scad_file / save_scad_file ----------------------------------------

  server.tool(
    {
      name: "read_scad_file",
      title: "Read .scad file",
      description: "Read an OpenSCAD (.scad) file from disk.",
      schema: z.object({ path: z.string().describe("Absolute path to the .scad file (\"~/\" allowed)") }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    handle(async ({ path }) => {
      const full = resolveScadPath(path);
      let found: Stats;
      try {
        found = statSync(full);
      } catch {
        throw new UserError(`File not found: ${full}`);
      }
      if (!found.isFile()) throw new UserError(`${full} is ${found.isDirectory() ? "a folder, not a file" : "not a regular file"}.`);
      if (found.size > 2 * 1024 * 1024) throw new UserError(`${full} is too large to read (${found.size} bytes).`);
      return { content: [text(await onDisk("read", full, () => readFile(full, "utf8")))] };
    }),
  );

  server.tool(
    {
      name: "save_scad_file",
      title: "Save .scad file",
      description:
        "Save OpenSCAD source to a .scad file so the user keeps an editable copy. Relative paths go into the default output folder. Refuses to replace an existing file unless overwrite=true.",
      schema: z.object({
        path: z.string().describe("Destination .scad path: absolute (\"~/\" allowed) or a file name inside the default output folder"),
        code: z.string().describe("OpenSCAD source code to save"),
        overwrite: z.boolean().optional().describe("Replace the file if it exists (default false)"),
      }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    handle(async ({ path, code, overwrite }) => {
      let target = expandHome(path.trim());
      if (!isAbsolute(target)) target = join(opts.outputDir, target);
      if (extname(target).toLowerCase() !== ".scad") throw new UserError("The path must end in .scad");
      const file = resolve(target);
      if (isFolder(file)) throw new UserError(`${file} is a folder, not a file.`);
      const saved = await onDisk("write", file, async () => {
        await mkdir(dirname(file), { recursive: true });
        if (!overwrite) return writeNew(file, code);
        await writeFile(file, code, "utf8");
        return true;
      });
      if (!saved) throw new UserError(`${file} already exists. Pass overwrite: true to replace it, or choose another name.`);
      target = file;
      return { content: [text(`Saved ${Buffer.byteLength(code)} bytes to ${target}. Render it with file: "${target}".`)] };
    }),
  );

  return {
    server,
    viewer,
    async close() {
      await viewer.stop();
      await physics.dispose();
      await engine.dispose();
    },
  };
}
