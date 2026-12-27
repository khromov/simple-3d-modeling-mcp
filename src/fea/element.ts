/**
 * The solver's only element: an 8-node brick with Wilson's incompatible modes,
 * condensed out. A plain 8-node brick is far too stiff in bending when a wall is
 * one or two cells thick; the extra modes (1 - ξ²), (1 - η²), (1 - ζ²) let it
 * curve, and for a rectangular brick they make pure bending exact.
 *
 * Every cell of the grid has the same shape and material, so whole cells share a
 * single stiffness matrix and only differ by a scale factor (infill). Cells that the
 * surface cuts through get their own matrix, integrated over the part that is inside
 * (class CutElement): smearing the plastic over the whole cell instead would make
 * slanted walls act thicker than they are.
 *
 * Corner numbering: bit 0 = +x, bit 1 = +y, bit 2 = +z. Degrees of freedom are
 * (corner · 3 + axis). Strain order: xx, yy, zz, xy, yz, zx (engineering shear).
 */

import type { Axis, Material, Vec3 } from "../lab/types.js";

export interface BrickElement {
  /** 24 × 24 stiffness, row-major, N/mm. */
  stiffness: Float64Array;
  /** The same matrix as 8 symmetric 3 × 3 blocks (xx, xy, xz, yy, yz, zz), see {@link symmetryBlocks}. */
  blocks: Float64Array;
  /** Stress at the 8 corners from the 24 corner movements: 8 × 6 × 24. */
  cornerStress: Float64Array;
}

/** Solves A X = B in place (B: n × m) by Gauss-Jordan elimination with pivoting. */
export function solveDense(a: Float64Array, n: number, b: Float64Array, m: number): void {
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(a[r * n + c]) > Math.abs(a[p * n + c])) p = r;
    if (p !== c) {
      for (let k = 0; k < n; k++) [a[c * n + k], a[p * n + k]] = [a[p * n + k], a[c * n + k]];
      for (let k = 0; k < m; k++) [b[c * m + k], b[p * m + k]] = [b[p * m + k], b[c * m + k]];
    }
    const inv = 1 / a[c * n + c];
    for (let k = 0; k < n; k++) a[c * n + k] *= inv;
    for (let k = 0; k < m; k++) b[c * m + k] *= inv;
    for (let r = 0; r < n; r++) {
      const f = r === c ? 0 : a[r * n + c];
      if (f === 0) continue;
      for (let k = 0; k < n; k++) a[r * n + k] -= f * a[c * n + k];
      for (let k = 0; k < m; k++) b[r * m + k] -= f * b[c * m + k];
    }
  }
}

/**
 * 6 × 6 elasticity matrix of a print: the same in every direction within a layer,
 * different across layers (`up`). The coupling and the shear modulus across layers
 * are not in the material table; both use the geometric mean of the two moduli,
 * which is exact when they are equal and always gives a valid (positive) material.
 */
export function elasticity(material: Pick<Material, "modulus" | "modulusAcross" | "poisson">, up: Axis): Float64Array {
  const { modulus: ea, modulusAcross: ez, poisson: nu } = material;
  const u = "xyz".indexOf(up);
  const mean = Math.sqrt(ea * ez);
  const compliance = new Float64Array(9);
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) {
      compliance[i * 3 + j] = i === j ? 1 / (i === u ? ez : ea) : -nu / (i === u || j === u ? mean : ea);
    }
  }
  const normal = Float64Array.from([1, 0, 0, 0, 1, 0, 0, 0, 1]);
  solveDense(compliance, 3, normal, 3);
  const d = new Float64Array(36);
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) d[i * 6 + j] = normal[i * 3 + j];
  // Shear planes in strain order: xy, yz, zx.
  [[0, 1], [1, 2], [2, 0]].forEach(([i, j], k) => {
    d[(3 + k) * 7] = (i === u || j === u ? mean : ea) / (2 * (1 + nu));
  });
  return d;
}

/** Fills one 6-row strain column: a movement along `axis` with gradient `g`. */
function strainColumn(out: Float64Array, cols: number, col: number, axis: number, g: Vec3): void {
  out[axis * cols + col] = g[axis];
  if (axis === 0) {
    out[3 * cols + col] = g[1];
    out[5 * cols + col] = g[2];
  } else if (axis === 1) {
    out[3 * cols + col] = g[0];
    out[4 * cols + col] = g[2];
  } else {
    out[4 * cols + col] = g[1];
    out[5 * cols + col] = g[0];
  }
}

/** Strain at (ξ, η, ζ): 6 × 24 from the corners, 6 × 9 from the incompatible modes. */
function strainMatrices(p: Vec3, h: Vec3): { b: Float64Array; g: Float64Array } {
  const b = new Float64Array(6 * 24);
  const g = new Float64Array(6 * 9);
  for (let a = 0; a < 8; a++) {
    const s: Vec3 = [a & 1 ? 1 : -1, a & 2 ? 1 : -1, a & 4 ? 1 : -1];
    const f = [1 + s[0] * p[0], 1 + s[1] * p[1], 1 + s[2] * p[2]];
    const grad: Vec3 = [
      (s[0] * f[1] * f[2]) / (4 * h[0]),
      (s[1] * f[0] * f[2]) / (4 * h[1]),
      (s[2] * f[0] * f[1]) / (4 * h[2]),
    ];
    for (let axis = 0; axis < 3; axis++) strainColumn(b, 24, a * 3 + axis, axis, grad);
  }
  for (let m = 0; m < 3; m++) {
    const grad: Vec3 = [0, 0, 0];
    grad[m] = (-4 * p[m]) / h[m];
    for (let axis = 0; axis < 3; axis++) strainColumn(g, 9, m * 3 + axis, axis, grad);
  }
  return { b, g };
}

/** out += w · Aᵀ D B, with A: 6 × na and B: 6 × nb. */
function addProduct(out: Float64Array, a: Float64Array, na: number, d: Float64Array, b: Float64Array, nb: number, w: number): void {
  const db = new Float64Array(6 * nb);
  for (let i = 0; i < 6; i++) {
    for (let k = 0; k < 6; k++) {
      const v = d[i * 6 + k];
      if (v !== 0) for (let j = 0; j < nb; j++) db[i * nb + j] += v * b[k * nb + j];
    }
  }
  for (let i = 0; i < na; i++) {
    for (let k = 0; k < 6; k++) {
      const v = a[k * na + i] * w;
      if (v !== 0) for (let j = 0; j < nb; j++) out[i * nb + j] += v * db[k * nb + j];
    }
  }
}

export function brickElement(h: Vec3, d: Float64Array): BrickElement {
  const kuu = new Float64Array(24 * 24);
  const kau = new Float64Array(9 * 24);
  const kaa = new Float64Array(9 * 9);
  const q = 1 / Math.sqrt(3);
  const w = (h[0] * h[1] * h[2]) / 8;
  for (let i = 0; i < 8; i++) {
    const { b, g } = strainMatrices([i & 1 ? q : -q, i & 2 ? q : -q, i & 4 ? q : -q], h);
    addProduct(kuu, b, 24, d, b, 24, w);
    addProduct(kau, g, 9, d, b, 24, w);
    addProduct(kaa, g, 9, d, g, 9, w);
  }
  // Mode amplitudes follow from the corner movements: a = -Kaa⁻¹ Kau u.
  const modes = Float64Array.from(kau);
  solveDense(kaa, 9, modes, 24);
  const stiffness = kuu;
  for (let i = 0; i < 24; i++) {
    for (let k = 0; k < 9; k++) {
      const v = kau[k * 24 + i];
      if (v !== 0) for (let j = 0; j < 24; j++) stiffness[i * 24 + j] -= v * modes[k * 24 + j];
    }
  }
  for (let i = 0; i < 24; i++) {
    for (let j = 0; j < i; j++) stiffness[i * 24 + j] = stiffness[j * 24 + i] = (stiffness[i * 24 + j] + stiffness[j * 24 + i]) / 2;
  }

  const cornerStress = new Float64Array(8 * 6 * 24);
  for (let c = 0; c < 8; c++) {
    const { b, g } = strainMatrices([c & 1 ? 1 : -1, c & 2 ? 1 : -1, c & 4 ? 1 : -1], h);
    for (let i = 0; i < 6; i++) {
      for (let k = 0; k < 9; k++) {
        const v = g[i * 9 + k];
        if (v !== 0) for (let j = 0; j < 24; j++) b[i * 24 + j] -= v * modes[k * 24 + j];
      }
    }
    for (let i = 0; i < 6; i++) {
      for (let k = 0; k < 6; k++) {
        const v = d[i * 6 + k];
        if (v !== 0) for (let j = 0; j < 24; j++) cornerStress[(c * 6 + i) * 24 + j] += v * b[k * 24 + j];
      }
    }
  }
  return { stiffness, blocks: symmetryBlocks(stiffness), cornerStress };
}

/**
 * A rectangular brick with this material has three mirror planes, so its stiffness
 * falls apart into eight independent 3 × 3 blocks once the corner values of each
 * axis are replaced by their sums and differences (a Walsh-Hadamard transform):
 * K = H B H. Multiplying through B takes about a quarter of the work of the full
 * 24 × 24 matrix. Block p couples pattern p^1 of x, p^2 of y and p^4 of z.
 */
function symmetryBlocks(k: Float64Array): Float64Array {
  const sign = (a: number, m: number) => {
    const v = a & m;
    return (v ^ (v >> 1) ^ (v >> 2)) & 1 ? -1 : 1;
  };
  const entry = (ci: number, mi: number, cj: number, mj: number) => {
    let sum = 0;
    for (let a = 0; a < 8; a++) for (let b = 0; b < 8; b++) sum += sign(a, mi) * sign(b, mj) * k[(a * 3 + ci) * 24 + b * 3 + cj];
    return sum / 64;
  };
  const out = new Float64Array(48);
  for (let p = 0; p < 8; p++) {
    const m = [p ^ 1, p ^ 2, p ^ 4];
    [[0, 0], [0, 1], [0, 2], [1, 1], [1, 2], [2, 2]].forEach(([i, j], n) => {
      out[p * 6 + n] = entry(i, m[i], j, m[j]);
    });
  }
  return out;
}

/**
 * Stiffness left in the empty part of a cut cell, relative to solid. Its outer
 * corners may be tied to nothing else, and would be free to move without it.
 */
const EMPTY_STIFFNESS = 3e-3;
/** With less of the cell filled than this, the extra bending modes have too little to hold on to. */
const MODES_FROM_FILL = 0.3;

/** Makes matrices for cells that the surface cuts through, from the weights of CutCells. */
export class CutElement {
  readonly #d: Float64Array;
  readonly #whole: BrickElement;
  readonly #volume: number;
  /** Strain matrices at the 27 points: 6 × 33 (corners, then modes), and AᵀDA for each. */
  readonly #strain: Float64Array[] = [];
  readonly #energy: Float64Array[] = [];
  readonly #corner: Float64Array[] = [];
  // Scratch
  readonly #sum = new Float64Array(33 * 33);
  readonly #mean = new Float64Array(6 * 33);
  readonly #modes = new Float64Array(9 * 24);

  constructor(h: Vec3, d: Float64Array, whole: BrickElement) {
    this.#d = d;
    this.#whole = whole;
    this.#volume = h[0] * h[1] * h[2];
    const strainAt = (p: Vec3) => {
      const { b, g } = strainMatrices(p, h);
      const a = new Float64Array(6 * 33);
      for (let r = 0; r < 6; r++) {
        a.set(b.subarray(r * 24, r * 24 + 24), r * 33);
        a.set(g.subarray(r * 9, r * 9 + 9), r * 33 + 24);
      }
      return a;
    };
    for (let i = 0; i < 27; i++) {
      const a = strainAt([(i % 3) - 1, (Math.floor(i / 3) % 3) - 1, Math.floor(i / 9) - 1]);
      const e = new Float64Array(33 * 33);
      addProduct(e, a, 33, d, a, 33, 1);
      this.#strain.push(a);
      this.#energy.push(e);
    }
    for (let c = 0; c < 8; c++) this.#corner.push(strainAt([c & 1 ? 1 : -1, c & 2 ? 1 : -1, c & 4 ? 1 : -1]));
  }

  /** Sums up the cell: energy matrix, mean strain and the mode amplitudes. Returns whether modes are used. */
  #gather(weights: Float64Array, at: number): boolean {
    const sum = this.#sum.fill(0), mean = this.#mean.fill(0), modes = this.#modes;
    let fill = 0;
    for (let p = 0; p < 27; p++) {
      const w = weights[at + p];
      fill += w;
      if (w === 0) continue;
      const e = this.#energy[p], a = this.#strain[p];
      for (let i = 0; i < 33 * 33; i++) sum[i] += w * e[i];
      for (let i = 0; i < 6 * 33; i++) mean[i] += w * a[i];
    }
    if (fill < MODES_FROM_FILL) return false;
    for (let i = 0; i < 6 * 33; i++) mean[i] /= fill;
    // The modes must not do any work against constant stress, or uniform tension would
    // come out wrong: take their mean strain out. (In a whole cell it is zero already.)
    const meanModes = new Float64Array(6 * 9), stressMean = new Float64Array(6 * 33);
    for (let r = 0; r < 6; r++) for (let k = 0; k < 9; k++) meanModes[r * 9 + k] = mean[r * 33 + 24 + k];
    for (let i = 0; i < 6; i++) for (let k = 0; k < 6; k++) for (let j = 0; j < 33; j++) stressMean[i * 33 + j] += this.#d[i * 6 + k] * mean[k * 33 + j];
    for (let i = 0; i < 9; i++) {
      for (let j = 0; j < 33; j++) {
        let v = 0;
        for (let r = 0; r < 6; r++) v += meanModes[r * 9 + i] * stressMean[r * 33 + j];
        sum[(24 + i) * 33 + j] -= fill * v;
        if (j < 24) sum[j * 33 + 24 + i] = sum[(24 + i) * 33 + j];
      }
    }
    const kaa = new Float64Array(81);
    let trace = 0;
    for (let i = 0; i < 9; i++) {
      for (let j = 0; j < 9; j++) kaa[i * 9 + j] = sum[(24 + i) * 33 + 24 + j];
      trace += kaa[i * 10];
      for (let j = 0; j < 24; j++) modes[i * 24 + j] = sum[(24 + i) * 33 + j];
    }
    for (let i = 0; i < 9; i++) kaa[i * 10] += trace * 1e-4;
    solveDense(kaa, 9, modes, 24);
    return true;
  }

  /** Writes the 24 × 24 stiffness, times `scale`. */
  stiffness(weights: Float64Array, at: number, scale: number, out: Float64Array, to: number): void {
    const modes = this.#gather(weights, at), sum = this.#sum, whole = this.#whole.stiffness;
    let fill = 0;
    for (let p = 0; p < 27; p++) fill += weights[at + p];
    for (let i = 0; i < 24; i++) {
      for (let j = 0; j < 24; j++) {
        let v = sum[i * 33 + j];
        if (modes) for (let k = 0; k < 9; k++) v -= sum[i * 33 + 24 + k] * this.#modes[k * 24 + j];
        out[to + i * 24 + j] = scale * (v * this.#volume + EMPTY_STIFFNESS * (1 - fill) * whole[i * 24 + j]);
      }
    }
    for (let i = 0; i < 24; i++) for (let j = 0; j < i; j++) out[to + i * 24 + j] = out[to + j * 24 + i] = (out[to + i * 24 + j] + out[to + j * 24 + i]) / 2;
  }

  /** Stress at the 8 corners from the corner movements `u` (24 numbers): 8 × 6, MPa in solid plastic. */
  cornerStress(weights: Float64Array, at: number, u: Float64Array, out: Float64Array): void {
    const useModes = this.#gather(weights, at), mean = this.#mean;
    const a = new Float64Array(9), strain = new Float64Array(6);
    if (useModes) for (let i = 0; i < 9; i++) for (let j = 0; j < 24; j++) a[i] -= this.#modes[i * 24 + j] * u[j];
    for (let c = 0; c < 8; c++) {
      const m = this.#corner[c];
      for (let r = 0; r < 6; r++) {
        strain[r] = 0;
        for (let j = 0; j < 24; j++) strain[r] += m[r * 33 + j] * u[j];
        if (useModes) for (let k = 0; k < 9; k++) strain[r] += (m[r * 33 + 24 + k] - mean[r * 33 + 24 + k]) * a[k];
      }
      for (let r = 0; r < 6; r++) {
        let v = 0;
        for (let k = 0; k < 6; k++) v += this.#d[r * 6 + k] * strain[k];
        out[c * 6 + r] = v;
      }
    }
  }
}
