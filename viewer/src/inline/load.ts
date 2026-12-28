import { MESH_TOOL, type MeshChunk, type Preview } from "../../../src/inline/protocol.js";
import { decodeViewerMeshes, type ViewerMesh } from "../lib/mesh.js";
import type { Host } from "./host.js";

/** Gets the model and the objects shown with it from the server. Errors carry the server's own explanation. */
export async function loadMeshes(host: Pick<Host, "callTool">, preview: Preview): Promise<ViewerMesh[]> {
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let offset = 0;
  let total: number;
  do {
    const result = await host.callTool(MESH_TOOL, { preview: preview.id, offset });
    const chunk = result.structuredContent as MeshChunk | undefined;
    if (result.isError || !chunk?.data) throw new Error(result.content?.find((c) => c.type === "text")?.text ?? "The server sent no model.");
    const bytes = Uint8Array.from(atob(chunk.data), (c) => c.charCodeAt(0));
    chunks.push(bytes);
    offset += bytes.length;
    total = chunk.total;
  } while (offset < total);
  const unpacked = new Blob(chunks).stream().pipeThrough(new DecompressionStream("gzip"));
  return decodeViewerMeshes(await new Response(unpacked).arrayBuffer());
}
