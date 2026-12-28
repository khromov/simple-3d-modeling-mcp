/** Stress at the grid nodes from the movement of the cells. */

import type { VoxelModel } from "../lab/voxelize.js";
import type { CutElement } from "./element.js";
import type { CellSet } from "./operator.js";

/**
 * Mean of the corner stresses of the cells around each node, 6 numbers per node, MPa
 * in solid plastic. Exact for bending of walls in line with the grid. Nearly empty
 * cells barely count: their strain says little about the real surface.
 *
 * `cornerStress` as in element.ts; `source` is each cell's place on the grid.
 */
export function nodalStress(cells: CellSet, source: Int32Array, voxels: VoxelModel, cornerStress: Float64Array, cut: CutElement, u: Float64Array): Float64Array {
  const { count, nodes, corners, own } = cells;
  const out = new Float64Array(nodes * 6), weight = new Float64Array(nodes);
  const local = new Float64Array(24), corner = new Float64Array(48);
  for (let e = 0; e < count; e++) {
    for (let a = 0; a < 8; a++) for (let k = 0; k < 3; k++) local[a * 3 + k] = u[corners[e * 8 + a] * 3 + k];
    if (own[e] >= 0) cut.cornerStress(voxels.cuts!.weights, voxels.cuts!.index[source[e]] * 27, local, corner);
    else {
      for (let i = 0; i < 48; i++) {
        let v = 0;
        for (let j = 0, row = i * 24; j < 24; j++) v += cornerStress[row + j] * local[j];
        corner[i] = v;
      }
    }
    const fill = voxels.fill[source[e]], w = fill < 0.3 ? fill * 1e-3 : fill;
    for (let a = 0; a < 8; a++) {
      const node = corners[e * 8 + a];
      weight[node] += w;
      for (let k = 0; k < 6; k++) out[node * 6 + k] += w * corner[a * 6 + k];
    }
  }
  for (let i = 0; i < nodes; i++) for (let k = 0; k < 6; k++) out[i * 6 + k] /= weight[i];
  return out;
}
