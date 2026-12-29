/**
 * The 3D view in the chat, for clients that support MCP Apps: which clients do,
 * the page they show, and the models it can load.
 */

import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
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

/** The models that views in the chat can load. The oldest ones go first: their views then show the tool's picture. */
export class PreviewStore {
  /** Clients keep old results. After a restart, those must not find the new models that have the same numbers. */
  readonly #run = randomUUID();
  readonly #packed = new Map<string, () => Promise<Buffer>>();

  constructor(readonly maxPreviews = 30) {}

  /** Keeps a version as it is now: the objects shown with it can change later. */
  add(version: ModelVersion): Preview {
    const id = `${this.#run}/${version.version}.${version.objectsRevision}`;
    if (!this.#packed.has(id)) {
      const parts = [version.mesh, ...version.objects.map((o) => o.mesh)];
      let packed: Promise<Buffer> | undefined;
      this.#packed.set(id, () => (packed ??= promisify(gzip)(Buffer.concat(parts.map((mesh) => encodeViewerMesh({ mesh }))))));
      for (const oldest of this.#packed.keys()) {
        if (this.#packed.size <= this.maxPreviews) break;
        this.#packed.delete(oldest);
      }
    }
    return { id, title: version.title, is2D: version.is2D, size: version.stats.size, objects: version.objects.map((o) => o.name) };
  }

  async read(id: string, offset: number): Promise<MeshChunk> {
    const pack = this.#packed.get(id);
    if (!pack) throw new UserError("This model is no longer in memory. Render it again to see it in 3D.");
    const packed = await pack();
    return { data: packed.subarray(offset, offset + CHUNK_BYTES).toString("base64"), total: packed.length };
  }
}
