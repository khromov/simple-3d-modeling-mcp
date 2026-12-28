/**
 * Rigid motions of a part and what is needed to stop them. Used to find parts
 * that nothing holds, before (and while) the solver runs into them.
 */

import type { Vec3 } from "../lab/types.js";

/** Three movements and three rotations (rotation · size, so all six are lengths). */
export type RigidMotion = number[];

/** Movement of point `p` in a rigid motion about `center`. */
export function rigidAt(m: RigidMotion, center: Vec3, size: number, p: ArrayLike<number>, offset = 0): Vec3 {
  const x = (p[offset] - center[0]) / size, y = (p[offset + 1] - center[1]) / size, z = (p[offset + 2] - center[2]) / size;
  return [m[0] + m[4] * z - m[5] * y, m[1] + m[5] * x - m[3] * z, m[2] + m[3] * y - m[4] * x];
}

export const RIGID_MOTIONS: RigidMotion[] = [0, 1, 2, 3, 4, 5].map((i) => [0, 1, 2, 3, 4, 5].map((k) => (i === k ? 1 : 0)));

/** Eigenvalues and eigenvectors (as rows) of a small symmetric matrix, by Jacobi rotations. */
export function eigenSymmetric(matrix: number[][]): { values: number[]; vectors: number[][] } {
  const n = matrix.length;
  const a = matrix.map((r) => r.slice());
  const v: number[][] = a.map((_, i) => a.map((_, k) => (i === k ? 1 : 0)));
  for (let sweep = 0; sweep < 60; sweep++) {
    let off = 0, diagonal = 0;
    for (let i = 0; i < n; i++) {
      diagonal += a[i][i] ** 2;
      for (let j = 0; j < i; j++) off += a[i][j] ** 2;
    }
    if (off <= 1e-30 * diagonal || off === 0) break;
    for (let p = 0; p < n; p++) {
      for (let q = p + 1; q < n; q++) {
        if (a[p][q] === 0) continue;
        const theta = (a[q][q] - a[p][p]) / (2 * a[p][q]);
        const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
        const c = 1 / Math.sqrt(t * t + 1), s = t * c;
        for (let k = 0; k < n; k++) [a[k][p], a[k][q]] = [c * a[k][p] - s * a[k][q], s * a[k][p] + c * a[k][q]];
        for (let k = 0; k < n; k++) [a[p][k], a[q][k]] = [c * a[p][k] - s * a[q][k], s * a[p][k] + c * a[q][k]];
        for (let k = 0; k < n; k++) [v[p][k], v[q][k]] = [c * v[p][k] - s * v[q][k], s * v[p][k] + c * v[q][k]];
      }
    }
  }
  return { values: a.map((r, i) => r[i]), vectors: v };
}

/** Solves a small symmetric system; null when it has no reliable solution. */
export function solveSmall(matrix: number[][], rhs: number[], reference: number): number[] | null {
  const { values, vectors } = eigenSymmetric(matrix);
  if (values.some((v) => v < 1e-6 * reference)) return null;
  const out = rhs.map(() => 0);
  vectors.forEach((vec, i) => {
    const c = vec.reduce((s, v, k) => s + v * rhs[k], 0) / values[i];
    vec.forEach((v, k) => (out[k] += c * v));
  });
  return out;
}
