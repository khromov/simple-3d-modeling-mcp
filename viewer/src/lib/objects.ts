import type { MassProperties } from "../../../src/lab/types.js";
import type { ViewerMesh } from "./mesh.js";

/** Another object shown together with the model (show_with_model). Its mesh is in the model's coordinates. */
export interface ShownObject {
  name: string;
  color: string;
  /** Copies of one thing share it: they look, weigh and collide the same, and differ only in place. */
  entry: number;
  /** Moves with the model; otherwise a thing of its own on the table. */
  held: boolean;
  /** Nobody said where it goes: any free place on the table will do. Its mesh lies beside the model. */
  anywhere: boolean;
  /** Weighs what the print settings make of it, instead of a given weight. */
  printed: boolean;
  mass: MassProperties;
  mesh: ViewerMesh;
}

/** Several meshes as one, e.g. a case with the phone in it. */
export function mergeViewerMeshes(meshes: ViewerMesh[]): ViewerMesh {
  if (meshes.length === 1) return meshes[0];
  const triangles = meshes.reduce((n, m) => n + m.triangles, 0);
  const merged: ViewerMesh = { triangles, positions: new Float32Array(triangles * 9), colors: new Float32Array(triangles * 9), defaultMask: new Uint8Array(triangles) };
  let t = 0;
  for (const m of meshes) {
    merged.positions.set(m.positions, t * 9);
    merged.colors.set(m.colors, t * 9);
    merged.defaultMask.set(m.defaultMask, t);
    t += m.triangles;
  }
  return merged;
}
