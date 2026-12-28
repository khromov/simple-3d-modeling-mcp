/**
 * Preconditioner for the conjugate gradient solver: smoothed-aggregation
 * multigrid. Nodes are grouped into blocks of about 3 × 3 × 3, and every block
 * gets the six motions of a rigid body as its coarse unknowns. Long, thin parts
 * bend by blocks shifting and turning almost rigidly, which is what a simple
 * preconditioner needs thousands of iterations for. The coarse problem is
 * grouped again until it is small enough to solve directly.
 *
 * Blocks never join nodes that no cell connects, so two walls with a gap between
 * them move independently on the coarse levels too.
 */

import type { Operator } from "./operator.js";

/** Unknowns per node: 3 on the grid itself, 6 (movement, rotation · scale) on the coarse levels. */
type BlockSize = 3 | 6;

/** Sparse matrix in rows of dense blocks. */
interface BlockRows {
  start: Int32Array;
  cols: Int32Array;
  values: Float64Array | Float32Array;
}

interface Level {
  nodes: number;
  bs: BlockSize;
  apply(x: Float64Array, y: Float64Array): void;
  /** Writes row i and returns its number of blocks. */
  row(i: number, cols: Int32Array, blocks: Float64Array): number;
  maxRow: number;
  /** Inverse of each diagonal block. */
  inverse: Float64Array;
  /** Largest eigenvalue of inverse · matrix. */
  lambda: number;
  /** Block position of each node, for grouping, and its real position. */
  lattice: Int32Array;
  center: Float64Array;
  /** Length that makes rotations comparable to movements (coarse levels). */
  scale: number;
  // Work vectors
  x: Float64Array;
  b: Float64Array;
  r: Float64Array;
  d: Float64Array;
  t: Float64Array;
  /** To the next level: rows of bs × 6 blocks. */
  transfer?: BlockRows;
}

/** Largest coarse problem solved directly, in nodes of 6 unknowns. */
const DIRECT_NODES = 130;
/** The smoother works on eigenvalues from lambda / SMOOTH_RANGE up to lambda. */
const SMOOTH_RANGE = 12;
const SMOOTH_STEPS = 2;

/** Growable typed arrays for building sparse rows of unknown length. Single precision: a preconditioner need not be exact. */
class RowBuilder {
  readonly size: number;
  start: Int32Array;
  cols: Int32Array;
  values: Float32Array;
  count = 0;
  constructor(rows: number, size: number, guess: number) {
    this.size = size;
    this.start = new Int32Array(rows + 1);
    this.cols = new Int32Array(guess);
    this.values = new Float32Array(guess * size);
  }
  push(col: number, from: Float64Array): void {
    if (this.count === this.cols.length) {
      const length = Math.ceil(this.count * 1.3) + 16;
      const cols = new Int32Array(length), values = new Float32Array(length * this.size);
      cols.set(this.cols);
      values.set(this.values);
      this.cols = cols;
      this.values = values;
    }
    this.cols[this.count] = col;
    this.values.set(from, this.count * this.size);
    this.count++;
  }
}

/**
 * Inverse of a small symmetric block. Blocks can lack stiffness in some direction
 * (the rotation of a one-node group, for example), hence the tiny extra diagonal.
 */
function invertBlock(a: Float64Array, n: number, out: Float64Array, offset: number): void {
  let trace = 0;
  for (let i = 0; i < n; i++) trace += a[i * n + i];
  const eps = trace > 0 ? (trace / n) * 1e-9 : 1;
  // Cholesky, then invert the factor.
  const l = new Float64Array(n * n);
  for (let j = 0; j < n; j++) {
    for (let i = j; i < n; i++) {
      let v = a[i * n + j] + (i === j ? eps : 0);
      for (let k = 0; k < j; k++) v -= l[i * n + k] * l[j * n + k];
      l[i * n + j] = i === j ? Math.sqrt(Math.max(v, eps)) : v / l[j * n + j];
    }
  }
  const inv = new Float64Array(n * n);
  for (let j = 0; j < n; j++) {
    for (let i = j; i < n; i++) {
      let v = i === j ? 1 : 0;
      for (let k = j; k < i; k++) v -= l[i * n + k] * inv[k * n + j];
      inv[i * n + j] = v / l[i * n + i];
    }
  }
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      let v = 0;
      for (let k = Math.max(i, j); k < n; k++) v += inv[k * n + i] * inv[k * n + j];
      out[offset + i * n + j] = v;
    }
  }
}

function finishLevel(level: Omit<Level, "inverse" | "lambda" | "x" | "b" | "r" | "d" | "t">): Level {
  const { nodes, bs } = level;
  const inverse = new Float64Array(nodes * bs * bs);
  const cols = new Int32Array(level.maxRow), blocks = new Float64Array(level.maxRow * bs * bs);
  const diagonal = new Float64Array(bs * bs);
  for (let i = 0; i < nodes; i++) {
    const count = level.row(i, cols, blocks);
    for (let q = 0; q < count; q++) if (cols[q] === i) diagonal.set(blocks.subarray(q * bs * bs, (q + 1) * bs * bs));
    invertBlock(diagonal, bs, inverse, i * bs * bs);
  }
  const vector = () => new Float64Array(nodes * bs);
  const full: Level = { ...level, inverse, lambda: 1, x: vector(), b: vector(), r: vector(), d: vector(), t: vector() };
  full.lambda = largestEigenvalue(full);
  return full;
}

/** out = inverse · v, block by block. */
function applyInverse({ nodes, bs, inverse }: Level, v: Float64Array, out: Float64Array): void {
  if (bs === 3) {
    for (let i = 0, q = 0; i < nodes * 3; i += 3, q += 9) {
      const a = v[i], b = v[i + 1], c = v[i + 2];
      out[i] = inverse[q] * a + inverse[q + 1] * b + inverse[q + 2] * c;
      out[i + 1] = inverse[q + 3] * a + inverse[q + 4] * b + inverse[q + 5] * c;
      out[i + 2] = inverse[q + 6] * a + inverse[q + 7] * b + inverse[q + 8] * c;
    }
    return;
  }
  for (let i = 0, q = 0; i < nodes * 6; i += 6) {
    for (let r = 0; r < 6; r++, q += 6) {
      out[i + r] = inverse[q] * v[i] + inverse[q + 1] * v[i + 1] + inverse[q + 2] * v[i + 2] + inverse[q + 3] * v[i + 3] + inverse[q + 4] * v[i + 4] + inverse[q + 5] * v[i + 5];
    }
  }
}

/** Power iteration, with a margin because it approaches from below. */
function largestEigenvalue(level: Level): number {
  const { d: v, t: av, r: w } = level;
  let seed = 12345;
  for (let i = 0; i < v.length; i++) {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff; // fixed sequence: results must be repeatable
    v[i] = seed / 0x7fffffff - 0.5;
  }
  let lambda = 1;
  for (let k = 0; k < 14; k++) {
    let norm = 0;
    for (let i = 0; i < v.length; i++) norm = Math.max(norm, Math.abs(v[i]));
    if (norm === 0) return 1;
    for (let i = 0; i < v.length; i++) v[i] /= norm;
    level.apply(v, av);
    applyInverse(level, av, w);
    let top = 0, bottom = 0;
    for (let i = 0; i < v.length; i++) {
      top += w[i] * av[i];
      bottom += v[i] * av[i];
    }
    if (bottom > 0) lambda = top / bottom;
    v.set(w);
  }
  return lambda * 1.08;
}

/** Groups nodes: blocks of about 3 per axis, split where the matrix does not connect them. */
function aggregate(level: Level): { group: Int32Array; count: number; lattice: Int32Array } {
  const { nodes, lattice } = level;
  const top = [0, 0, 0];
  for (let i = 0; i < nodes * 3; i++) top[i % 3] = Math.max(top[i % 3], lattice[i]);
  const size = top.map((t) => t + 1), blocks = size.map((s) => Math.max(1, Math.round(s / 3)));
  const block = new Int32Array(nodes * 3);
  for (let i = 0; i < nodes; i++) for (let k = 0; k < 3; k++) block[i * 3 + k] = Math.floor((lattice[i * 3 + k] * blocks[k]) / size[k]);

  const parent = new Int32Array(nodes).map((_, i) => i);
  const find = (i: number): number => {
    while (parent[i] !== i) i = parent[i] = parent[parent[i]];
    return i;
  };
  const cols = new Int32Array(level.maxRow), values = new Float64Array(level.maxRow * level.bs * level.bs);
  for (let i = 0; i < nodes; i++) {
    const count = level.row(i, cols, values);
    for (let q = 0; q < count; q++) {
      const j = cols[q];
      if (j >= i || block[i * 3] !== block[j * 3] || block[i * 3 + 1] !== block[j * 3 + 1] || block[i * 3 + 2] !== block[j * 3 + 2]) continue;
      const a = find(i), b = find(j);
      if (a !== b) parent[Math.max(a, b)] = Math.min(a, b);
    }
  }
  const group = new Int32Array(nodes);
  const coarse: number[] = [];
  let count = 0;
  for (let i = 0; i < nodes; i++) {
    const r = find(i); // the lowest node of the group, so it is numbered first
    if (r === i) {
      group[i] = count++;
      coarse.push(block[i * 3], block[i * 3 + 1], block[i * 3 + 2]);
    } else group[i] = group[r];
  }
  return { group, count, lattice: Int32Array.from(coarse) };
}

/** Movement of a node (bs numbers) for each of the 6 rigid motions of its group: bs × 6. */
function rigidMotion(level: Level, i: number, center: Float64Array, g: number, scale: number, out: Float64Array): void {
  const rx = (level.center[i * 3] - center[g * 3]) / scale;
  const ry = (level.center[i * 3 + 1] - center[g * 3 + 1]) / scale;
  const rz = (level.center[i * 3 + 2] - center[g * 3 + 2]) / scale;
  out.fill(0);
  out[0] = out[7] = out[14] = 1;
  // rotation × offset
  out[4] = rz;
  out[5] = -ry;
  out[9] = -rz;
  out[11] = rx;
  out[15] = ry;
  out[16] = -rx;
  if (level.bs === 6) out[21] = out[28] = out[35] = level.scale / scale;
}

/** Builds the transfer to the next level and that level's matrix. */
function coarsen(level: Level): Level {
  const { nodes, bs, inverse } = level;
  const { group, count: groups, lattice } = aggregate(level);
  const center = new Float64Array(groups * 3), members = new Int32Array(groups);
  for (let i = 0; i < nodes; i++) {
    members[group[i]]++;
    for (let k = 0; k < 3; k++) center[group[i] * 3 + k] += level.center[i * 3 + k];
  }
  for (let g = 0; g < groups * 3; g++) center[g] /= members[(g / 3) | 0];
  let spread = 0;
  for (let i = 0; i < nodes; i++) for (let k = 0; k < 3; k++) spread += (level.center[i * 3 + k] - center[group[i] * 3 + k]) ** 2;
  const scale = Math.sqrt(spread / nodes) || 1;

  const nb = bs * bs, np = bs * 6;
  const cols = new Int32Array(level.maxRow), blocks = new Float64Array(level.maxRow * nb);
  const rigid = new Float64Array(np), temp = new Float64Array(np);
  const slotOf = new Int32Array(groups).fill(-1), firstSlots = new Int32Array(Math.max(64, level.maxRow));
  let slots = firstSlots;
  let sums = new Float64Array(slots.length * np);

  // Rigid motions smoothed by one Jacobi step: P = (1 - ω D⁻¹ A) P₀.
  const omega = 4 / (3 * level.lambda);
  const build = new RowBuilder(nodes, np, Math.ceil(nodes * 4.5));
  for (let i = 0; i < nodes; i++) {
    const count = level.row(i, cols, blocks);
    let used = 0;
    for (let q = 0; q < count; q++) {
      const j = cols[q], g = group[j];
      let s = slotOf[g];
      if (s < 0) {
        s = slotOf[g] = used;
        slots[used++] = g;
        sums.fill(0, s * np, (s + 1) * np);
      }
      rigidMotion(level, j, center, g, scale, rigid);
      multiplyAdd(blocks, q * nb, bs, bs, rigid, 0, sums, s * np);
    }
    for (let s = 0; s < used; s++) {
      const g = slots[s];
      slotOf[g] = -1;
      temp.fill(0);
      multiplyAdd(inverse, i * nb, bs, bs, sums, s * np, temp, 0);
      let size = 0;
      for (let k = 0; k < np; k++) {
        temp[k] *= -omega;
        size = Math.max(size, Math.abs(temp[k]));
      }
      if (g === group[i]) {
        rigidMotion(level, i, center, g, scale, rigid);
        for (let k = 0; k < np; k++) temp[k] += rigid[k];
      } else if (size < 1e-10) continue;
      build.push(g, temp);
    }
    build.start[i + 1] = build.count;
  }
  const transfer: BlockRows = build;
  level.transfer = transfer;

  // Coarse matrix PᵀAP, gathered row of A by row of A.
  const place = new Map<number, number>();
  let values = new Float64Array(groups * 27 * 36);
  let entries = 0;
  for (let i = 0; i < nodes; i++) {
    const count = level.row(i, cols, blocks);
    let used = 0;
    for (let q = 0; q < count; q++) {
      const j = cols[q];
      for (let t = transfer.start[j]; t < transfer.start[j + 1]; t++) {
        const g = transfer.cols[t];
        let s = slotOf[g];
        if (s < 0) {
          s = slotOf[g] = used;
          if (used === slots.length) {
            const longer = new Int32Array(slots.length * 2);
            longer.set(slots);
            slots = longer;
          }
          slots[used++] = g;
          if (used * np > sums.length) {
            const bigger = new Float64Array(sums.length * 2);
            bigger.set(sums);
            sums = bigger;
          }
          sums.fill(0, s * np, (s + 1) * np);
        }
        multiplyAdd(blocks, q * nb, bs, bs, transfer.values, t * np, sums, s * np);
      }
    }
    for (let t = transfer.start[i]; t < transfer.start[i + 1]; t++) {
      const g = transfer.cols[t];
      for (let s = 0; s < used; s++) {
        if (slots[s] < g) continue; // symmetric: the lower half is mirrored below
        const key = g * groups + slots[s];
        let e = place.get(key);
        if (e === undefined) {
          e = entries++;
          place.set(key, e);
          if (entries * 36 > values.length) {
            const bigger = new Float64Array(values.length * 2);
            bigger.set(values);
            values = bigger;
          }
        }
        transposeMultiplyAdd(transfer.values, t * np, bs, sums, s * np, values, e * 36);
      }
    }
    for (let s = 0; s < used; s++) slotOf[slots[s]] = -1;
  }

  const start = new Int32Array(groups + 1);
  for (const key of place.keys()) {
    const g = Math.floor(key / groups), h = key % groups;
    start[g + 1]++;
    if (h !== g) start[h + 1]++;
  }
  let maxRow = 1;
  for (let g = 0; g < groups; g++) {
    maxRow = Math.max(maxRow, start[g + 1]);
    start[g + 1] += start[g];
  }
  const next = start.slice();
  const matrix: BlockRows = { start, cols: new Int32Array(start[groups]), values: new Float64Array(start[groups] * 36) };
  for (const [key, e] of place) {
    const g = Math.floor(key / groups), h = key % groups;
    const to = next[g]++;
    matrix.cols[to] = h;
    for (let k = 0; k < 36; k++) matrix.values[to * 36 + k] = values[e * 36 + k];
    if (h === g) continue;
    const mirror = next[h]++;
    matrix.cols[mirror] = g;
    for (let r = 0; r < 6; r++) for (let c = 0; c < 6; c++) matrix.values[mirror * 36 + r * 6 + c] = values[e * 36 + c * 6 + r];
  }
  return finishLevel({
    nodes: groups, bs: 6, lattice, center, scale, maxRow,
    apply: (x, y) => multiplyRows(matrix, groups, x, y),
    row(i, c, b) {
      const from = matrix.start[i], to = matrix.start[i + 1];
      for (let q = from; q < to; q++) c[q - from] = matrix.cols[q];
      b.set(matrix.values.subarray(from * 36, to * 36));
      return to - from;
    },
  });
}

/** out += A · B, A: rows × inner, B: inner × 6. */
function multiplyAdd(a: Float64Array, ao: number, rows: number, inner: number, b: Float64Array | Float32Array, bo: number, out: Float64Array, oo: number): void {
  for (let i = 0; i < rows; i++) {
    const o = oo + i * 6;
    for (let k = 0; k < inner; k++) {
      const v = a[ao + i * inner + k];
      if (v === 0) continue;
      const q = bo + k * 6;
      out[o] += v * b[q];
      out[o + 1] += v * b[q + 1];
      out[o + 2] += v * b[q + 2];
      out[o + 3] += v * b[q + 3];
      out[o + 4] += v * b[q + 4];
      out[o + 5] += v * b[q + 5];
    }
  }
}

/** out += Aᵀ · B, both rows × 6. */
function transposeMultiplyAdd(a: Float64Array | Float32Array, ao: number, rows: number, b: Float64Array, bo: number, out: Float64Array, oo: number): void {
  for (let k = 0; k < rows; k++) {
    const q = bo + k * 6;
    const b0 = b[q], b1 = b[q + 1], b2 = b[q + 2], b3 = b[q + 3], b4 = b[q + 4], b5 = b[q + 5];
    for (let i = 0; i < 6; i++) {
      const v = a[ao + k * 6 + i], o = oo + i * 6;
      out[o] += v * b0;
      out[o + 1] += v * b1;
      out[o + 2] += v * b2;
      out[o + 3] += v * b3;
      out[o + 4] += v * b4;
      out[o + 5] += v * b5;
    }
  }
}

function multiplyRows({ start, cols, values }: BlockRows, rows: number, x: Float64Array, y: Float64Array): void {
  for (let i = 0; i < rows; i++) {
    let y0 = 0, y1 = 0, y2 = 0, y3 = 0, y4 = 0, y5 = 0;
    for (let q = start[i]; q < start[i + 1]; q++) {
      const v = q * 36, j = cols[q] * 6;
      const x0 = x[j], x1 = x[j + 1], x2 = x[j + 2], x3 = x[j + 3], x4 = x[j + 4], x5 = x[j + 5];
      y0 += values[v] * x0 + values[v + 1] * x1 + values[v + 2] * x2 + values[v + 3] * x3 + values[v + 4] * x4 + values[v + 5] * x5;
      y1 += values[v + 6] * x0 + values[v + 7] * x1 + values[v + 8] * x2 + values[v + 9] * x3 + values[v + 10] * x4 + values[v + 11] * x5;
      y2 += values[v + 12] * x0 + values[v + 13] * x1 + values[v + 14] * x2 + values[v + 15] * x3 + values[v + 16] * x4 + values[v + 17] * x5;
      y3 += values[v + 18] * x0 + values[v + 19] * x1 + values[v + 20] * x2 + values[v + 21] * x3 + values[v + 22] * x4 + values[v + 23] * x5;
      y4 += values[v + 24] * x0 + values[v + 25] * x1 + values[v + 26] * x2 + values[v + 27] * x3 + values[v + 28] * x4 + values[v + 29] * x5;
      y5 += values[v + 30] * x0 + values[v + 31] * x1 + values[v + 32] * x2 + values[v + 33] * x3 + values[v + 34] * x4 + values[v + 35] * x5;
    }
    const o = i * 6;
    y[o] = y0;
    y[o + 1] = y1;
    y[o + 2] = y2;
    y[o + 3] = y3;
    y[o + 4] = y4;
    y[o + 5] = y5;
  }
}

/** Dense Cholesky factorisation of the coarsest level. */
class DirectSolver {
  readonly #n: number;
  readonly #l: Float64Array;
  constructor(level: Level) {
    const { nodes, bs } = level, n = nodes * bs;
    const a = new Float64Array(n * n);
    const cols = new Int32Array(level.maxRow), blocks = new Float64Array(level.maxRow * bs * bs);
    for (let i = 0; i < nodes; i++) {
      const count = level.row(i, cols, blocks);
      for (let q = 0; q < count; q++) {
        for (let r = 0; r < bs; r++) for (let c = 0; c < bs; c++) a[(i * bs + r) * n + cols[q] * bs + c] = blocks[q * bs * bs + r * bs + c];
      }
    }
    let top = 0;
    for (let i = 0; i < n; i++) top = Math.max(top, a[i * n + i]);
    for (let j = 0; j < n; j++) {
      // Directions without stiffness (see invertBlock, and parts that are free to slide).
      const own = Math.max(a[j * n + j], top * 1e-12);
      let v = a[j * n + j] + own * 1e-9;
      for (let k = 0; k < j; k++) v -= a[j * n + k] ** 2;
      const pivot = Math.sqrt(Math.max(v, own * 1e-9));
      a[j * n + j] = pivot;
      for (let i = j + 1; i < n; i++) {
        let s = a[i * n + j];
        for (let k = 0; k < j; k++) s -= a[i * n + k] * a[j * n + k];
        a[i * n + j] = s / pivot;
      }
    }
    this.#n = n;
    this.#l = a;
  }
  solve(b: Float64Array, x: Float64Array): void {
    const n = this.#n, l = this.#l;
    for (let i = 0; i < n; i++) {
      let v = b[i];
      for (let k = 0; k < i; k++) v -= l[i * n + k] * x[k];
      x[i] = v / l[i * n + i];
    }
    for (let i = n - 1; i >= 0; i--) {
      const v = (x[i] /= l[i * n + i]);
      for (let k = 0; k < i; k++) x[k] -= l[i * n + k] * v;
    }
  }
}

export class Multigrid {
  readonly #levels: Level[] = [];
  readonly #direct: DirectSolver;

  /** `h`: cell size of the grid. */
  constructor(op: Operator, h: readonly number[]) {
    const { lattice, nodes } = op.cells;
    const slot = new Int32Array(27);
    let level = finishLevel({
      nodes, bs: 3, lattice, maxRow: op.cells.split ? 64 : 27, scale: 1,
      center: Float64Array.from(lattice, (v, i) => v * h[i % 3]),
      apply: (x, y) => op.apply(x, y),
      row: (i, cols, blocks) => op.row(i, cols, blocks, slot),
    });
    this.#levels.push(level);
    while (level.nodes * level.bs > DIRECT_NODES * 6) {
      const next = coarsen(level);
      this.#levels.push(next);
      if (next.nodes > level.nodes * 0.7) break; // many tiny loose groups: no use going on
      level = next;
    }
    this.#direct = new DirectSolver(this.#levels[this.#levels.length - 1]);
  }

  get levelSizes(): number[] {
    return this.#levels.map((l) => l.nodes * l.bs);
  }

  /** z ≈ K⁻¹ r: one V-cycle. */
  apply(r: Float64Array, z: Float64Array): void {
    this.#levels[0].b.set(r);
    this.#cycle(0);
    z.set(this.#levels[0].x);
  }

  #cycle(at: number): void {
    const level = this.#levels[at];
    if (at === this.#levels.length - 1) {
      this.#direct.solve(level.b, level.x);
      return;
    }
    const next = this.#levels[at + 1];
    const { transfer, nodes, bs, x, b, r, t } = level;
    smooth(level, true);
    level.apply(x, t);
    for (let i = 0; i < r.length; i++) r[i] = b[i] - t[i];
    const { start, cols, values } = transfer!;
    const nb = next.b, nx = next.x;
    nb.fill(0);
    for (let i = 0; i < nodes; i++) {
      for (let q = start[i]; q < start[i + 1]; q++) {
        const g = cols[q] * 6;
        for (let k = 0, v = q * bs * 6; k < bs; k++, v += 6) {
          const f = r[i * bs + k];
          nb[g] += values[v] * f;
          nb[g + 1] += values[v + 1] * f;
          nb[g + 2] += values[v + 2] * f;
          nb[g + 3] += values[v + 3] * f;
          nb[g + 4] += values[v + 4] * f;
          nb[g + 5] += values[v + 5] * f;
        }
      }
    }
    this.#cycle(at + 1);
    for (let i = 0; i < nodes; i++) {
      for (let q = start[i]; q < start[i + 1]; q++) {
        const g = cols[q] * 6;
        const a0 = nx[g], a1 = nx[g + 1], a2 = nx[g + 2], a3 = nx[g + 3], a4 = nx[g + 4], a5 = nx[g + 5];
        for (let k = 0, v = q * bs * 6; k < bs; k++, v += 6) {
          x[i * bs + k] += values[v] * a0 + values[v + 1] * a1 + values[v + 2] * a2 + values[v + 3] * a3 + values[v + 4] * a4 + values[v + 5] * a5;
        }
      }
    }
    smooth(level, false);
  }
}

/** Chebyshev smoothing: like damped Jacobi, but its steps are tuned to the upper part of the spectrum. */
function smooth(level: Level, fromZero: boolean): void {
  const { x, b, r, d, t, lambda } = level;
  const n = x.length;
  const top = lambda, bottom = lambda / SMOOTH_RANGE;
  const theta = (top + bottom) / 2, delta = (top - bottom) / 2, sigma = theta / delta;
  if (fromZero) {
    x.fill(0);
    r.set(b);
  } else {
    level.apply(x, t);
    for (let i = 0; i < n; i++) r[i] = b[i] - t[i];
  }
  let rho = 1 / sigma;
  applyInverse(level, r, t);
  for (let i = 0; i < n; i++) {
    d[i] = t[i] / theta;
    x[i] += d[i];
  }
  for (let k = 1; k < SMOOTH_STEPS; k++) {
    level.apply(d, t);
    for (let i = 0; i < n; i++) r[i] -= t[i];
    applyInverse(level, r, t);
    const next = 1 / (2 * sigma - rho), f = next * rho, g = (2 * next) / delta;
    for (let i = 0; i < n; i++) {
      d[i] = f * d[i] + g * t[i];
      x[i] += d[i];
    }
    rho = next;
  }
}
