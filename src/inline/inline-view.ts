/**
 * The 3D view in the chat, for clients that support MCP Apps: which clients do,
 * the page they show, and the models it can load.
 */

import { randomUUID } from "node:crypto";
import { mkdir, open, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { homedir, platform } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { gzip } from "node:zlib";
import type { ClientCapabilities } from "tmcp";
import { UserError } from "../errors.js";
import { INLINE_VIEW_FILE } from "../paths.js";
import { encodeViewerMesh } from "../viewer/viewer-server.js";
import type { ModelVersion } from "../viewer/viewer-state.js";
import type { MeshChunk, Preview } from "./protocol.js";

/** The MCP Apps extension, under which clients list the kinds of page they can show. */
export const UI_EXTENSION = "io.modelcontextprotocol/ui";
export const UI_MIME_TYPE = "text/html;profile=mcp-app";
export const INLINE_VIEW_URI = "ui://sketchpad-3d/view.html";

/** Some clients refuse results over 1 MB. As base64, a piece takes a third more than this. */
const CHUNK_BYTES = 512 * 1024;

export function supportsInlineView(capabilities: ClientCapabilities | undefined): boolean {
  const mimeTypes = capabilities?.extensions?.[UI_EXTENSION]?.mimeTypes;
  return Array.isArray(mimeTypes) && mimeTypes.includes(UI_MIME_TYPE);
}

/** The page: one file with everything in it, because the client's sandbox lets it load nothing else. */
export async function inlineViewPage(): Promise<string> {
  try {
    return await readFile(INLINE_VIEW_FILE, "utf8");
  } catch {
    throw new Error("The view for the chat has not been built. Run `npm run build`.");
  }
}

/**
 * Where servers of the same user find each other's previews. Not the temp folder and no XDG_CACHE_HOME: clients pass
 * on few environment variables, not always the same ones, and each process would look somewhere else.
 */
const CACHES: Partial<Record<NodeJS.Platform, string>> = { darwin: "Library/Caches", win32: "AppData/Local" };
export const PREVIEW_DIR = join(homedir(), CACHES[platform()] ?? ".cache", "sketchpad-3d", "previews");

const MAX_AGE_MS = 7 * 24 * 3600 * 1000;
/** A file that is not complete after this long never will be. */
const MAX_WRITING_MS = 3600 * 1000;

const ID = /^([0-9a-f-]{36})\/(\d+\.\d+)$/;
const FILE = /^[0-9a-f-]{36}_\d+\.\d+\.gz(\.tmp)?$/;

/**
 * The models that views in the chat can load. The oldest ones go first: their views then show the tool's picture.
 *
 * They are also kept as files, because the view may ask another process than the one that made the model: Claude
 * Desktop can run one copy of the server for the AI's tool calls and another one for the chat window.
 */
export class PreviewStore {
  /** Clients keep old results. After a restart, those must not find the new models that have the same numbers. */
  readonly #run = randomUUID();
  readonly #packed = new Map<string, Promise<Buffer>>();

  constructor(
    readonly maxPreviews = 30,
    readonly dir = PREVIEW_DIR,
  ) {}

  /** Keeps a version as it is now: the objects shown with it can change later. Done once other processes can load it too. */
  async add(version: ModelVersion): Promise<Preview> {
    const id = `${this.#run}/${version.version}.${version.objectsRevision}`;
    const preview = { id, title: version.title, is2D: version.is2D, size: version.stats.size, objects: version.objects.map((o) => o.name) };
    let packed = this.#packed.get(id);
    if (!packed) {
      const parts = [version.mesh, ...version.objects.map((o) => o.mesh)];
      packed = promisify(gzip)(Buffer.concat(parts.map((mesh) => encodeViewerMesh({ mesh }))));
      this.#packed.set(id, packed);
      for (const oldest of this.#packed.keys()) {
        if (this.#packed.size <= this.maxPreviews) break;
        this.#packed.delete(oldest);
      }
    }
    // Without the file, only this process has the model. That is enough for most clients.
    await this.#save(id, await packed).catch(() => {});
    return preview;
  }

  async read(id: string, offset: number): Promise<MeshChunk> {
    const packed = await this.#packed.get(id);
    const chunk = packed ? { bytes: packed.subarray(offset, offset + CHUNK_BYTES), total: packed.length } : await this.#load(id, offset).catch(() => undefined);
    if (!chunk) throw new UserError("This model is no longer in memory. Render it again to see it in 3D.");
    return { data: chunk.bytes.toString("base64"), total: chunk.total };
  }

  async #save(id: string, packed: Buffer): Promise<void> {
    await mkdir(this.dir, { recursive: true, mode: 0o700 });
    const file = this.#fileOf(id);
    // Under its name only once it is complete.
    try {
      await writeFile(`${file}.tmp`, packed, { mode: 0o600 });
      await rename(`${file}.tmp`, file);
    } catch (e) {
      await rm(`${file}.tmp`, { force: true });
      throw e;
    }
    await this.#cleanUp(file);
  }

  /** Removes the oldest files, but not the one just saved. Other processes do the same, so any file can be gone by now. */
  async #cleanUp(saved: string): Promise<void> {
    const paths = (await readdir(this.dir)).filter((name) => FILE.test(name)).map((name) => join(this.dir, name));
    const files = await Promise.all(paths.map(async (path) => ({ path, time: await stat(path).then((s) => s.mtimeMs, () => 0) })));
    const [unfinished, others] = [files.filter((f) => f.path.endsWith(".tmp")), files.filter((f) => !f.path.endsWith(".tmp") && f.path !== saved)];
    others.sort((a, b) => b.time - a.time);
    const old = [
      ...others.filter(({ time }, i) => i >= this.maxPreviews - 1 || time < Date.now() - MAX_AGE_MS),
      ...unfinished.filter(({ time }) => time < Date.now() - MAX_WRITING_MS),
    ];
    await Promise.all(old.map(({ path }) => rm(path, { force: true })));
  }

  async #load(id: string, offset: number): Promise<{ bytes: Buffer; total: number }> {
    const file = await open(this.#fileOf(id));
    try {
      const total = (await file.stat()).size;
      const bytes = Buffer.alloc(Math.max(0, Math.min(CHUNK_BYTES, total - offset)));
      await file.read(bytes, 0, bytes.length, offset);
      return { bytes, total };
    } finally {
      await file.close();
    }
  }

  #fileOf(id: string): string {
    const m = ID.exec(id); // comes from the client, and must not lead out of the folder
    if (!m) throw new Error("Not the name of a preview.");
    return join(this.dir, `${m[1]}_${m[2]}.gz`);
  }
}

/** Whether a viewer runs there. The one that has the model can be gone: its process may have ended since. */
export async function viewerRuns(url: string, patienceMs = 2000): Promise<boolean> {
  try {
    // Not "localhost", which can stand for two addresses of which only one answers.
    const res = await fetch(new URL("/lab/materials", url.replace("localhost", "127.0.0.1")), { signal: AbortSignal.timeout(patienceMs) });
    return res.ok && Array.isArray(((await res.json()) as { materials?: unknown }).materials);
  } catch (e) {
    // It took the connection and is busy, as during a long turntable: the page loads once that is done. One that is gone refuses at once.
    return (e as Error).name === "TimeoutError";
  }
}
