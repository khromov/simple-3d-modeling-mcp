/**
 * Indexed triangle mesh used throughout the server (previews, viewer, exports).
 */

export interface Mesh {
  /** x, y, z per vertex. */
  positions: Float32Array;
  /** Three vertex indices per triangle. */
  indices: Uint32Array;
  /**
   * RGBA per triangle (4 bytes each), or undefined when the source carried no
   * colour information. Faces OpenSCAD left uncoloured use {@link DEFAULT_FACE_COLOR}.
   */
  colors?: Uint8Array;
}

/** Colour OpenSCAD assigns to geometry without an explicit color() (#F9D72C). */
export const DEFAULT_FACE_COLOR: readonly [number, number, number] = [249, 215, 44];
/** Colour OpenSCAD gives faces cut by difference() when they have no color() (#9DCB51). */
export const DEFAULT_CUT_COLOR: readonly [number, number, number] = [157, 203, 81];

export function triangleCount(mesh: Mesh): number {
  return mesh.indices.length / 3;
}

/** True for OpenSCAD's implicit colours, i.e. faces the user did not colour. */
export function isDefaultColor(r: number, g: number, b: number): boolean {
  return (
    (r === DEFAULT_FACE_COLOR[0] && g === DEFAULT_FACE_COLOR[1] && b === DEFAULT_FACE_COLOR[2]) ||
    (r === DEFAULT_CUT_COLOR[0] && g === DEFAULT_CUT_COLOR[1] && b === DEFAULT_CUT_COLOR[2])
  );
}

/** True when at least one face has an explicit (non-default) colour. */
export function hasExplicitColors(mesh: Mesh): boolean {
  const c = mesh.colors;
  if (!c) return false;
  for (let i = 0; i < c.length; i += 4) {
    if (!isDefaultColor(c[i], c[i + 1], c[i + 2])) return true;
  }
  return false;
}

const outward = new WeakMap<Mesh, Mesh>();

/**
 * The mesh with its faces looking outwards. OpenSCAD passes on a polyhedron() or an
 * imported STL whose faces are listed the wrong way round just as it is.
 */
export function facingOutward(mesh: Mesh): Mesh {
  const known = outward.get(mesh);
  if (known) return known;
  const { positions: p, indices: x } = mesh;
  let volume = 0;
  for (let t = 0; t < x.length; t += 3) {
    const a = x[t] * 3, b = x[t + 1] * 3, c = x[t + 2] * 3;
    volume += p[a] * (p[b + 1] * p[c + 2] - p[b + 2] * p[c + 1]) - p[a + 1] * (p[b] * p[c + 2] - p[b + 2] * p[c]) + p[a + 2] * (p[b] * p[c + 1] - p[b + 1] * p[c]);
  }
  let result = mesh;
  if (volume < 0) {
    const indices = x.slice();
    for (let t = 0; t < x.length; t += 3) [indices[t + 1], indices[t + 2]] = [x[t + 2], x[t + 1]];
    result = { ...mesh, indices };
    outward.set(result, result);
  }
  outward.set(mesh, result);
  return result;
}

/** Several meshes as one, keeping their colours. Only for pictures: the parts stay separate shells. */
export function mergeMeshes(meshes: Mesh[]): Mesh {
  const positions = new Float32Array(meshes.reduce((n, m) => n + m.positions.length, 0));
  const indices = new Uint32Array(meshes.reduce((n, m) => n + m.indices.length, 0));
  const colors = new Uint8Array((indices.length / 3) * 4);
  let p = 0, i = 0;
  for (const m of meshes) {
    positions.set(m.positions, p);
    for (let k = 0; k < m.indices.length; k++) indices[i + k] = m.indices[k] + p / 3;
    if (m.colors) colors.set(m.colors, (i / 3) * 4);
    else for (let t = 0; t < m.indices.length / 3; t++) colors.set([...DEFAULT_FACE_COLOR, 255], (i / 3 + t) * 4);
    p += m.positions.length;
    i += m.indices.length;
  }
  return { positions, indices, colors };
}

/** Approximate memory footprint, used for cache accounting. */
export function meshByteSize(mesh: Mesh): number {
  return mesh.positions.byteLength + mesh.indices.byteLength + (mesh.colors?.byteLength ?? 0);
}

/**
 * Merge vertices with bit-identical coordinates. STL input stores every
 * triangle corner separately; slicers and 3MF consumers want shared vertices.
 */
export function weldVertices(mesh: Mesh): Mesh {
  const { positions, indices } = mesh;
  const bits = new Uint32Array(positions.buffer, positions.byteOffset, positions.length);
  const map = new Map<string, number>();
  const remap = new Uint32Array(positions.length / 3);
  const out: number[] = [];
  for (let v = 0; v < remap.length; v++) {
    const key = `${bits[v * 3]},${bits[v * 3 + 1]},${bits[v * 3 + 2]}`;
    let idx = map.get(key);
    if (idx === undefined) {
      idx = out.length / 3;
      map.set(key, idx);
      out.push(positions[v * 3], positions[v * 3 + 1], positions[v * 3 + 2]);
    }
    remap[v] = idx;
  }
  const newIndices = new Uint32Array(indices.length);
  for (let i = 0; i < indices.length; i++) newIndices[i] = remap[indices[i]];
  return { positions: Float32Array.from(out), indices: newIndices, colors: mesh.colors };
}
