/**
 * The force simulator: linear elastic stress analysis of a printed part on a
 * grid of cells. Everything it needs comes in as data; solve.ts looks up the
 * material and the selected faces.
 *
 * mesh → cells (voxelize) → supports and loads at points on the surface →
 * K u = f by conjugate gradients with multigrid → stress at the grid nodes →
 * values on a refined copy of the model's surface.
 */

import { UserError } from "../errors.js";
import type { Mesh } from "../geometry/mesh.js";
import type { FaceRegion, Material, PrintSettings, SagPoint, Spot, StressResult, Support, Vec3 } from "../lab/types.js";
import { cellDensity, voxelize, type VoxelModel } from "../lab/voxelize.js";
import { distanceToSegment, innerCorners, refineSurface } from "./display-mesh.js";
import { brickElement, CutElement, elasticity } from "./element.js";
import { Multigrid } from "./multigrid.js";
import { Operator, PACKED, type CellSet, type Springs } from "./operator.js";
import { nodalStress } from "./recover.js";
import { eigenSymmetric, rigidAt, RIGID_MOTIONS, solveSmall, type RigidMotion } from "./rigid.js";

export interface StressModel {
  material: Material;
  print: PrintSettings;
  /** Stiffness of the infill relative to solid plastic, 0 to 1. */
  infillStiffness: number;
  supports: { region: FaceRegion; kind: Support["kind"] }[];
  loads: { region: FaceRegion; force: Vec3 }[];
  ownWeight: boolean;
  temperature: number;
  /** Roughly how many cells to use. */
  maxCells: number;
}

const GRAVITY = 9.80665;
/** Emptier cells are left out: they add next to no stiffness and spoil convergence. */
const MIN_FILL = 0.02;
const MIN_SCALE = 1e-3;
/**
 * Support springs, relative to a layer of solid plastic one cell thick. The error
 * is like making the part 1/50 of a cell longer at the support.
 */
const SPRING_FACTOR = 50;
/** Softer where the part only rests: real tables give way more than this, and contact settles much faster. */
const RESTING_FACTOR = 2;
const TOLERANCE = 1e-7;
/** Good enough to see where a resting support lifts off; the exact answer follows once that has settled. */
const ROUGH_TOLERANCE = 1e-4;
/** Share of the contact points that may let go before the preconditioner is worth rebuilding. */
const REBUILD_SHARE = 0.1;
const CONTACT_GUESS_CELLS = 400;
/** Contact is settled when the springs that pull instead of push carry less than this share of the force. */
const CONTACT_TOLERANCE = 1e-2;
const MAX_ITERATIONS = 1500;
const MAX_CONTACT_ROUNDS = 40;

/** Unloaded parts would give infinity, which JSON turns into null. */
const MAX_SAFETY = 1000;
/** Distance kept from supports and inner corners for `safetyElsewhere`: a share of the wall thickness, at least this many cells. */
const AWAY_THICKNESS = 0.5;
const AWAY_CELLS = 1.6;

const SAG_HOURS = [0, 24, 7 * 24, 30 * 24, 365 * 24, 5 * 365 * 24];

/** Points spread over a region, each standing for a bit of its area. */
interface Samples {
  count: number;
  points: Float64Array;
  areas: Float64Array;
  normals: Float64Array;
}

/**
 * Cuts the region's triangles down to about `spacing` and takes their centres.
 * Their total area and centre equal the region's exactly, whatever the grid.
 */
function sampleRegion(region: FaceRegion, spacing: number): Samples {
  const points: number[] = [], areas: number[] = [], normals: number[] = [];
  const cut = (limit: number) => {
    points.length = areas.length = normals.length = 0;
    for (let t = 0; t < region.positions.length; t += 9) {
      const stack: number[][] = [region.positions.slice(t, t + 9)];
      while (stack.length) {
        const q = stack.pop()!;
        const side = (i: number, j: number) => Math.hypot(q[i] - q[j], q[i + 1] - q[j + 1], q[i + 2] - q[j + 2]);
        const sides = [side(0, 3), side(3, 6), side(6, 0)];
        const longest = sides.indexOf(Math.max(...sides));
        if (sides[longest] > limit) {
          const a = longest * 3, b = ((longest + 1) % 3) * 3, c = ((longest + 2) % 3) * 3;
          const m = [0, 1, 2].map((k) => (q[a + k] + q[b + k]) / 2);
          const at = (i: number) => [q[i], q[i + 1], q[i + 2]];
          stack.push([...at(a), ...m, ...at(c)], [...m, ...at(b), ...at(c)]);
          continue;
        }
        const ux = q[3] - q[0], uy = q[4] - q[1], uz = q[5] - q[2], vx = q[6] - q[0], vy = q[7] - q[1], vz = q[8] - q[2];
        const n = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
        const length = Math.hypot(n[0], n[1], n[2]);
        if (length === 0) continue;
        points.push((q[0] + q[3] + q[6]) / 3, (q[1] + q[4] + q[7]) / 3, (q[2] + q[5] + q[8]) / 3);
        areas.push(length / 2);
        normals.push(n[0] / length, n[1] / length, n[2] / length);
      }
    }
  };
  // Small patches still need enough points to resist turning.
  for (let limit = spacing, i = 0; i < 12; limit /= 2, i++) {
    cut(limit);
    if (areas.length >= 16 || areas.length === 0) break;
  }
  return { count: areas.length, points: Float64Array.from(points), areas: Float64Array.from(areas), normals: Float64Array.from(normals) };
}

/** Cells of the voxel grid that the solver uses, and where points lie in them. */
class Grid {
  readonly voxels: VoxelModel;
  readonly cells: CellSet;
  /** Grid cell → number in `cells`; -1 = empty, -2 = left out because nothing holds it. */
  readonly index: Int32Array;
  /** Part (group of cells joined face to face) of each cell in `cells`. */
  readonly part: Int32Array;
  /** Grid cell of each cell in `cells`. */
  readonly source: Int32Array;

  constructor(voxels: VoxelModel, scale: Float32Array, part: Int32Array, keep: (part: number) => boolean, opened: Opened) {
    this.voxels = voxels;
    const [nx, ny, nz] = voxels.n;
    const total = nx * ny * nz;
    this.index = new Int32Array(total).fill(-1);
    const source: number[] = [];
    for (let c = 0; c < total; c++) {
      if (part[c] < 0) continue;
      if (keep(part[c])) this.index[c] = source.push(c) - 1;
      else this.index[c] = -2;
    }
    const count = source.length;
    const nodeOf = new Int32Array((nx + 1) * (ny + 1) * (nz + 1)).fill(-1);
    const corners = new Int32Array(count * 8), values = new Float64Array(count);
    this.source = Int32Array.from(source);
    this.part = new Int32Array(count);
    for (let e = 0; e < count; e++) {
      const c = source[e];
      const x = c % nx, y = Math.floor(c / nx) % ny, z = Math.floor(c / (nx * ny));
      values[e] = scale[c];
      this.part[e] = part[c];
      for (let a = 0; a < 8; a++) {
        const g = x + (a & 1) + (nx + 1) * (y + ((a >> 1) & 1) + (ny + 1) * (z + (a >> 2)));
        nodeOf[g] = 0;
        corners[e * 8 + a] = g;
      }
    }
    // Number the nodes in grid order, which keeps neighbours close in memory.
    let nodes = 0;
    for (let g = 0; g < nodeOf.length; g++) if (nodeOf[g] === 0) nodeOf[g] = nodes++;
    const lattice = new Int32Array(nodes * 3);
    for (let g = 0; g < nodeOf.length; g++) {
      const i = nodeOf[g];
      if (i < 0) continue;
      lattice[i * 3] = g % (nx + 1);
      lattice[i * 3 + 1] = Math.floor(g / (nx + 1)) % (ny + 1);
      lattice[i * 3 + 2] = Math.floor(g / ((nx + 1) * (ny + 1)));
    }
    const copies = this.splitNodes(corners, opened);
    for (let q = 0; q < corners.length; q++) corners[q] = nodeOf[corners[q]];
    // Further nodes in the same places, for cells that must not share the first one.
    const more: number[] = [];
    for (const [at, own] of copies) {
      const ids = new Map<number, number>([[0, corners[at[0]]]]);
      at.forEach((q, i) => {
        let id = ids.get(own[i]);
        if (id === undefined) {
          id = nodes + more.length;
          ids.set(own[i], id);
          more.push(corners[at[0]]);
        }
        corners[q] = id;
      });
    }
    const allNodes = nodes + more.length;
    const everyLattice = new Int32Array(allNodes * 3), everyAround = new Int32Array(allNodes * 8).fill(-1);
    everyLattice.set(lattice);
    more.forEach((first, i) => everyLattice.set(lattice.subarray(first * 3, first * 3 + 3), (nodes + i) * 3));
    for (let q = 0; q < corners.length; q++) everyAround[corners[q] * 8 + (q & 7)] = q >> 3;
    this.cells = { count, nodes: allNodes, corners, scale: values, lattice: everyLattice, around: everyAround, split: more.length > 0, own: new Int32Array(count).fill(-1), matrices: new Float64Array(0) };
  }

  /**
   * Cells share the nodes where they meet, which joins them. That is wrong for the two
   * sides of a gap and for pieces that only touch along an edge. Returns the places
   * concerned: which entries of `corners` are there, and a group number for each.
   */
  private splitNodes(corners: Int32Array, { faces, cells }: Opened): [number[], number[]][] {
    const [nx, ny] = this.voxels.n;
    const row = nx + 1, layer = row * (this.voxels.n[1] + 1);
    const first = new Map<number, number>(), special = new Set<number>();
    if (new Set(this.part).size > 1) {
      for (let q = 0; q < corners.length; q++) {
        const part = this.part[q >> 3], known = first.get(corners[q]);
        if (known === undefined) first.set(corners[q], part);
        else if (known !== part) special.add(corners[q]);
      }
    }
    const gaps = new Set<number>();
    for (const key of faces) {
      // The four corners of the face between the two cells.
      const c = Math.floor(key / 3), axis = key % 3;
      const g = (c % nx) + row * (Math.floor(c / nx) % ny) + layer * Math.floor(c / (nx * ny)) + [1, row, layer][axis];
      const [u, v] = [[row, layer], [1, layer], [1, row]][axis];
      for (const at of [g, g + u, g + v, g + u + v]) gaps.add(at);
    }
    for (const c of cells) {
      // Along a slanted gap, cells on opposite sides meet at the corners of the ones left out.
      const g = (c % nx) + row * (Math.floor(c / nx) % ny) + layer * Math.floor(c / (nx * ny));
      for (let a = 0; a < 8; a++) gaps.add(g + (a & 1) + row * ((a >> 1) & 1) + layer * (a >> 2));
    }
    if (gaps.size === 0 && special.size === 0) return [];
    const here = new Map<number, number[]>();
    for (let q = 0; q < corners.length; q++) {
      if (!special.has(corners[q]) && !gaps.has(corners[q])) continue;
      const list = here.get(corners[q]);
      if (list) list.push(q);
      else here.set(corners[q], [q]);
    }
    const result: [number[], number[]][] = [];
    const strides = [1, nx, nx * ny];
    for (const [g, at] of here) {
      const group = at.map((_, i) => i);
      const find = (i: number): number => (group[i] === i ? i : (group[i] = find(group[i])));
      for (let i = 0; i < at.length; i++) {
        for (let j = i + 1; j < at.length; j++) {
          const a = this.source[at[i] >> 3], b = this.source[at[j] >> 3];
          if (this.part[at[i] >> 3] !== this.part[at[j] >> 3]) continue;
          // Next to a gap only cells that meet face to face, on the same side, hold together.
          if (gaps.has(g)) {
            const axis = strides.lastIndexOf(Math.abs(a - b)); // the last: an axis with one cell has the stride of the next
            const sameFace = [1, 2, 4].includes((at[i] & 7) ^ (at[j] & 7));
            if (axis < 0 || !sameFace || faces.has(pairKey(Math.min(a, b), axis))) continue;
          }
          group[find(j)] = find(i);
        }
      }
      const roots = [...new Set(at.map((_, i) => find(i)))];
      if (roots.length > 1) result.push([at, at.map((_, i) => roots.indexOf(find(i)))]);
    }
    return result;
  }

  /** Works out the matrices of the cells that the surface cuts through. */
  addCutCells(cut: CutElement): void {
    const { index, weights } = this.voxels.cuts!;
    const { own, count, scale } = this.cells;
    let cuts = 0;
    for (let e = 0; e < count; e++) if (index[this.source[e]] >= 0) own[e] = cuts++;
    this.cells.matrices = new Float64Array(cuts * PACKED);
    for (let e = 0; e < count; e++) if (own[e] >= 0) cut.stiffness(weights, index[this.source[e]] * 27, scale[e], this.cells.matrices, own[e] * PACKED);
  }

  /**
   * The cell a surface point belongs to: the one it lies in, nudged inwards along
   * `normal`, or else the nearest one in use. -1 when there is none within reach,
   * -2 when the point is on a piece that was left out. Next to gaps, `facing` (which way
   * the surface looks there) keeps it from picking a cell on the other side.
   */
  locate(p: ArrayLike<number>, offset: number, normal?: ArrayLike<number>, facing = normal): number {
    const { n, h, origin, fill } = this.voxels;
    const t = [0, 1, 2].map((k) => (p[offset + k] - origin[k]) / h[k] - (normal ? normal[offset + k] * 0.01 : 0));
    const cell = t.map((v, k) => Math.min(n[k] - 1, Math.max(0, Math.floor(v))));
    let best = -1, bestCost = Infinity, dropped = false;
    for (let reach = 0; reach <= 2; reach++) {
      if (reach === 0 && !normal) continue; // on a cell boundary any of the cells may be the full one
      for (let z = Math.max(0, cell[2] - reach); z <= Math.min(n[2] - 1, cell[2] + reach); z++) {
        for (let y = Math.max(0, cell[1] - reach); y <= Math.min(n[1] - 1, cell[1] + reach); y++) {
          for (let x = Math.max(0, cell[0] - reach); x <= Math.min(n[0] - 1, cell[0] + reach); x++) {
            const c = x + n[0] * (y + n[1] * z);
            const e = this.index[c];
            if (e === -1) continue;
            const dx = Math.max(x - t[0], t[0] - x - 1, 0), dy = Math.max(y - t[1], t[1] - y - 1, 0), dz = Math.max(z - t[2], t[2] - z - 1, 0);
            const far = Math.sqrt(dx * dx + dy * dy + dz * dz);
            let cost = (far < 1e-3 ? 0 : far) - fill[c] * 0.01;
            const within = [x, y, z].every((v, k) => t[k] > v + 1e-3 && t[k] < v + 1 - 1e-3);
            if (this.cells.split && facing && !within) {
              const ahead = (x + 0.5 - t[0]) * h[0] * facing[offset] + (y + 0.5 - t[1]) * h[1] * facing[offset + 1] + (z + 0.5 - t[2]) * h[2] * facing[offset + 2];
              if (ahead > 0.3 * Math.min(...h)) cost += 2;
            }
            if (cost >= bestCost) continue;
            bestCost = cost;
            best = e;
            dropped = e === -2;
          }
        }
      }
      if (best >= 0 || dropped) break;
    }
    return dropped ? -2 : best;
  }

  /**
   * Weights of the 8 corners of cell `e` for a point. A point outside the cell gets
   * weights beyond 0 … 1, which keeps the position of a force exact; `clamp` avoids that.
   */
  weights(e: number, p: ArrayLike<number>, offset: number, out: Float64Array, at: number, clamp = false): void {
    const { n, h, origin } = this.voxels;
    const c = this.source[e];
    let x = (p[offset] - origin[0]) / h[0] - (c % n[0]);
    let y = (p[offset + 1] - origin[1]) / h[1] - (Math.floor(c / n[0]) % n[1]);
    let z = (p[offset + 2] - origin[2]) / h[2] - Math.floor(c / (n[0] * n[1]));
    if (clamp) {
      x = Math.min(1, Math.max(0, x));
      y = Math.min(1, Math.max(0, y));
      z = Math.min(1, Math.max(0, z));
    }
    for (let a = 0; a < 8; a++) out[at + a] = (a & 1 ? x : 1 - x) * (a & 2 ? y : 1 - y) * (a & 4 ? z : 1 - z);
  }

  nodePosition(i: number): Vec3 {
    const { h, origin } = this.voxels, { lattice } = this.cells;
    return [origin[0] + lattice[i * 3] * h[0], origin[1] + lattice[i * 3 + 1] * h[1], origin[2] + lattice[i * 3 + 2] * h[2]];
  }
}

/** Where narrow gaps were opened. */
export interface Opened {
  /** Faces between neighbouring cells on either side of a gap, see {@link pairKey}. */
  faces: Set<number>;
  /** Cells left out because the gap runs through them. */
  cells: Set<number>;
}

/** Names the face between a grid cell and the next one along an axis. */
const pairKey = (cell: number, axis: number): number => cell * 3 + axis;

/** This many steps from cell to cell around a gap still count as its bottom: then it is a groove, not a slit. */
const GROOVE_STEPS = 12;
const MAX_GAP_CHECKS = 1500;
/** Checks on top of those, for the rows of a gap that start between two samples. */
const MAX_EXTRA_GAP_CHECKS = 6000;
const AROUND = [-1, 0, 1].flatMap((x) => [-1, 0, 1].flatMap((y) => [-1, 0, 1].map((z) => [x, y, z]))).filter((d) => d.some((v) => v !== 0));

/**
 * Keeps the two sides of narrow gaps apart. Grooves, such as engraved text, stay as they
 * are: around their bottom the sides hold together anyway. Where the plastic does not
 * connect them within a few cells, the gap is opened: cells that have it inside are left
 * out, and neighbours on either side are kept apart. Returns the smallest gap opened.
 * Exported for the tests, which need gaps with more places than a quick solve has.
 */
export function openGaps({ n, gaps }: Pick<VoxelModel, "n" | "gaps">, usable: (cell: number) => boolean, opened: Opened): number | undefined {
  const count = gaps.width.length;
  if (count === 0) return undefined;
  const [nx, ny] = n, strides = [1, nx, nx * ny];
  const { below, above, within, width, clear } = gaps;
  /** The axis a gap lies across. Where the grid is one cell thick, two axes have the same stride: the gap is across the second. */
  const axisOf = (i: number) => strides.lastIndexOf((above[i] - below[i]) / (within[i] >= 0 ? 2 : 1));
  const blocked = new Set<number>(), apart = new Set<number>();
  for (let i = 0; i < count; i++) {
    if (within[i] >= 0) blocked.add(within[i]);
    else apart.add(pairKey(below[i], axisOf(i)));
  }
  const connected = (from: number, to: number): boolean => {
    const seen = new Set([from]);
    let edge = [from];
    for (let step = 0; step < GROOVE_STEPS && edge.length > 0; step++) {
      const next: number[] = [];
      for (const c of edge) {
        const at = [c % nx, Math.floor(c / nx) % ny, Math.floor(c / (nx * ny))];
        for (let axis = 0; axis < 3; axis++) {
          for (const way of [-1, 1]) {
            if (at[axis] + way < 0 || at[axis] + way >= n[axis]) continue;
            const d = c + way * strides[axis];
            if (seen.has(d) || blocked.has(d) || !usable(d) || apart.has(pairKey(Math.min(c, d), axis))) continue;
            if (d === to) return true;
            seen.add(d);
            next.push(d);
          }
        }
      }
      edge = next;
    }
    return false;
  };
  const sure: number[] = [], unsure: number[] = [];
  for (let i = 0; i < count; i++) (clear[i] && usable(below[i]) && usable(above[i]) ? sure : unsure).push(i);
  const position = (c: number) => [c % nx, Math.floor(c / nx) % ny, Math.floor(c / (nx * ny))];

  // Neighbouring places have the same answer, so a sample does for large gaps: every so many places are
  // checked, in grid order, and a place that is not takes the answer of the one before it in its row: the
  // same gap one cell back, with unbroken plastic on both sides. That keeps an answer within its gap and
  // its neighbourhood. In grid order alone, the place after the hinged end of a lid is its free end one
  // row on, and the place after a groove can be the slit beside it.
  const every = Math.ceil(sure.length / MAX_GAP_CHECKS);
  const before = new Int32Array(sure.length).fill(-1);
  if (every > 1) {
    /** As voxelize() numbers the places: the same gap one cell further is 6 · stride away. */
    const place = (i: number) => (within[i] >= 0 ? within[i] * 6 + 1 : below[i] * 6) + 2 * axisOf(i);
    const known = new Map(sure.map((i, k) => [place(i), k]));
    const joined = (c: number, axis: number) => !blocked.has(c) && !blocked.has(c + strides[axis]) && !apart.has(pairKey(c, axis));
    sure.forEach((i, k) => {
      const row = axisOf(i) === 0 ? 1 : 0; // rows run along the first axis that the gap lies in
      if (position(within[i] >= 0 ? within[i] : below[i])[row] + 1 >= n[row]) return;
      const next = known.get(place(i) + 6 * strides[row]);
      if (next !== undefined && next > k && joined(below[i], row) && joined(above[i], row)) before[next] = k;
    });
  }
  // A row that starts between two samples has nothing to go by and gets a check of its own, as far as the
  // extra ones go. Beyond that it does as the place before it in grid order, whichever gap that was in.
  const answer = new Uint8Array(sure.length), since = new Int32Array(sure.length);
  const openAt = new Set<number>();
  let narrowest: number | undefined;
  let extra = MAX_EXTRA_GAP_CHECKS;
  const separate = (i: number) => {
    openAt.add(within[i] >= 0 ? within[i] : below[i]);
    if (within[i] >= 0) opened.cells.add(within[i]);
    else opened.faces.add(pairKey(below[i], axisOf(i)));
  };
  sure.forEach((i, k) => {
    const b = before[k], near = b >= 0 && since[b] + 1 < every;
    if (k % every === 0 || (!near && extra-- > 0)) {
      answer[k] = connected(below[i], above[i]) ? 0 : 1;
    } else if (near) {
      answer[k] = answer[b];
      since[k] = since[b] + 1;
    } else {
      answer[k] = k > 0 ? answer[k - 1] : 0;
      since[k] = every; // not an answer to pass on
    }
    if (!answer[k]) return;
    separate(i);
    narrowest = Math.min(narrowest ?? Infinity, width[i]);
  });
  // At the rim of the part and along slanted gaps there is too little to go by: do as the places next to it.
  for (let round = 0; round < 3 && openAt.size > 0; round++) {
    for (const i of unsure) {
      const c = within[i] >= 0 ? within[i] : below[i], at = position(c);
      const next = ([x, y, z]: number[]) => [x, y, z].every((d, k) => at[k] + d >= 0 && at[k] + d < n[k]) && openAt.has(c + x + nx * (y + ny * z));
      if (openAt.has(c) || AROUND.some(next)) separate(i);
    }
  }
  return narrowest;
}

/** Numbers the groups of cells that touch face to face, except across a gap. */
function findParts(voxels: VoxelModel, scale: Float32Array, { faces }: Opened): { part: Int32Array; count: number } {
  const [nx, ny, nz] = voxels.n;
  const part = new Int32Array(nx * ny * nz).fill(-1);
  const stack: number[] = [];
  let count = 0;
  for (let first = 0; first < part.length; first++) {
    if (part[first] >= 0 || voxels.fill[first] < MIN_FILL || scale[first] < MIN_SCALE) continue;
    part[first] = count;
    stack.push(first);
    while (stack.length) {
      const c = stack.pop()!;
      const x = c % nx, y = Math.floor(c / nx) % ny, z = Math.floor(c / (nx * ny));
      const visit = (inside: boolean, d: number, axis: number) => {
        if (!inside || faces.has(pairKey(Math.min(c, d), axis)) || part[d] >= 0 || voxels.fill[d] < MIN_FILL || scale[d] < MIN_SCALE) return;
        part[d] = count;
        stack.push(d);
      };
      visit(x > 0, c - 1, 0);
      visit(x < nx - 1, c + 1, 0);
      visit(y > 0, c - nx, 1);
      visit(y < ny - 1, c + nx, 1);
      visit(z > 0, c - nx * ny, 2);
      visit(z < nz - 1, c + nx * ny, 2);
    }
    count++;
  }
  return { part, count };
}

/** Motions a part can still make, and the friction that balances the load along them. */
interface FreeMotions {
  /** The load minus that friction: what the springs and the plastic have to carry. */
  load: Float64Array;
  /** Friction force of each spring point, 3 numbers each, N. */
  friction: Float64Array;
  /** The free motions as movements of all grid nodes, orthonormal. The solver keeps them out of its search. */
  drift: Float64Array[];
  /** Moves `u` so that the resting surfaces do not drift on average. */
  settle(u: Float64Array): void;
}

function formatForce(n: number): string {
  return `${n >= 100 ? n.toFixed(0) : n >= 1 ? n.toFixed(1) : n.toPrecision(2)} N`;
}

/** The part, its loads and its supports on one grid. */
interface Setup {
  voxels: VoxelModel;
  grid: Grid;
  op: Operator;
  cut: CutElement;
  springs: SupportSprings;
  load: Float64Array;
  applied: Vec3;
  /** Sum of the sizes of all loads, N; what forces are compared with. */
  loadSize: number;
  /** kg */
  weight: number;
  supportPoints: Samples[];
  loadPoints: Samples[];
  warnings: string[];
}

function setUp(mesh: Mesh, model: StressModel, maxCells: number): Setup {
  const { material, print } = model;

  // -- Cells ------------------------------------------------------------------
  const voxels = voxelize(mesh, print, { maxCells, cuts: true });
  const total = voxels.fill.length;
  const scale = new Float32Array(total);
  let weight = 0;
  const volume = voxels.h[0] * voxels.h[1] * voxels.h[2];
  for (let c = 0; c < total; c++) {
    if (voxels.fill[c] === 0) continue;
    scale[c] = voxels.shell[c] + (1 - voxels.shell[c]) * model.infillStiffness;
    weight += voxels.fill[c] * volume * cellDensity(voxels.shell[c], material, print);
  }
  const opened: Opened = { faces: new Set(), cells: new Set() };
  const usable = (c: number) => voxels.fill[c] >= MIN_FILL && scale[c] >= MIN_SCALE;
  const gap = openGaps(voxels, usable, opened);
  for (const c of opened.cells) scale[c] = 0;
  const { part, count: parts } = findParts(voxels, scale, opened);
  if (parts === 0) throw new UserError("The model has no solid parts to calculate. Check that it is a closed 3D shape.");
  const everything = new Grid(voxels, scale, part, () => true, opened);

  // Only pieces with a support can carry anything.
  const spacing = Math.min(...voxels.h);
  const supportPoints = model.supports.map((s) => sampleRegion(s.region, spacing));
  const held = new Set<number>();
  for (const s of supportPoints) {
    for (let i = 0; i < s.count; i++) {
      const e = everything.locate(s.points, i * 3, s.normals);
      if (e >= 0) held.add(everything.part[e]);
    }
  }
  if (held.size === 0) throw new UserError("None of the supports touch the part.");
  const grid = held.size === parts ? everything : new Grid(voxels, scale, part, (p) => held.has(p), opened);
  const { cells } = grid;
  const warnings: string[] = [];
  if (gap !== undefined) {
    warnings.push(
      `Gaps from ${gap.toFixed(gap < 1 ? 2 : 1)} mm are narrower than the cells (${Math.max(...voxels.h).toFixed(1)} mm) and are treated as open. In reality their sides can touch and support each other, and very narrow ones can fuse while printing.`,
    );
  }
  if (grid !== everything) {
    let lost = 0;
    let all = 0;
    for (let e = 0; e < everything.cells.count; e++) {
      const filled = voxels.fill[everything.source[e]];
      all += filled;
      if (!held.has(everything.part[e])) lost += filled;
    }
    const share = lost / all;
    if (share > 0.001) {
      warnings.push(
        `${(share * 100).toFixed(share < 0.1 ? 1 : 0)}% of the model is not connected to anything that is supported, and was left out. If those pieces should be attached, make them overlap in the model; otherwise give each piece its own support.`,
      );
    }
  }

  // -- Loads ------------------------------------------------------------------
  const load = new Float64Array(cells.nodes * 3);
  const applied: Vec3 = [0, 0, 0];
  let loadSize = 0;
  const w8 = new Float64Array(8);
  const loadPoints: Samples[] = [];
  for (const { region, force } of model.loads) {
    const s = sampleRegion(region, spacing);
    loadPoints.push(s);
    const area = s.areas.reduce((sum, a) => sum + a, 0);
    for (let i = 0; i < s.count; i++) {
      const e = grid.locate(s.points, i * 3, s.normals);
      if (e === -2) throw new UserError("A load pushes on a piece that is not connected to any support. Connect the pieces in the model, or support that piece too.");
      if (e < 0) {
        // Solid in the model, but nothing in the print: a face without top or bottom layers, and no infill behind it.
        const at = [0, 1, 2].map((k) => Math.min(voxels.n[k] - 1, Math.max(0, Math.floor((s.points[i * 3 + k] - voxels.origin[k]) / voxels.h[k] - s.normals[i * 3 + k] * 0.01))));
        const c = at[0] + voxels.n[0] * (at[1] + voxels.n[1] * at[2]);
        if (voxels.fill[c] >= MIN_FILL && scale[c] < MIN_SCALE && !opened.cells.has(c)) {
          throw new UserError(
            `A load is on a face that the print leaves open: with ${print.topBottomLayers} top/bottom layers and ${print.infill}% infill there is no plastic behind it. Print it with top and bottom layers or with infill, or put the load on a wall.`,
          );
        }
        throw new UserError("A load is on a detail too thin for this grid. Use a higher quality setting.");
      }
      grid.weights(e, s.points, i * 3, w8, 0);
      for (let a = 0; a < 8; a++) {
        const node = cells.corners[e * 8 + a] * 3, f = (w8[a] * s.areas[i]) / area;
        for (let k = 0; k < 3; k++) load[node + k] += f * force[k];
      }
    }
    for (let k = 0; k < 3; k++) applied[k] += force[k];
    loadSize += Math.hypot(...force);
  }
  if (model.ownWeight) {
    for (let e = 0; e < cells.count; e++) {
      const c = grid.source[e];
      const f = voxels.fill[c] * volume * cellDensity(voxels.shell[c], material, print) * GRAVITY;
      applied[2] -= f;
      loadSize += f;
      for (let a = 0; a < 8; a++) load[cells.corners[e * 8 + a] * 3 + 2] -= f / 8;
    }
  }
  if (loadSize === 0) throw new UserError("There is nothing to calculate: every load is zero.");

  // -- Supports ---------------------------------------------------------------
  const layer = Math.max(material.modulus, material.modulusAcross) / Math.min(...voxels.h);
  const springs = buildSprings(grid, model, supportPoints, layer);
  const d = elasticity(material, print.up), element = brickElement(voxels.h, d), cut = new CutElement(voxels.h, d, element);
  grid.addCutCells(cut);
  const op = new Operator(cells, springs, element);
  return { voxels, grid, op, cut, springs, load, applied, loadSize, weight, supportPoints, loadPoints, warnings };
}

interface Equilibrium {
  /** Movement of the grid nodes, mm. */
  u: Float64Array;
  /** Friction at each spring point, N. */
  friction: Float64Array;
  iterations: number;
  residual: number;
  contactSettled: boolean;
}

/**
 * Solves for the movement, repeating while resting supports let go or touch down.
 * `rough` stops once the contact area is known.
 */
function equilibrium({ voxels, grid, op, springs, load }: Setup, resting: boolean, rough: boolean, progress: (share: number) => void): Equilibrium {
  const { n, h, origin } = voxels;
  const size = Math.hypot(n[0] * h[0], n[1] * h[1], n[2] * h[2]) / 4;
  const center: Vec3 = [origin[0] + (n[0] * h[0]) / 2, origin[1] + (n[1] * h[1]) / 2, origin[2] + (n[2] * h[2]) / 2];
  const u = new Float64Array(load.length);
  let multigrid: Multigrid | undefined;
  /** Springs the preconditioner was built with. */
  let known: Uint8Array = new Uint8Array(0);
  let expected = 0;
  let iterations = 0, done = 0;
  let settled = !resting;
  for (let round = 0; ; round++) {
    const free = findFreeMotions(grid, springs, load, center, size, round);
    // One that expects a spring which has let go is slower. One that does not know about
    // a spring that has caught would push the solution the wrong way, so that is never reused.
    let gone = 0, caught = false;
    for (let s = 0; s < known.length; s++) {
      if (known[s] && !springs.active[s]) gone++;
      else if (!known[s] && springs.active[s]) caught = true;
    }
    const last = settled && !rough; // the long, exact solve deserves a preconditioner made for it
    if (!multigrid || caught || gone > (last ? 0 : expected + REBUILD_SHARE * springs.count)) {
      known = last ? springs.active : withNeighbours(springs, grid.cells.nodes);
      multigrid = undefined; // free its memory before building the next one
      multigrid = new Multigrid(new Operator(grid.cells, { ...springs, active: known }, op.element), h);
      expected = 0;
      for (let s = 0; s < springs.count; s++) if (known[s] && !springs.active[s]) expected++;
    }
    // Contact takes an unknown number of rounds: each gets half of what is left.
    const from = done, span = settled ? 1 - done : (1 - done) / 2;
    const run = conjugateGradients(op, multigrid, free.load, free.drift, u, settled ? TOLERANCE : ROUGH_TOLERANCE, (share) => progress(from + share * span));
    done = from + span;
    iterations += run.iterations;
    free.settle(u);
    const result = { u, friction: free.friction, iterations, residual: run.residual, contactSettled: true };
    if (!resting) return result;
    const contact = checkContact(springs, u);
    if (contact.wrong < CONTACT_TOLERANCE && (settled || rough)) return result;
    if (round + 1 >= MAX_CONTACT_ROUNDS) return { ...result, contactSettled: false };
    springs.active = contact.active;
    settled ||= contact.wrong < CONTACT_TOLERANCE;
  }
}

/**
 * Where resting supports touch, found on a much coarser grid (and there on a still
 * coarser one). Contact can peel off strip by strip, taking dozens of rounds; this
 * way they happen on a few hundred cells, and the real grid needs only a few.
 */
function guessContact(mesh: Mesh, model: StressModel, maxCells: number, springs: SupportSprings): void {
  if (maxCells < CONTACT_GUESS_CELLS) return;
  let coarse: Setup;
  try {
    coarse = setUp(mesh, model, maxCells);
    guessContact(mesh, model, maxCells / 8, coarse.springs);
    equilibrium(coarse, true, true, () => {});
  } catch (e) {
    if (e instanceof UserError) return; // let the real grid decide
    throw e;
  }
  const from = coarse.springs;
  for (let i = 0; i < springs.count; i++) {
    if (!isResting(springs, i)) continue;
    let best = Infinity;
    for (let j = 0; j < from.count; j++) {
      if (from.support[j] !== springs.support[i]) continue;
      const d = (from.points[j * 3] - springs.points[i * 3]) ** 2 + (from.points[j * 3 + 1] - springs.points[i * 3 + 1]) ** 2 + (from.points[j * 3 + 2] - springs.points[i * 3 + 2]) ** 2;
      if (d < best) {
        best = d;
        springs.active[i] = from.active[j];
      }
    }
  }
}

export function solveModel(mesh: Mesh, model: StressModel, opts: { onProgress?: (share: number) => void } = {}): StressResult {
  const started = performance.now();
  const progress = opts.onProgress ?? (() => {});
  const { material, print } = model;
  if (model.supports.length === 0) throw new UserError("Nothing holds the part. Add at least one support: a face that is screwed down, glued or standing on something.");
  if (model.loads.length === 0 && !model.ownWeight) throw new UserError("There is nothing to calculate: add a load, or include the part's own weight.");

  const setup = setUp(mesh, model, model.maxCells);
  const { voxels, grid, springs, applied, loadSize, weight, supportPoints, loadPoints, warnings } = setup;
  progress(0.1);
  const resting = model.supports.some((s) => s.kind === "resting");
  if (resting) guessContact(mesh, model, model.maxCells / 8, springs);
  const { u, friction, iterations, residual, contactSettled } = equilibrium(setup, resting, false, (share) => progress(0.15 + 0.8 * share));
  if (!contactSettled) warnings.push("Where the part touches its resting supports did not settle completely, so treat the result as approximate.");
  if (residual > 1e-3) warnings.push("The calculation did not converge fully, so treat the numbers as rough. A higher quality setting or thicker details may help.");

  // -- What the supports carry ---------------------------------------------------
  const reaction: Vec3 = [0, 0, 0];
  let frictionTotal = 0, pressTotal = 0;
  for (let s = 0; s < springs.count; s++) {
    if (!springs.active[s]) continue;
    const move = springMovement(springs, u, s);
    const k = springs.stiffness[s];
    for (let i = 0; i < 3; i++) reaction[i] -= k * move[i] + friction[s * 3 + i];
    if (isResting(springs, s)) {
      pressTotal += k * Math.hypot(...move);
      frictionTotal += Math.hypot(friction[s * 3], friction[s * 3 + 1], friction[s * 3 + 2]);
    }
  }
  if (frictionTotal > 0.02 * loadSize) {
    const grip = material.frictionOnWood * pressTotal;
    warnings.push(
      frictionTotal > grip
        ? `The load pushes the part sideways with ${formatForce(frictionTotal)}, but friction on the resting supports can hold only about ${formatForce(grip)}: it would slide. Make one support fixed.`
        : `Only friction (${formatForce(frictionTotal)}) keeps the part from sliding on its resting supports. The result assumes it holds.`,
    );
  }

  // -- Results on the surface ----------------------------------------------------
  const surface = refineSurface(mesh, 1.5 * Math.max(...voxels.h));
  const field = evaluateField(grid, setup.op.element.cornerStress, setup.cut, u, surface, material, print);
  const { peakStress, peakUse, peakMove, byLayerBond } = field.peaks;
  const spotAt = (i: number): Vec3 => [surface.positions[i * 3], surface.positions[i * 3 + 1], surface.positions[i * 3 + 2]];
  const safety = (i: number): Spot => ({ value: Math.min(MAX_SAFETY, 1 / Math.max(field.usage[i], 1e-9)), at: spotAt(i) });
  const maxStress = { value: field.stress[peakStress], at: spotAt(peakStress) };
  const deflection = field.moves[peakMove];
  const sag: SagPoint[] = SAG_HOURS.map((hours) => ({ hours, deflection: deflection * (hours === 0 ? 1 : 1 + material.creep.a * hours ** material.creep.n) }));

  // Next to supports and in sharp inner corners the calculated stress has no limit: it
  // keeps rising with every finer grid. The distance to stay away from them must not
  // shrink along with the cells, or the value outside would rise as well.
  const away = Math.max(AWAY_THICKNESS * voxels.typical, AWAY_CELLS * Math.max(...voxels.h));
  const corners = innerCorners(mesh);
  const nearSupport = new Zone(voxels, away), nearCorner = new Zone(voxels, away);
  for (const s of supportPoints) for (let i = 0; i < s.count; i++) nearSupport.add(s.points[i * 3], s.points[i * 3 + 1], s.points[i * 3 + 2]);
  for (const edge of corners) nearCorner.addEdge(edge);
  let elsewhere = -1;
  for (let i = 0; i < field.usage.length; i++) {
    if (elsewhere >= 0 && field.usage[i] <= field.usage[elsewhere]) continue;
    const p = spotAt(i);
    if (field.usage[i] > 0 && !nearSupport.has(p) && !nearCorner.has(p)) elsewhere = i;
  }

  // -- Small print ------------------------------------------------------------------
  const at = spotAt(peakUse);
  const near = 1.6 * Math.max(...voxels.h);
  const close = (s: Samples) => {
    for (let i = 0; i < s.count; i++) if (Math.hypot(s.points[i * 3] - at[0], s.points[i * 3 + 1] - at[1], s.points[i * 3 + 2] - at[2]) < near) return true;
    return false;
  };
  const peakAt = supportPoints.some(close) ? "support" : corners.some((edge) => distanceToSegment(at, edge) < near) ? "inner corner" : "open surface";
  const gridNote = "The number there depends on the grid (it keeps rising at higher quality), so use it to compare designs rather than as an exact value.";
  if (peakAt === "support") warnings.push(`The highest stress is right at a support. ${gridNote}`);
  else if (peakAt === "inner corner") warnings.push(`The highest stress is in a sharp inner corner. ${gridNote} Rounding the corner with a fillet lowers the real stress.`);
  else if (loadPoints.some(close) && model.loads.some((l) => l.region.area < 25 * voxels.h[0] * voxels.h[1])) warnings.push(`The highest stress is right under a load on a small area. ${gridNote}`);

  if (voxels.thinShare > 0.02) {
    warnings.push(
      `Some walls (from ${voxels.thinnest.toFixed(1)} mm) are only a few cells thick (cells are ${Math.max(...voxels.h).toFixed(1)} mm). The stress in them can read 10 to 25% low, so leave some margin or use a higher quality setting.`,
    );
  }
  if (print.infill < 100) {
    // A skin thinner than its cell counts as spread over the whole cell, which moves it toward the middle of the part.
    const up = "xyz".indexOf(print.up);
    const skin = print.topBottomLayers * print.layerHeight, wall = print.walls * print.lineWidth;
    const across = Math.max(...voxels.h.filter((_, k) => k !== up));
    if ((skin > 0 && voxels.h[up] > 1.5 * skin) || across > 1.5 * wall) {
      warnings.push(
        `The cells (${Math.max(...voxels.h).toFixed(1)} mm) are thicker than the solid outside of the print (${Math.min(skin || Infinity, wall).toFixed(1)} mm). Wide, flat parts can come out up to 40% too flexible like this. Use a higher quality setting before comparing designs.`,
      );
    }
  }
  const creep = material.creep;
  if (maxStress.value > creep.linearLimit * material.strength) {
    warnings.push(
      `The peak stress is over ${Math.round(creep.linearLimit * 100)}% of the strength of ${material.name}. At that level it sags faster over time than shown here and can break after weeks or months under constant load.`,
    );
  }
  const tooWarm = model.temperature > material.glassTransition - 15;
  if (tooWarm) {
    warnings.push(`${model.temperature} °C is close to or above the temperature where ${material.name} softens (${material.glassTransition} °C). Expect it to be far weaker and to sag far more than shown.`);
  } else if (model.temperature > creep.temperature + 8) {
    warnings.push(
      `Stiffness, strength and sag were measured at about ${creep.temperature} °C. At ${model.temperature} °C ${material.name} is softer and weaker than calculated here, and sags faster.`,
    );
  } else if (model.temperature < creep.temperature - 15) {
    warnings.push(`The material data is for about ${creep.temperature} °C. At ${model.temperature} °C ${material.name} is stiffer but more brittle.`);
  }
  const longest = Math.max(...voxels.n.map((v, k) => v * voxels.h[k]));
  if (deflection > 0.1 * longest) {
    warnings.push(`The part moves ${deflection.toFixed(1)} mm, over a tenth of its length. This calculation assumes small movements, so real values will differ.`);
  } else if (sag[sag.length - 1].deflection > 0.1 * longest) {
    warnings.push("Over the years the sag grows past a tenth of the part's length, where this calculation is no longer accurate.");
  }

  progress(1);
  return {
    summary: {
      maxStress,
      maxDeflection: { value: deflection, at: spotAt(peakMove) },
      safetyFactor: safety(peakUse),
      peakAt,
      safetyElsewhere: safety(elsewhere < 0 ? peakUse : elsewhere),
      weakestIn: byLayerBond ? "layer bond" : "plastic",
      ...(!tooWarm && model.temperature > creep.temperature + 8 && { warm: { temperature: model.temperature } }),
      ...(tooWarm && { tooWarm: { temperature: model.temperature, softensAt: material.glassTransition, material: material.name, losesShape: !material.semicrystalline } }),
      sag,
      weight: weight * 1000,
      applied,
      reaction,
      grid: { cells: grid.cells.count, cellSize: voxels.h, iterations, residual },
      warnings,
      timeMs: performance.now() - started,
    },
    field: { ...surface, displacement: field.displacement, stress: field.stress, usage: field.usage },
  };
}

/** The surroundings of points and edges, marked on the grid. */
class Zone {
  readonly #voxels: VoxelModel;
  readonly #radius: number;
  readonly #marked: Uint8Array;

  constructor(voxels: VoxelModel, radius: number) {
    this.#voxels = voxels;
    this.#radius = radius;
    this.#marked = new Uint8Array(voxels.fill.length);
  }

  /** Marks the cells whose centre is within the radius. */
  add(x: number, y: number, z: number): void {
    const { n, h, origin } = this.#voxels, r = this.#radius;
    const p = [x - origin[0], y - origin[1], z - origin[2]];
    const lo = p.map((v, k) => Math.max(0, Math.floor((v - r) / h[k]))), hi = p.map((v, k) => Math.min(n[k] - 1, Math.floor((v + r) / h[k])));
    for (let k = lo[2]; k <= hi[2]; k++) {
      const dz = (k + 0.5) * h[2] - p[2];
      for (let j = lo[1]; j <= hi[1]; j++) {
        const dy = (j + 0.5) * h[1] - p[1];
        for (let i = lo[0]; i <= hi[0]; i++) {
          const dx = (i + 0.5) * h[0] - p[0];
          if (dx * dx + dy * dy + dz * dz <= r * r) this.#marked[i + n[0] * (j + n[1] * k)] = 1;
        }
      }
    }
  }

  addEdge([a, b]: [Vec3, Vec3]): void {
    const steps = Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]) / Math.min(...this.#voxels.h));
    for (let i = 0; i <= steps; i++) {
      const t = steps === 0 ? 0 : i / steps;
      this.add(a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1]), a[2] + t * (b[2] - a[2]));
    }
  }

  has(p: Vec3): boolean {
    const { n, h, origin } = this.#voxels;
    const [i, j, k] = p.map((v, q) => Math.min(n[q] - 1, Math.max(0, Math.floor((v - origin[q]) / h[q]))));
    return this.#marked[i + n[0] * (j + n[1] * k)] === 1;
  }
}

/** Springs plus the surface point and area each one stands for. */
interface SupportSprings extends Springs {
  points: Float64Array;
  areas: Float64Array;
  /** Which of the model's supports each spring belongs to. */
  support: Int32Array;
  /** Part number of the cell each spring is tied to. */
  part: Int32Array;
}

function buildSprings(grid: Grid, model: StressModel, samples: Samples[], layer: number): SupportSprings {
  const max = samples.reduce((s, v) => s + v.count, 0);
  const corners = new Int32Array(max * 8), weights = new Float64Array(max * 8), stiffness = new Float64Array(max);
  const normal = new Float64Array(max * 3), points = new Float64Array(max * 3), areas = new Float64Array(max), part = new Int32Array(max), support = new Int32Array(max);
  let count = 0;
  samples.forEach((s, n) => {
    for (let i = 0; i < s.count; i++) {
      const e = grid.locate(s.points, i * 3, s.normals);
      if (e < 0) continue;
      corners.set(grid.cells.corners.subarray(e * 8, e * 8 + 8), count * 8);
      grid.weights(e, s.points, i * 3, weights, count * 8);
      stiffness[count] = (model.supports[n].kind === "resting" ? RESTING_FACTOR : SPRING_FACTOR) * layer * s.areas[i];
      areas[count] = s.areas[i];
      part[count] = grid.part[e];
      support[count] = n;
      for (let k = 0; k < 3; k++) {
        points[count * 3 + k] = s.points[i * 3 + k];
        if (model.supports[n].kind === "resting") normal[count * 3 + k] = s.normals[i * 3 + k];
      }
      count++;
    }
  });
  return {
    count, corners, weights, stiffness, normal, active: new Uint8Array(max).fill(1),
    points, areas, part, support,
  };
}

function isResting({ normal }: Springs, i: number): boolean {
  return normal[i * 3] !== 0 || normal[i * 3 + 1] !== 0 || normal[i * 3 + 2] !== 0;
}

/** The active springs and those within two cells of them, which are the ones likely to catch next. */
function withNeighbours(s: Springs, nodes: number): Uint8Array {
  let active = s.active;
  for (let ring = 0; ring < 2; ring++) {
    const near = new Uint8Array(nodes);
    for (let i = 0; i < s.count * 8; i++) if (active[i >> 3]) near[s.corners[i]] = 1;
    const wider = active.slice();
    for (let i = 0; i < s.count * 8; i++) if (near[s.corners[i]]) wider[i >> 3] = 1;
    active = wider;
  }
  return active;
}

/** How far the part moves at a spring; only the part along the normal for resting supports. */
function springMovement(s: Springs, u: Float64Array, i: number): Vec3 {
  const move: Vec3 = [0, 0, 0];
  for (let a = i * 8; a < i * 8 + 8; a++) for (let k = 0; k < 3; k++) move[k] += s.weights[a] * u[s.corners[a] * 3 + k];
  if (!isResting(s, i)) return move;
  const nx = s.normal[i * 3], ny = s.normal[i * 3 + 1], nz = s.normal[i * 3 + 2];
  const along = move[0] * nx + move[1] * ny + move[2] * nz;
  return [along * nx, along * ny, along * nz];
}

/**
 * Resting supports only push. Finds the springs that should be in contact: those the
 * part presses into. `wrong` is the force of the springs that would change, relative
 * to all contact force.
 */
function checkContact(s: Springs, u: Float64Array): { active: Uint8Array; wrong: number } {
  const active = s.active.slice();
  let push = 0, wrong = 0;
  for (let i = 0; i < s.count; i++) {
    if (!isResting(s, i)) continue;
    const move = springMovement(s, u, i);
    const into = move[0] * s.normal[i * 3] + move[1] * s.normal[i * 3 + 1] + move[2] * s.normal[i * 3 + 2]; // positive = towards the support
    active[i] = into > 0 ? 1 : 0;
    if (active[i]) push += s.stiffness[i] * into;
    if (active[i] !== s.active[i]) wrong += s.stiffness[i] * Math.abs(into);
  }
  // Nothing presses on the supports any more: wrong until the springs that pulled have let go, then settled.
  return { active, wrong: push > 0 ? wrong / push : wrong > 0 ? 1 : 0 };
}

/**
 * A part that only rests on something can still slide. Rather than adding made-up
 * springs, the sideways part of the load is balanced by friction spread evenly
 * over the contact, which is what holds a real part in place. If the part can
 * still move after that, it would tip over or fall, and there is no answer.
 */
function findFreeMotions(grid: Grid, springs: SupportSprings, load: Float64Array, center: Vec3, size: number, round: number): FreeMotions {
  const parts = [...new Set(grid.part)];
  const balanced = load.slice();
  const friction = new Float64Array(springs.count * 3);
  const settles: ((u: Float64Array) => void)[] = [];
  const drift: Float64Array[] = [];
  const nodePart = parts.length > 1 ? new Int32Array(grid.cells.nodes) : null;
  if (nodePart) for (let q = 0; q < grid.cells.corners.length; q++) nodePart[grid.cells.corners[q]] = grid.part[q >> 3];

  for (const part of parts) {
    // How strongly the supports resist each rigid motion.
    const hold = RIGID_MOTIONS.map(() => RIGID_MOTIONS.map(() => 0));
    let area = 0, rests = false;
    for (let s = 0; s < springs.count; s++) {
      if (springs.part[s] !== part || !springs.active[s]) continue;
      const n = springs.normal.subarray(s * 3, s * 3 + 3), w = springs.areas[s];
      const moves = RIGID_MOTIONS.map((m) => rigidAt(m, center, size, springs.points, s * 3));
      const slides = isResting(springs, s);
      rests ||= slides;
      area += w;
      for (let i = 0; i < 6; i++) {
        for (let j = 0; j < 6; j++) {
          const a = moves[i], b = moves[j];
          hold[i][j] += w * (slides ? (a[0] * n[0] + a[1] * n[1] + a[2] * n[2]) * (b[0] * n[0] + b[1] * n[1] + b[2] * n[2]) : a[0] * b[0] + a[1] * b[1] + a[2] * b[2]);
        }
      }
    }
    const tips = "The part would tip over or lift off its resting supports under this load. Support it further out, or make one support fixed.";
    if (area === 0) throw new UserError(round === 0 ? "Part of the model has no support. Add a support that holds it." : tips);
    const { values, vectors } = eigenSymmetric(hold);
    const free: RigidMotion[] = vectors.filter((_, i) => values[i] < 1e-7 * area);
    if (free.length === 0) continue;
    if (!rests) throw new UserError("The supported area is too small to hold the part: it could still turn. Select a larger face, or add a second support.");

    // Friction shape for each free motion: the sideways part of that motion at every contact point.
    const slides = free.map(() => new Float64Array(springs.count * 3));
    const matrix = free.map(() => free.map(() => 0));
    for (let s = 0; s < springs.count; s++) {
      const n = springs.normal.subarray(s * 3, s * 3 + 3);
      if (springs.part[s] !== part || !springs.active[s] || !isResting(springs, s)) continue;
      const moves = free.map((m) => rigidAt(m, center, size, springs.points, s * 3));
      moves.forEach((m, i) => {
        const along = m[0] * n[0] + m[1] * n[1] + m[2] * n[2];
        for (let k = 0; k < 3; k++) slides[i][s * 3 + k] = m[k] - along * n[k];
      });
      for (let i = 0; i < free.length; i++) {
        for (let j = 0; j < free.length; j++) {
          for (let k = 0; k < 3; k++) matrix[i][j] += springs.areas[s] * slides[i][s * 3 + k] * slides[j][s * 3 + k];
        }
      }
    }
    const inPart = (node: number) => !nodePart || nodePart[node] === part;
    for (const m of free) {
      const v = new Float64Array(load.length);
      for (let i = 0; i < grid.cells.nodes; i++) if (inPart(i)) v.set(rigidAt(m, center, size, grid.nodePosition(i)), i * 3);
      for (let pass = 0; pass < 2; pass++) removeDrift(v, drift);
      const length = Math.sqrt(dot(v, v));
      for (let i = 0; i < v.length; i++) v[i] /= length;
      drift.push(v);
    }
    const work = free.map((m) => {
      let sum = 0;
      for (let i = 0; i < grid.cells.nodes; i++) {
        if (!inPart(i) || (load[i * 3] === 0 && load[i * 3 + 1] === 0 && load[i * 3 + 2] === 0)) continue;
        const v = rigidAt(m, center, size, grid.nodePosition(i));
        sum += v[0] * load[i * 3] + v[1] * load[i * 3 + 1] + v[2] * load[i * 3 + 2];
      }
      return sum;
    });
    const amounts = solveSmall(matrix, work, area);
    if (!amounts) throw new UserError(tips);
    for (let s = 0; s < springs.count; s++) {
      if (springs.part[s] !== part || !springs.active[s]) continue;
      const f: Vec3 = [0, 0, 0];
      for (let i = 0; i < free.length; i++) for (let k = 0; k < 3; k++) f[k] += amounts[i] * slides[i][s * 3 + k] * springs.areas[s];
      for (let k = 0; k < 3; k++) friction[s * 3 + k] = f[k];
      for (let a = s * 8; a < s * 8 + 8; a++) for (let k = 0; k < 3; k++) balanced[springs.corners[a] * 3 + k] -= springs.weights[a] * f[k];
    }
    settles.push((u) => {
      const moved = free.map((_, i) => {
        let sum = 0;
        for (let s = 0; s < springs.count; s++) {
          if (springs.part[s] !== part || !springs.active[s]) continue;
          for (let a = s * 8; a < s * 8 + 8; a++) for (let k = 0; k < 3; k++) sum += springs.areas[s] * slides[i][s * 3 + k] * springs.weights[a] * u[springs.corners[a] * 3 + k];
        }
        return sum;
      });
      const back = solveSmall(matrix, moved, area);
      if (!back) return;
      for (let i = 0; i < grid.cells.nodes; i++) {
        if (!inPart(i)) continue;
        const p = grid.nodePosition(i);
        free.forEach((m, j) => {
          const v = rigidAt(m, center, size, p);
          for (let k = 0; k < 3; k++) u[i * 3 + k] -= back[j] * v[k];
        });
      }
    });
  }
  return { load: balanced, friction, drift, settle: (u) => settles.forEach((fn) => fn(u)) };
}

function dot(a: Float64Array, b: Float64Array): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
}

/** Removes the share of `v` along each of the orthonormal vectors in `drift`. */
function removeDrift(v: Float64Array, drift: Float64Array[]): void {
  for (const d of drift) {
    const s = dot(v, d);
    for (let i = 0; i < v.length; i++) v[i] -= s * d[i];
  }
}

/**
 * Improves `u` until K u = f. K does not resist the motions in `drift`, so any trace
 * of them (the load balances only to rounding) would grow without limit: they are
 * taken out of every step.
 */
function conjugateGradients(op: Operator, multigrid: Multigrid, load: Float64Array, drift: Float64Array[], u: Float64Array, tolerance: number, progress: (share: number) => void): { iterations: number; residual: number } {
  const n = load.length;
  const f = load.slice(), r = new Float64Array(n), z = new Float64Array(n), p = new Float64Array(n), q = new Float64Array(n);
  removeDrift(f, drift);
  const precondition = (from: Float64Array, to: Float64Array) => {
    removeDrift(from, drift);
    multigrid.apply(from, to);
    removeDrift(to, drift);
  };
  // Errors are judged against the load itself, so a good first guess saves work.
  precondition(f, z);
  const reference = Math.sqrt(Math.max(dot(f, z), 1e-300)), size = Math.sqrt(dot(f, f));
  op.apply(u, q);
  for (let i = 0; i < n; i++) r[i] = f[i] - q[i];
  precondition(r, z);
  p.set(z);
  let rz = dot(r, z), iterations = 0;
  const first = Math.max(Math.sqrt(Math.max(rz, 0)) / reference, tolerance);
  while (iterations < MAX_ITERATIONS) {
    const error = Math.sqrt(Math.max(rz, 0)) / reference;
    progress(first <= tolerance ? 1 : Math.min(1, Math.max(0, Math.log(first / Math.max(error, 1e-30)) / Math.log(first / tolerance))));
    if (error < tolerance) break;
    op.apply(p, q);
    const alpha = rz / dot(p, q);
    for (let i = 0; i < n; i++) {
      u[i] += alpha * p[i];
      r[i] -= alpha * q[i];
    }
    precondition(r, z);
    const next = dot(r, z), beta = next / rz;
    rz = next;
    for (let i = 0; i < n; i++) p[i] = z[i] + beta * p[i];
    iterations++;
  }
  return { iterations, residual: Math.sqrt(dot(r, r)) / size };
}

function vertexNormals({ positions: p, indices }: { positions: Float32Array; indices: Uint32Array }): Float32Array {
  const normals = new Float32Array(p.length);
  for (let t = 0; t < indices.length; t += 3) {
    const [a, b, c] = [indices[t] * 3, indices[t + 1] * 3, indices[t + 2] * 3];
    const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2], vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2];
    const n = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
    for (const v of [a, b, c]) for (let k = 0; k < 3; k++) normals[v + k] += n[k];
  }
  for (let i = 0; i < normals.length; i += 3) {
    const l = Math.hypot(normals[i], normals[i + 1], normals[i + 2]) || 1;
    for (let k = 0; k < 3; k++) normals[i + k] /= l;
  }
  return normals;
}

function evaluateField(grid: Grid, cornerStress: Float64Array, cut: CutElement, u: Float64Array, surface: { positions: Float32Array; indices: Uint32Array }, material: Material, print: PrintSettings) {
  const { cells, voxels, source } = grid;
  const nodal = nodalStress(cells, source, voxels, cornerStress, cut, u);
  const count = surface.positions.length / 3;
  const displacement = new Float32Array(count * 3), stress = new Float32Array(count), usage = new Float32Array(count), moves = new Float32Array(count);
  const w8 = new Float64Array(8), s = new Float64Array(6);
  const up = "xyz".indexOf(print.up);
  // Shear stresses that slide layers over each other, in strain order xy, yz, zx.
  const [shear1, shear2] = up === 0 ? [3, 5] : up === 1 ? [3, 4] : [4, 5];
  let peakStress = 0, peakUse = 0, peakMove = 0, byLayerBond = false;
  const facing = cells.split ? vertexNormals(surface) : undefined;
  for (let i = 0; i < count; i++) {
    const e = grid.locate(surface.positions, i * 3, undefined, facing);
    if (e < 0) continue; // a piece nothing holds: shown in place, without stress
    grid.weights(e, surface.positions, i * 3, w8, 0, true);
    s.fill(0);
    for (let a = 0; a < 8; a++) {
      const node = cells.corners[e * 8 + a];
      for (let k = 0; k < 3; k++) displacement[i * 3 + k] += w8[a] * u[node * 3 + k];
      for (let k = 0; k < 6; k++) s[k] += w8[a] * nodal[node * 6 + k];
    }
    const mises = Math.sqrt(Math.max(0, ((s[0] - s[1]) ** 2 + (s[1] - s[2]) ** 2 + (s[2] - s[0]) ** 2) / 2 + 3 * (s[3] ** 2 + s[4] ** 2 + s[5] ** 2)));
    // Layers come apart when pulled or sheared, not when pressed together.
    const bond = Math.sqrt(Math.max(0, s[up]) ** 2 + 3 * (s[shear1] ** 2 + s[shear2] ** 2)) / material.strengthAcross;
    stress[i] = mises;
    usage[i] = Math.max(mises / material.strength, bond);
    moves[i] = Math.hypot(displacement[i * 3], displacement[i * 3 + 1], displacement[i * 3 + 2]);
    if (stress[i] > stress[peakStress]) peakStress = i;
    if (moves[i] > moves[peakMove]) peakMove = i;
    if (usage[i] > usage[peakUse] || i === 0) {
      peakUse = i;
      byLayerBond = bond > mises / material.strength;
    }
  }
  return { displacement, stress, usage, moves, peaks: { peakStress, peakUse, peakMove, byLayerBond } };
}
