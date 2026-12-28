/**
 * The stiffness matrix of the whole part, never stored: every product runs over
 * the cells (all with the same 24 × 24 matrix, scaled) and the support springs.
 */

import type { BrickElement } from "./element.js";

/** Numbers in the upper triangle of a 24 × 24 matrix. Cut cells are many, and symmetric: storing half saves hundreds of MB. */
export const PACKED = 300;

/** Cells in use, with compact node numbers. */
export interface CellSet {
  count: number;
  nodes: number;
  /** 8 node numbers per cell, corners numbered as in element.ts. */
  corners: Int32Array;
  /** Stiffness relative to a solid cell of the same shape: 1 for walls, less with infill. */
  scale: Float64Array;
  /** Number of the cell's own matrix, or -1 when it is a whole cell. */
  own: Int32Array;
  /** Upper triangles of these, row by row: PACKED numbers each, `scale` included. */
  matrices: Float64Array;
  /** Position of each node on the grid (integers), 3 per node. */
  lattice: Int32Array;
  /** Cells around each node: 8 per node, -1 where there is none. Slot c: the cell that has the node as corner c. */
  around: Int32Array;
  /** Some places have several nodes: the two sides of a gap, or pieces that only touch. */
  split: boolean;
}

/**
 * Supports are stiff springs at points spread over the supported surface, each
 * tied to the 8 corners of the cell it lies in. Unlike clamping nodes, that puts
 * a support exactly where it was asked for, whatever the grid.
 */
export interface Springs {
  count: number;
  /** 8 node numbers and their weights per spring. */
  corners: Int32Array;
  weights: Float64Array;
  /** N/mm */
  stiffness: Float64Array;
  /** Outward surface direction for springs that only act along it; zero for springs acting in all directions. */
  normal: Float64Array;
  /** 1 = in contact. Resting supports let go where the part lifts off. */
  active: Uint8Array;
}

export class Operator {
  readonly cells: CellSet;
  readonly springs: Springs;
  readonly element: BrickElement;
  /** Spring numbers at each node, for assembling single rows. */
  #springStart: Int32Array;
  #springList: Int32Array;
  readonly #move = new Float64Array(24);
  readonly #force = new Float64Array(24);

  constructor(cells: CellSet, springs: Springs, element: BrickElement) {
    this.cells = cells;
    this.springs = springs;
    this.element = element;
    const start = new Int32Array(cells.nodes + 1);
    for (let i = 0; i < springs.count * 8; i++) start[springs.corners[i] + 1]++;
    for (let i = 0; i < cells.nodes; i++) start[i + 1] += start[i];
    const next = start.slice(), list = new Int32Array(springs.count * 8);
    for (let i = 0; i < springs.count * 8; i++) list[next[springs.corners[i]]++] = i >> 3;
    this.#springStart = start;
    this.#springList = list;
  }

  get size(): number {
    return this.cells.nodes * 3;
  }

  /** y = K x */
  apply(x: Float64Array, y: Float64Array): void {
    y.fill(0);
    this.#applyCells(x, y);
    this.#applyCutCells(x, y);
    const { count, corners, weights, stiffness, normal, active } = this.springs;
    for (let s = 0; s < count; s++) {
      if (!active[s]) continue;
      let ux = 0, uy = 0, uz = 0;
      for (let a = s * 8; a < s * 8 + 8; a++) {
        const w = weights[a], i = corners[a] * 3;
        ux += w * x[i];
        uy += w * x[i + 1];
        uz += w * x[i + 2];
      }
      const nx = normal[s * 3], ny = normal[s * 3 + 1], nz = normal[s * 3 + 2];
      if (nx !== 0 || ny !== 0 || nz !== 0) {
        const un = ux * nx + uy * ny + uz * nz;
        ux = un * nx;
        uy = un * ny;
        uz = un * nz;
      }
      const k = stiffness[s];
      for (let a = s * 8; a < s * 8 + 8; a++) {
        const w = k * weights[a], i = corners[a] * 3;
        y[i] += w * ux;
        y[i + 1] += w * uy;
        y[i + 2] += w * uz;
      }
    }
  }

  /**
   * Row of node `i` as 3 × 3 blocks: neighbours into `cols`, blocks (9 numbers
   * each) into `blocks`. Returns how many. `slot` is scratch for 27 numbers.
   */
  row(i: number, cols: Int32Array, blocks: Float64Array, slot: Int32Array): number {
    const { corners, around, lattice, own, matrices } = this.cells;
    slot.fill(-1);
    let count = 0;
    const x = lattice[i * 3] - 1, y = lattice[i * 3 + 1] - 1, z = lattice[i * 3 + 2] - 1;
    const at = (j: number): number => {
      const key = lattice[j * 3] - x + 3 * (lattice[j * 3 + 1] - y) + 9 * (lattice[j * 3 + 2] - z);
      let s = slot[key];
      // Where a gap ends, both of its sides can be neighbours of one node.
      if (s >= 0 && cols[s] !== j) for (s = count - 1; s >= 0 && cols[s] !== j; ) s--;
      if (s < 0) {
        s = slot[key] = count++;
        cols[s] = j;
        blocks.fill(0, s * 9, s * 9 + 9);
      }
      return s * 9;
    };
    for (let a = 0; a < 8; a++) {
      const e = around[i * 8 + a];
      if (e < 0) continue;
      if (own[e] >= 0) {
        // Entry (i, j) of a packed triangle sits at i · 24 - i · (i + 1) / 2 + j, for i ≤ j.
        const base = own[e] * PACKED;
        for (let b = 0; b < 8; b++) {
          const o = at(corners[e * 8 + b]);
          for (let r = 0; r < 3; r++) {
            for (let s = 0; s < 3; s++) {
              const p = a * 3 + r, q = b * 3 + s, i = Math.min(p, q), j = Math.max(p, q);
              blocks[o + r * 3 + s] += matrices[base + i * 24 - (i * (i + 1)) / 2 + j];
            }
          }
        }
        continue;
      }
      const k = this.element.stiffness, c = this.cells.scale[e];
      for (let b = 0; b < 8; b++) {
        const o = at(corners[e * 8 + b]);
        for (let r = 0; r < 3; r++) {
          const q = (a * 3 + r) * 24 + b * 3;
          blocks[o + r * 3] += c * k[q];
          blocks[o + r * 3 + 1] += c * k[q + 1];
          blocks[o + r * 3 + 2] += c * k[q + 2];
        }
      }
    }
    const sp = this.springs;
    for (let q = this.#springStart[i]; q < this.#springStart[i + 1]; q++) {
      const s = this.#springList[q];
      if (!sp.active[s]) continue;
      let wi = 0;
      for (let a = s * 8; a < s * 8 + 8; a++) if (sp.corners[a] === i) wi = sp.weights[a];
      if (wi === 0) continue;
      const nx = sp.normal[s * 3], ny = sp.normal[s * 3 + 1], nz = sp.normal[s * 3 + 2];
      const all = nx === 0 && ny === 0 && nz === 0;
      for (let a = s * 8; a < s * 8 + 8; a++) {
        const v = sp.stiffness[s] * wi * sp.weights[a];
        if (v === 0) continue;
        const o = at(sp.corners[a]);
        if (all) {
          blocks[o] += v;
          blocks[o + 4] += v;
          blocks[o + 8] += v;
        } else {
          blocks[o] += v * nx * nx;
          blocks[o + 1] += v * nx * ny;
          blocks[o + 2] += v * nx * nz;
          blocks[o + 3] += v * ny * nx;
          blocks[o + 4] += v * ny * ny;
          blocks[o + 5] += v * ny * nz;
          blocks[o + 6] += v * nz * nx;
          blocks[o + 7] += v * nz * ny;
          blocks[o + 8] += v * nz * nz;
        }
      }
    }
    return count;
  }

  /**
   * y += K x over the cells. Per cell: corner values → sums and differences, the
   * 8 small blocks (see symmetryBlocks in element.ts), and back. Unrolled, because
   * this loop is where nearly all the time goes; written out it is several times
   * faster than nested loops over small arrays.
   */
  #applyCells(x: Float64Array, y: Float64Array): void {
    const { count, corners, scale, own } = this.cells;
    const b = this.element.blocks;
    const b0 = b[0], b1 = b[1], b2 = b[2], b3 = b[3], b4 = b[4], b5 = b[5], b6 = b[6], b7 = b[7];
    const b8 = b[8], b9 = b[9], b10 = b[10], b11 = b[11], b12 = b[12], b13 = b[13], b14 = b[14], b15 = b[15];
    const b16 = b[16], b17 = b[17], b18 = b[18], b19 = b[19], b20 = b[20], b21 = b[21], b22 = b[22], b23 = b[23];
    const b24 = b[24], b25 = b[25], b26 = b[26], b27 = b[27], b28 = b[28], b29 = b[29], b30 = b[30], b31 = b[31];
    const b32 = b[32], b33 = b[33], b34 = b[34], b35 = b[35], b36 = b[36], b37 = b[37], b38 = b[38], b39 = b[39];
    const b40 = b[40], b41 = b[41], b42 = b[42], b43 = b[43], b44 = b[44], b45 = b[45], b46 = b[46], b47 = b[47];
    for (let e = 0; e < count; e++) {
      if (own[e] >= 0) continue;
      const o = e * 8, c = scale[e];
      const n0 = corners[o] * 3, n1 = corners[o + 1] * 3, n2 = corners[o + 2] * 3, n3 = corners[o + 3] * 3;
      const n4 = corners[o + 4] * 3, n5 = corners[o + 5] * 3, n6 = corners[o + 6] * 3, n7 = corners[o + 7] * 3;
      const xp0 = x[n0] + x[n1], xm0 = x[n0] - x[n1];
      const xp1 = x[n2] + x[n3], xm1 = x[n2] - x[n3];
      const xp2 = x[n4] + x[n5], xm2 = x[n4] - x[n5];
      const xp3 = x[n6] + x[n7], xm3 = x[n6] - x[n7];
      const xpp0 = xp0 + xp1, xpm0 = xp0 - xp1, xpp1 = xp2 + xp3, xpm1 = xp2 - xp3;
      const xmp0 = xm0 + xm1, xmm0 = xm0 - xm1, xmp1 = xm2 + xm3, xmm1 = xm2 - xm3;
      const x0 = xpp0 + xpp1, x4 = xpp0 - xpp1, x1 = xmp0 + xmp1, x5 = xmp0 - xmp1;
      const x2 = xpm0 + xpm1, x6 = xpm0 - xpm1, x3 = xmm0 + xmm1, x7 = xmm0 - xmm1;
      const yp0 = x[n0 + 1] + x[n1 + 1], ym0 = x[n0 + 1] - x[n1 + 1];
      const yp1 = x[n2 + 1] + x[n3 + 1], ym1 = x[n2 + 1] - x[n3 + 1];
      const yp2 = x[n4 + 1] + x[n5 + 1], ym2 = x[n4 + 1] - x[n5 + 1];
      const yp3 = x[n6 + 1] + x[n7 + 1], ym3 = x[n6 + 1] - x[n7 + 1];
      const ypp0 = yp0 + yp1, ypm0 = yp0 - yp1, ypp1 = yp2 + yp3, ypm1 = yp2 - yp3;
      const ymp0 = ym0 + ym1, ymm0 = ym0 - ym1, ymp1 = ym2 + ym3, ymm1 = ym2 - ym3;
      const y0 = ypp0 + ypp1, y4 = ypp0 - ypp1, y1 = ymp0 + ymp1, y5 = ymp0 - ymp1;
      const y2 = ypm0 + ypm1, y6 = ypm0 - ypm1, y3 = ymm0 + ymm1, y7 = ymm0 - ymm1;
      const zp0 = x[n0 + 2] + x[n1 + 2], zm0 = x[n0 + 2] - x[n1 + 2];
      const zp1 = x[n2 + 2] + x[n3 + 2], zm1 = x[n2 + 2] - x[n3 + 2];
      const zp2 = x[n4 + 2] + x[n5 + 2], zm2 = x[n4 + 2] - x[n5 + 2];
      const zp3 = x[n6 + 2] + x[n7 + 2], zm3 = x[n6 + 2] - x[n7 + 2];
      const zpp0 = zp0 + zp1, zpm0 = zp0 - zp1, zpp1 = zp2 + zp3, zpm1 = zp2 - zp3;
      const zmp0 = zm0 + zm1, zmm0 = zm0 - zm1, zmp1 = zm2 + zm3, zmm1 = zm2 - zm3;
      const z0 = zpp0 + zpp1, z4 = zpp0 - zpp1, z1 = zmp0 + zmp1, z5 = zmp0 - zmp1;
      const z2 = zpm0 + zpm1, z6 = zpm0 - zpm1, z3 = zmm0 + zmm1, z7 = zmm0 - zmm1;
      const fx1 = c * (b0 * x1 + b1 * y2 + b2 * z4);
      const fy2 = c * (b1 * x1 + b3 * y2 + b4 * z4);
      const fz4 = c * (b2 * x1 + b4 * y2 + b5 * z4);
      const fx0 = c * (b6 * x0 + b7 * y3 + b8 * z5);
      const fy3 = c * (b7 * x0 + b9 * y3 + b10 * z5);
      const fz5 = c * (b8 * x0 + b10 * y3 + b11 * z5);
      const fx3 = c * (b12 * x3 + b13 * y0 + b14 * z6);
      const fy0 = c * (b13 * x3 + b15 * y0 + b16 * z6);
      const fz6 = c * (b14 * x3 + b16 * y0 + b17 * z6);
      const fx2 = c * (b18 * x2 + b19 * y1 + b20 * z7);
      const fy1 = c * (b19 * x2 + b21 * y1 + b22 * z7);
      const fz7 = c * (b20 * x2 + b22 * y1 + b23 * z7);
      const fx5 = c * (b24 * x5 + b25 * y6 + b26 * z0);
      const fy6 = c * (b25 * x5 + b27 * y6 + b28 * z0);
      const fz0 = c * (b26 * x5 + b28 * y6 + b29 * z0);
      const fx4 = c * (b30 * x4 + b31 * y7 + b32 * z1);
      const fy7 = c * (b31 * x4 + b33 * y7 + b34 * z1);
      const fz1 = c * (b32 * x4 + b34 * y7 + b35 * z1);
      const fx7 = c * (b36 * x7 + b37 * y4 + b38 * z2);
      const fy4 = c * (b37 * x7 + b39 * y4 + b40 * z2);
      const fz2 = c * (b38 * x7 + b40 * y4 + b41 * z2);
      const fx6 = c * (b42 * x6 + b43 * y5 + b44 * z3);
      const fy5 = c * (b43 * x6 + b45 * y5 + b46 * z3);
      const fz3 = c * (b44 * x6 + b46 * y5 + b47 * z3);
      const fxp0 = fx0 + fx1, fxm0 = fx0 - fx1;
      const fxp1 = fx2 + fx3, fxm1 = fx2 - fx3;
      const fxp2 = fx4 + fx5, fxm2 = fx4 - fx5;
      const fxp3 = fx6 + fx7, fxm3 = fx6 - fx7;
      const fxpp0 = fxp0 + fxp1, fxpm0 = fxp0 - fxp1, fxpp1 = fxp2 + fxp3, fxpm1 = fxp2 - fxp3;
      const fxmp0 = fxm0 + fxm1, fxmm0 = fxm0 - fxm1, fxmp1 = fxm2 + fxm3, fxmm1 = fxm2 - fxm3;
      y[n0] += fxpp0 + fxpp1;
      y[n1] += fxmp0 + fxmp1;
      y[n2] += fxpm0 + fxpm1;
      y[n3] += fxmm0 + fxmm1;
      y[n4] += fxpp0 - fxpp1;
      y[n5] += fxmp0 - fxmp1;
      y[n6] += fxpm0 - fxpm1;
      y[n7] += fxmm0 - fxmm1;
      const fyp0 = fy0 + fy1, fym0 = fy0 - fy1;
      const fyp1 = fy2 + fy3, fym1 = fy2 - fy3;
      const fyp2 = fy4 + fy5, fym2 = fy4 - fy5;
      const fyp3 = fy6 + fy7, fym3 = fy6 - fy7;
      const fypp0 = fyp0 + fyp1, fypm0 = fyp0 - fyp1, fypp1 = fyp2 + fyp3, fypm1 = fyp2 - fyp3;
      const fymp0 = fym0 + fym1, fymm0 = fym0 - fym1, fymp1 = fym2 + fym3, fymm1 = fym2 - fym3;
      y[n0 + 1] += fypp0 + fypp1;
      y[n1 + 1] += fymp0 + fymp1;
      y[n2 + 1] += fypm0 + fypm1;
      y[n3 + 1] += fymm0 + fymm1;
      y[n4 + 1] += fypp0 - fypp1;
      y[n5 + 1] += fymp0 - fymp1;
      y[n6 + 1] += fypm0 - fypm1;
      y[n7 + 1] += fymm0 - fymm1;
      const fzp0 = fz0 + fz1, fzm0 = fz0 - fz1;
      const fzp1 = fz2 + fz3, fzm1 = fz2 - fz3;
      const fzp2 = fz4 + fz5, fzm2 = fz4 - fz5;
      const fzp3 = fz6 + fz7, fzm3 = fz6 - fz7;
      const fzpp0 = fzp0 + fzp1, fzpm0 = fzp0 - fzp1, fzpp1 = fzp2 + fzp3, fzpm1 = fzp2 - fzp3;
      const fzmp0 = fzm0 + fzm1, fzmm0 = fzm0 - fzm1, fzmp1 = fzm2 + fzm3, fzmm1 = fzm2 - fzm3;
      y[n0 + 2] += fzpp0 + fzpp1;
      y[n1 + 2] += fzmp0 + fzmp1;
      y[n2 + 2] += fzpm0 + fzpm1;
      y[n3 + 2] += fzmm0 + fzmm1;
      y[n4 + 2] += fzpp0 - fzpp1;
      y[n5 + 2] += fzmp0 - fzmp1;
      y[n6 + 2] += fzpm0 - fzpm1;
      y[n7 + 2] += fzmm0 - fzmm1;
    }
  }
  #applyCutCells(x: Float64Array, y: Float64Array): void {
    const { count, corners, own, matrices } = this.cells;
    const u = this.#move, f = this.#force;
    for (let e = 0; e < count; e++) {
      if (own[e] < 0) continue;
      const o = e * 8;
      for (let a = 0; a < 8; a++) {
        const i = corners[o + a] * 3;
        u[a * 3] = x[i];
        u[a * 3 + 1] = x[i + 1];
        u[a * 3 + 2] = x[i + 2];
      }
      f.fill(0);
      let q = own[e] * PACKED;
      for (let i = 0; i < 24; i++) {
        const ui = u[i];
        let sum = matrices[q++] * ui;
        for (let j = i + 1; j < 24; j++, q++) {
          const k = matrices[q];
          sum += k * u[j];
          f[j] += k * ui;
        }
        f[i] += sum;
      }
      for (let a = 0; a < 8; a++) {
        const i = corners[o + a] * 3;
        y[i] += f[a * 3];
        y[i + 1] += f[a * 3 + 1];
        y[i + 2] += f[a * 3 + 2];
      }
    }
  }
}
