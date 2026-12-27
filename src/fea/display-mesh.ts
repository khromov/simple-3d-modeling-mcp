/** Surface helpers: the finer mesh the result is shown on, and sharp inner corners. */

import { weldVertices, type Mesh } from "../geometry/mesh.js";
import type { Vec3 } from "../lab/types.js";

const MAX_TRIANGLES = 160_000;

/** Key of an undirected edge; exact for up to 2^26 vertices. */
const edgeKey = (a: number, b: number) => (a < b ? a * 67108864 + b : b * 67108864 + a);

/**
 * Splits edges longer than `maxEdge` in half until none are left. Whether an edge
 * is split depends on that edge alone, so neighbouring triangles always agree and
 * the surface stays closed when it is drawn bent.
 */
export function refineSurface(mesh: Mesh, maxEdge: number): { positions: Float32Array; indices: Uint32Array } {
  const welded = weldVertices(mesh);
  let area = 0;
  const p = welded.positions;
  for (let t = 0; t < welded.indices.length; t += 3) {
    const [a, b, c] = [0, 1, 2].map((k) => welded.indices[t + k] * 3);
    const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2];
    const vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2];
    area += Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) / 2;
  }
  // Splitting stops between maxEdge / 2 and maxEdge; about 4 areas of (0.7 maxEdge)² / 2 per triangle.
  const limit = Math.max(maxEdge, Math.sqrt(area / (0.22 * MAX_TRIANGLES)));
  const positions: number[] = Array.from(p);
  let indices: number[] = Array.from(welded.indices);
  for (let round = 0; round < 20 && indices.length / 3 < MAX_TRIANGLES; round++) {
    const middle = new Map<number, number>();
    const split = (a: number, b: number): number => {
      const dx = positions[a * 3] - positions[b * 3], dy = positions[a * 3 + 1] - positions[b * 3 + 1], dz = positions[a * 3 + 2] - positions[b * 3 + 2];
      if (dx * dx + dy * dy + dz * dz <= limit * limit) return -1;
      const key = edgeKey(a, b);
      let m = middle.get(key);
      if (m === undefined) {
        m = positions.length / 3;
        positions.push((positions[a * 3] + positions[b * 3]) / 2, (positions[a * 3 + 1] + positions[b * 3 + 1]) / 2, (positions[a * 3 + 2] + positions[b * 3 + 2]) / 2);
        middle.set(key, m);
      }
      return m;
    };
    const next: number[] = [];
    for (let t = 0; t < indices.length; t += 3) {
      let a = indices[t], b = indices[t + 1], c = indices[t + 2];
      let ab = split(a, b), bc = split(b, c), ca = split(c, a);
      const count = (ab >= 0 ? 1 : 0) + (bc >= 0 ? 1 : 0) + (ca >= 0 ? 1 : 0);
      if (count === 0) next.push(a, b, c);
      else if (count === 3) next.push(a, ab, ca, ab, b, bc, ca, bc, c, ab, bc, ca);
      else {
        // Turn the triangle so that ab is split and, with two splits, ca is not.
        while (ab < 0 || (count === 2 && ca >= 0)) {
          [a, b, c] = [b, c, a];
          [ab, bc, ca] = [bc, ca, ab];
        }
        if (count === 1) next.push(a, ab, c, ab, b, c);
        else next.push(ab, b, bc, a, ab, bc, a, bc, c);
      }
    }
    if (middle.size === 0) break;
    indices = next;
  }
  return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
}

/** Edges where the surface folds inwards by more than 30°, as pairs of points. */
export function innerCorners(mesh: Mesh): [Vec3, Vec3][] {
  const { positions: p, indices: idx } = weldVertices(mesh);
  const point = (i: number): Vec3 => [p[i * 3], p[i * 3 + 1], p[i * 3 + 2]];
  const triangles = idx.length / 3;
  const normals = new Float64Array(idx.length);
  for (let t = 0; t < triangles; t++) {
    const a = point(idx[t * 3]), b = point(idx[t * 3 + 1]), c = point(idx[t * 3 + 2]);
    const u = b.map((v, k) => v - a[k]), v = c.map((w, k) => w - a[k]);
    const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    const length = Math.hypot(...n) || 1;
    for (let k = 0; k < 3; k++) normals[t * 3 + k] = n[k] / length;
  }
  const seen = new Map<number, number>();
  const out: [Vec3, Vec3][] = [];
  for (let t = 0; t < triangles; t++) {
    for (let k = 0; k < 3; k++) {
      const a = idx[t * 3 + k], b = idx[t * 3 + ((k + 1) % 3)];
      const key = edgeKey(a, b), other = seen.get(key);
      if (other === undefined) {
        seen.set(key, t);
        continue;
      }
      const dot = normals[t * 3] * normals[other * 3] + normals[t * 3 + 1] * normals[other * 3 + 1] + normals[t * 3 + 2] * normals[other * 3 + 2];
      if (dot > Math.cos(Math.PI / 6)) continue;
      // Folded inwards when this triangle's far corner lies in front of the other one.
      const far = point(idx[t * 3 + ((k + 2) % 3)]), at = point(a);
      const front = (far[0] - at[0]) * normals[other * 3] + (far[1] - at[1]) * normals[other * 3 + 1] + (far[2] - at[2]) * normals[other * 3 + 2];
      if (front > 0) out.push([at, point(b)]);
    }
  }
  return out;
}

export function distanceToSegment(p: Vec3, [a, b]: [Vec3, Vec3]): number {
  const d = b.map((v, k) => v - a[k]);
  const length2 = d[0] ** 2 + d[1] ** 2 + d[2] ** 2;
  const t = length2 === 0 ? 0 : Math.min(1, Math.max(0, ((p[0] - a[0]) * d[0] + (p[1] - a[1]) * d[1] + (p[2] - a[2]) * d[2]) / length2));
  return Math.hypot(p[0] - a[0] - t * d[0], p[1] - a[1] - t * d[1], p[2] - a[2] - t * d[2]);
}
