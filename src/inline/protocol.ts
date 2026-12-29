/**
 * What the server and the 3D view in the chat agree on. The view is an MCP App
 * (https://modelcontextprotocol.io/extensions/apps): a page that the client shows
 * in the conversation, next to the result of a tool call. Also bundled into the
 * view, so no Node APIs here.
 */

/** Key in the `_meta` of a tool result that says which model the view shows. The AI does not get to see it. */
export const PREVIEW_META = "sketchpad-3d/preview";

/** The tool the view loads the model with. It is hidden from the AI. */
export const MESH_TOOL = "read_preview_mesh";

/** The tool behind the view's button for the viewer in the browser. Hidden from the AI too, which has open_viewer. */
export const VIEWER_TOOL = "open_preview_viewer";

export interface Preview {
  /** Names the model for MESH_TOOL. Not reused after a restart of the server. */
  id: string;
  title: string;
  is2D: boolean;
  /** mm */
  size: [number, number, number];
  /** Names of the other objects shown with the model. */
  objects: string[];
  /** Start with the model turning. */
  spin?: boolean;
  /** Address of the viewer that has this model in its history, for VIEWER_TOOL. */
  viewer?: string;
}

/**
 * One piece of a preview's meshes: `data` is base64. The pieces together are gzip, and hold the model and
 * then each object, in the format of encodeViewerMesh (src/viewer/viewer-server.ts).
 */
export interface MeshChunk {
  data: string;
  /** Size of all pieces together, in bytes. */
  total: number;
}
