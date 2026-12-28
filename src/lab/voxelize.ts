/**
 * Turns a surface mesh plus print settings into a grid of cells: how much of
 * each cell is inside the model, and how much of that is solid wall rather than
 * infill. Used for the mass of a printed part and by the force simulator.
 *
 * Rays are cast through the mesh along all three axes, several per cell. Along
 * its own direction a ray is exact, so faces square to an axis are captured
 * exactly and slanted ones to a few percent of a cell.
 */

import type { Mesh } from "../geometry/mesh.js";
import type { MassProperties, Material, PrintSettings, Vec3, VoxelGrid } from "./types.js";

export interface VoxelizeOptions {
  /** Roughly how many cells the model itself should take up (default 60,000). */
  maxCells?: number;
  /** Also work out the shape of the inside part of partly filled cells ({@link CutCells}). */
  cuts?: boolean;
}

/**
 * Integration weights for partly filled cells. The integral over the inside part of a
 * cell of any function that is at most quadratic along each axis equals
 * Σ weights[p] · f(point p), with the 27 points at -1, 0 and 1 along each axis (x
 * fastest), relative to the integral of 1 over a whole cell.
 */
export interface CutCells {
  /** Grid cell → number of its set of weights, or -1. */
  index: Int32Array;
  weights: Float64Array;
}

/**
 * Places where the model has a gap too narrow for the grid: both sides lie in the same
 * cell or in neighbouring ones, so without further care they would count as joined.
 */
export interface NarrowGaps {
  /** The cells on either side. */
  below: Int32Array;
  above: Int32Array;
  /** The cell that has the whole gap inside, or -1 when the gap lies between `below` and `above`. */
  within: Int32Array;
  /** Width in mm. */
  width: Float32Array;
  /** 1 where much of the cell shows the gap, 0 at its slanted or ragged edges. */
  clear: Uint8Array;
}

/** A {@link VoxelGrid} with what the rays learned about wall thickness. */
export interface VoxelModel extends VoxelGrid {
  /** Share of the surface (0 to 1) that belongs to walls too thin for this grid: under two cells, or under four when slanted. */
  thinShare: number;
  /** Thickness of the thinnest walls in mm (the thinnest 2% of the surface is left out). */
  thinnest: number;
  /** Median wall thickness in mm, by surface area. */
  typical: number;
  cuts?: CutCells;
  gaps: NarrowGaps;
}

/** Narrower gaps close up when printing; slicers join them too. */
const CLOSED_GAP = 0.05;

/** Rays per cell and axis (so squared per cell face). */
const RAYS = 6;
/** Whole bounding box, empty cells included: bounds memory for sparse, spread-out models. */
const MAX_GRID_CELLS = 6_000_000;

interface Hits {
  /** Hits of ray r are start[r] … start[r + 1], sorted along the ray. */
  start: Int32Array;
  position: Float64Array;
  /** +1 entering the model, -1 leaving it. */
  turn: Int8Array;
  /** How far along the ray the solid skin under this face reaches. */
  skin: Float32Array;
  /** |cosine| between the ray and the face normal. */
  facing: Float32Array;
}

function signedVolume(mesh: Mesh): { volume: number; area: number } {
  const { positions: p, indices: idx } = mesh;
  let volume = 0, area = 0;
  for (let t = 0; t < idx.length; t += 3) {
    const a = idx[t] * 3, b = idx[t + 1] * 3, c = idx[t + 2] * 3;
    const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2];
    const vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    volume += p[a] * nx + p[a + 1] * ny + p[a + 2] * nz;
    area += Math.hypot(nx, ny, nz);
  }
  return { volume: volume / 6, area: area / 2 };
}

/**
 * Cells per axis. The grid always spans the bounding box, so its outer faces are
 * exact. Inner faces are not, unless a grid line happens to pass through them:
 * among similar cell counts, take the one whose lines fit the model's flat faces best.
 */
function chooseCounts(mesh: Mesh, min: Vec3, size: Vec3, h: number): Vec3 {
  const { positions: p, indices: idx } = mesh;
  const planes: Map<number, number>[] = [new Map(), new Map(), new Map()];
  for (let t = 0; t < idx.length; t += 3) {
    const a = idx[t] * 3, b = idx[t + 1] * 3, c = idx[t + 2] * 3;
    for (let k = 0; k < 3; k++) {
      const v = p[a + k];
      if (Math.abs(p[b + k] - v) > 1e-4 || Math.abs(p[c + k] - v) > 1e-4) continue;
      const i = (k + 1) % 3, j = (k + 2) % 3;
      const area = Math.abs((p[b + i] - p[a + i]) * (p[c + j] - p[a + j]) - (p[b + j] - p[a + j]) * (p[c + i] - p[a + i])) / 2;
      const key = Math.round((v - min[k]) * 1000);
      planes[k].set(key, (planes[k].get(key) ?? 0) + area);
      break;
    }
  }
  return size.map((length, k) => {
    const ideal = Math.max(1, Math.round(length / h));
    if (planes[k].size <= 2 || ideal < 2) return ideal; // nothing between the outer faces
    let best = ideal, bestCost = Infinity;
    for (let n = Math.max(1, Math.floor(ideal * 0.85)); n <= Math.ceil(ideal * 1.2); n++) {
      const cell = length / n;
      let cost = 0;
      for (const [key, area] of planes[k]) {
        const at = key / 1000 / cell;
        cost += area * Math.abs(at - Math.round(at)) * cell;
      }
      // A small preference for the ideal size breaks ties.
      cost = cost * (1 + 0.2 * Math.abs(n / ideal - 1)) + 1e-6 * Math.abs(n - ideal);
      if (cost < bestCost) {
        bestCost = cost;
        best = n;
      }
    }
    return best;
  }) as Vec3;
}

/**
 * Which side of the edge (ax, ay) → (bx, by) the point lies on. Both triangles
 * at an edge evaluate the same expression, so a ray through the edge hits
 * exactly one of them.
 */
function leftOf(ax: number, ay: number, bx: number, by: number, x: number, y: number): boolean {
  if (ax < bx || (ax === bx && ay < by)) return (bx - ax) * (y - ay) - (by - ay) * (x - ax) >= 0;
  return !((ax - bx) * (y - by) - (ay - by) * (x - bx) >= 0);
}

/** Intersections of the mesh with a bundle of rays along axis `d`. */
function castRays(mesh: Mesh, grid: Pick<VoxelGrid, "n" | "h" | "origin">, d: number, flip: number, skinDepth: number, up: number): Hits {
  const { positions: p, indices: idx } = mesh;
  const a = (d + 1) % 3, b = (d + 2) % 3;
  const na = grid.n[a] * RAYS, nb = grid.n[b] * RAYS;
  const sa = grid.h[a] / RAYS, sb = grid.h[b] / RAYS;
  const oa = grid.origin[a], ob = grid.origin[b];
  const start = new Int32Array(na * nb + 1);
  let position = new Float64Array(0), turn = new Int8Array(0), skin = new Float32Array(0), facing = new Float32Array(0);
  let next: Int32Array = start;

  // Two passes: count the hits per ray, then store them.
  for (const store of [false, true]) {
    if (store) {
      for (let r = 0; r < na * nb; r++) start[r + 1] += start[r];
      const total = start[na * nb];
      position = new Float64Array(total);
      turn = new Int8Array(total);
      skin = new Float32Array(total);
      facing = new Float32Array(total);
      next = start.slice();
    }
    for (let t = 0; t < idx.length; t += 3) {
      const i = idx[t] * 3, j = idx[t + 1] * 3, k = idx[t + 2] * 3;
      const ia = p[i + a], ib = p[i + b], ja = p[j + a], jb = p[j + b], ka = p[k + a], kb = p[k + b];
      const nd = (ja - ia) * (kb - ib) - (jb - ib) * (ka - ia); // twice the projected area, signed
      if (nd === 0) continue;
      const a0 = Math.max(0, Math.ceil((Math.min(ia, ja, ka) - oa) / sa - 0.5 - 1e-9));
      const a1 = Math.min(na - 1, Math.floor((Math.max(ia, ja, ka) - oa) / sa - 0.5 + 1e-9));
      const b0 = Math.max(0, Math.ceil((Math.min(ib, jb, kb) - ob) / sb - 0.5 - 1e-9));
      const b1 = Math.min(nb - 1, Math.floor((Math.max(ib, jb, kb) - ob) / sb - 0.5 + 1e-9));
      if (a0 > a1 || b0 > b1) continue;
      const ud = p[j + d] - p[i + d], vd = p[k + d] - p[i + d];
      const n1 = (jb - ib) * vd - ud * (kb - ib), n2 = ud * (ka - ia) - (ja - ia) * vd; // normal along a, b
      let depth = skinDepth, cos = 0;
      if (store) {
        cos = Math.abs(nd) / Math.hypot(nd, n1, n2);
        if (d !== up) {
          // Walls: the wall thickness is measured square to the outline within a layer.
          const side = a === up ? n2 : n1;
          const inLayer = Math.abs(nd) / Math.hypot(nd, side);
          depth = inLayer < 0.5 ? 0 : skinDepth / inLayer; // the other sideways axis sees this wall better
        }
      }
      for (let y = b0; y <= b1; y++) {
        const py = ob + (y + 0.5) * sb;
        for (let x = a0; x <= a1; x++) {
          const px = oa + (x + 0.5) * sa;
          const s = leftOf(ia, ib, ja, jb, px, py);
          if (s !== leftOf(ja, jb, ka, kb, px, py) || s !== leftOf(ka, kb, ia, ib, px, py)) continue;
          const r = x + na * y;
          if (!store) {
            start[r + 1]++;
            continue;
          }
          const at = p[i + d] - ((px - ia) * n1 + (py - ib) * n2) / nd;
          const turnHere = nd * flip < 0 ? 1 : -1;
          // Insertion sort: rays have few hits. At equal positions, entering goes first.
          let q = next[r]++;
          while (q > start[r] && (position[q - 1] > at || (position[q - 1] === at && turn[q - 1] < turnHere))) {
            position[q] = position[q - 1];
            turn[q] = turn[q - 1];
            skin[q] = skin[q - 1];
            facing[q] = facing[q - 1];
            q--;
          }
          position[q] = at;
          turn[q] = turnHere;
          skin[q] = depth;
          facing[q] = cos;
        }
      }
    }
  }
  return { start, position, turn, skin, facing };
}

export function voxelize(mesh: Mesh, print: PrintSettings, opts: VoxelizeOptions = {}): VoxelModel {
  const target = Math.max(1, opts.maxCells ?? 60_000);
  const min: Vec3 = [Infinity, Infinity, Infinity], max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const i of mesh.indices) {
    for (let k = 0; k < 3; k++) {
      const v = mesh.positions[i * 3 + k];
      if (v < min[k]) min[k] = v;
      if (v > max[k]) max[k] = v;
    }
  }
  if (!(min[0] <= max[0])) throw new Error("Cannot voxelize an empty mesh");
  const size = max.map((v, k) => Math.max(v - min[k], 1e-6)) as Vec3;
  const { volume, area } = signedVolume(mesh);

  // Cells taken up = volume / h³ plus about half the surface / h² for the partly filled ones.
  const solid = Math.max(Math.abs(volume), 1e-9);
  let h = Math.cbrt(solid / target);
  for (let i = 0; i < 30; i++) h = Math.cbrt((solid + 0.25 * area * h) / target);
  h = Math.max(h, Math.cbrt((size[0] * size[1] * size[2]) / MAX_GRID_CELLS));

  let n = chooseCounts(mesh, min, size, h);
  // Fitting the grid lines to the faces can add up to a fifth per axis: coarsen until the limit holds again.
  while (n[0] * n[1] * n[2] > MAX_GRID_CELLS) n = chooseCounts(mesh, min, size, (h *= 1.02));
  const cell = size.map((v, k) => v / n[k]) as Vec3;
  const grid = { n, h: cell, origin: min };
  const cells = n[0] * n[1] * n[2];
  const stride = [1, n[0], n[0] * n[1]];
  const up = "xyz".indexOf(print.up);
  const fill = new Float32Array(cells);
  /** Share that is infill after looking along each axis; walls of different axes overlap at corners. */
  const sparse = new Float32Array(cells).fill(1);
  const inside = new Float32Array(cells), skinned = new Float32Array(cells);
  const flip = volume < 0 ? -1 : 1; // inside-out meshes
  const thickness: number[] = [], thicknessWeight: number[] = [];
  let thinArea = 0, facingArea = 0;
  const bundles: Hits[] = [];
  /** Per place (cell · 6 + 2 · axis + 1 when inside the cell): rays that cross the gap there, and its smallest width. */
  const gaps = new Map<number, { rays: number; width: number }>();

  for (let d = 0; d < 3; d++) {
    const depth = d === up ? print.topBottomLayers * print.layerHeight : print.walls * print.lineWidth;
    const hits = castRays(mesh, grid, d, flip, depth, up);
    if (opts.cuts) bundles.push(hits);
    const a = (d + 1) % 3, b = (d + 2) % 3;
    const na = n[a] * RAYS, nb = n[b] * RAYS;
    const rayArea = (cell[a] * cell[b]) / (RAYS * RAYS);
    const share = 1 / (RAYS * RAYS * cell[d]);
    inside.fill(0);
    skinned.fill(0);
    /** Adds the stretch [from, to] of a ray to the cells it passes. */
    const add = (out: Float32Array, base: number, from: number, to: number) => {
      const lo = (from - min[d]) / cell[d], hi = (to - min[d]) / cell[d];
      const last = Math.min(n[d] - 1, Math.floor(hi));
      for (let c = Math.max(0, Math.floor(lo)); c <= last; c++) {
        const length = Math.min(hi, c + 1) - Math.max(lo, c);
        if (length > 0) out[base + c * stride[d]] += length * cell[d] * share;
      }
    };
    for (let y = 0; y < nb; y++) {
      for (let x = 0; x < na; x++) {
        const r = x + na * y;
        const base = Math.floor(x / RAYS) * stride[a] + Math.floor(y / RAYS) * stride[b];
        let depthCount = 0, enter = -1, left = -1;
        for (let q = hits.start[r]; q < hits.start[r + 1]; q++) {
          depthCount += hits.turn[q];
          if (depthCount > 0 && enter < 0) {
            enter = q;
            const width = left < 0 ? 0 : hits.position[q] - hits.position[left];
            if (width > CLOSED_GAP && width < 2 * cell[d] && Math.min(hits.facing[q], hits.facing[left]) > 0.57) {
              const lo = Math.floor((hits.position[left] - min[d]) / cell[d] - 1e-6), hi = Math.floor((hits.position[q] - min[d]) / cell[d] + 1e-6);
              if (hi - lo <= 1 && lo >= (hi === lo ? 1 : 0) && hi < n[d] - (hi === lo ? 1 : 0)) {
                const key = (base + lo * stride[d]) * 6 + 2 * d + (hi === lo ? 1 : 0);
                const gap = gaps.get(key);
                if (!gap) gaps.set(key, { rays: 1, width });
                else {
                  gap.rays++;
                  gap.width = Math.min(gap.width, width);
                }
              }
            }
          }
          if (depthCount > 0 || enter < 0) continue;
          const from = hits.position[enter], to = hits.position[q];
          const s0 = from + hits.skin[enter], s1 = to - hits.skin[q];
          add(inside, base, from, to);
          if (s0 >= s1) add(skinned, base, from, to);
          else {
            add(skinned, base, from, s0);
            add(skinned, base, s1, to);
          }
          // Every flat wall faces at least one axis within 55°.
          const facing = Math.min(hits.facing[enter], hits.facing[q]);
          if (facing > 0.57 && to > from) {
            const t = (to - from) * facing;
            facingArea += rayArea;
            if (t < (facing > 0.99 ? 1.99 : 3.9) * cell[d]) thinArea += rayArea;
            if ((x + y) % 5 === 0) {
              thickness.push(t);
              thicknessWeight.push(rayArea);
            }
          }
          enter = -1;
          left = q;
        }
      }
    }
    for (let c = 0; c < cells; c++) {
      if (inside[c] === 0) continue;
      fill[c] += inside[c] / 3;
      sparse[c] *= 1 - Math.min(1, skinned[c] / inside[c]);
    }
  }

  const shell = new Float32Array(cells);
  for (let c = 0; c < cells; c++) {
    if (fill[c] > 1) fill[c] = 1;
    if (fill[c] > 0) shell[c] = print.infill >= 100 ? 1 : 1 - sparse[c];
  }

  const order = thickness.map((_, i) => i).sort((i, j) => thickness[i] - thickness[j]);
  const total = thicknessWeight.reduce((s, w) => s + w, 0);
  const quantile = (share: number) => {
    let seen = 0;
    for (const i of order) if ((seen += thicknessWeight[i]) >= share * total) return thickness[i];
    return Math.min(...size);
  };
  const thinnest = quantile(0.02), typical = quantile(0.5);
  const cuts = opts.cuts ? cutCells({ ...grid, fill, shell }, bundles) : undefined;
  const seen = [...gaps].sort(([p], [q]) => p - q);
  const narrow: NarrowGaps = { below: new Int32Array(seen.length), above: new Int32Array(seen.length), within: new Int32Array(seen.length).fill(-1), width: new Float32Array(seen.length), clear: new Uint8Array(seen.length) };
  seen.forEach(([key, { width, rays }], i) => {
    narrow.clear[i] = rays >= (RAYS * RAYS) / 4 ? 1 : 0;
    const c = Math.floor(key / 6), step = stride[Math.floor((key % 6) / 2)];
    if (key % 2 === 1) narrow.within[i] = c;
    narrow.below[i] = key % 2 === 1 ? c - step : c;
    narrow.above[i] = c + step;
    narrow.width[i] = width;
  });
  return { ...grid, fill, shell, cuts, gaps: narrow, thinShare: facingArea > 0 ? thinArea / facingArea : 0, thinnest, typical };
}

/** Cells between these fills get their own shape; fuller ones count as whole. */
const CUT_BELOW = 0.999;

/** ∫ over [a, b] of the three parabolas that are 1 at -1, 0 or 1 and 0 at the other two, halved. */
function parabolas(a: number, b: number, out: Float64Array, at: number): void {
  const one = (b - a) / 2, x = (b * b - a * a) / 4, xx = (b * b * b - a * a * a) / 6;
  out[at] = (xx - x) / 2;
  out[at + 1] = one - xx;
  out[at + 2] = (xx + x) / 2;
}

function cutCells(grid: VoxelGrid, bundles: Hits[]): CutCells {
  const { n, h, origin, fill } = grid;
  const index = new Int32Array(fill.length).fill(-1);
  let count = 0;
  for (let c = 0; c < fill.length; c++) if (fill[c] > 0 && fill[c] < CUT_BELOW) index[c] = count++;
  const weights = new Float64Array(count * 27);
  const stride = [1, n[0], n[0] * n[1]], power = [1, 3, 9];
  // Each ray stands for a thin square column; every direction gives a full estimate, and they are averaged.
  const side = new Float64Array(RAYS * 3), along = new Float64Array(3);
  for (let i = 0; i < RAYS; i++) parabolas((2 * i) / RAYS - 1, (2 * (i + 1)) / RAYS - 1, side, i * 3);
  bundles.forEach((hits, d) => {
    const a = (d + 1) % 3, b = (d + 2) % 3;
    const na = n[a] * RAYS, nb = n[b] * RAYS;
    for (let y = 0; y < nb; y++) {
      for (let x = 0; x < na; x++) {
        const r = x + na * y;
        const base = Math.floor(x / RAYS) * stride[a] + Math.floor(y / RAYS) * stride[b];
        const wa = (x % RAYS) * 3, wb = (y % RAYS) * 3;
        let depth = 0, enter = 0;
        for (let q = hits.start[r]; q < hits.start[r + 1]; q++) {
          const before = depth;
          depth += hits.turn[q];
          if (before <= 0 && depth > 0) enter = hits.position[q];
          if (before <= 0 || depth > 0) continue;
          const lo = (enter - origin[d]) / h[d], hi = (hits.position[q] - origin[d]) / h[d];
          for (let c = Math.max(0, Math.floor(lo)); c <= Math.min(n[d] - 1, Math.floor(hi)); c++) {
            const slot = index[base + c * stride[d]];
            const from = Math.max(lo, c), to = Math.min(hi, c + 1);
            if (slot < 0 || to <= from) continue;
            parabolas(2 * (from - c) - 1, 2 * (to - c) - 1, along, 0);
            for (let i = 0; i < 3; i++) {
              for (let j = 0; j < 3; j++) {
                const w = (side[wa + i] * side[wb + j]) / 3;
                for (let k = 0; k < 3; k++) weights[slot * 27 + i * power[a] + j * power[b] + k * power[d]] += w * along[k];
              }
            }
          }
        }
      }
    }
  });
  return { index, weights };
}

/** Mass of one mm³ of a cell in kg, walls and infill together. */
export function cellDensity(shell: number, material: Pick<Material, "density">, print: Pick<PrintSettings, "infill">): number {
  return material.density * 1e-6 * (shell + (1 - shell) * Math.min(1, Math.max(0, print.infill / 100)));
}

export function massProperties(grid: VoxelGrid, material: Pick<Material, "density">, print: PrintSettings): MassProperties {
  const { n, h, origin, fill, shell } = grid;
  const cell = h[0] * h[1] * h[2];
  let mass = 0;
  const first: Vec3 = [0, 0, 0];
  const second = [0, 0, 0, 0, 0, 0]; // xx, yy, zz, xy, xz, yz
  for (let z = 0, c = 0; z < n[2]; z++) {
    for (let y = 0; y < n[1]; y++) {
      for (let x = 0; x < n[0]; x++, c++) {
        if (fill[c] === 0) continue;
        const m = fill[c] * cell * cellDensity(shell[c], material, print);
        // Relative to the grid's corner, to keep the numbers small.
        const px = (x + 0.5) * h[0], py = (y + 0.5) * h[1], pz = (z + 0.5) * h[2];
        mass += m;
        first[0] += m * px;
        first[1] += m * py;
        first[2] += m * pz;
        second[0] += m * (px * px + (h[0] * h[0]) / 12);
        second[1] += m * (py * py + (h[1] * h[1]) / 12);
        second[2] += m * (pz * pz + (h[2] * h[2]) / 12);
        second[3] += m * px * py;
        second[4] += m * px * pz;
        second[5] += m * py * pz;
      }
    }
  }
  if (mass === 0) return { mass: 0, center: [0, 0, 0], inertia: [0, 0, 0, 0, 0, 0] };
  const [cx, cy, cz] = first.map((v) => v / mass);
  const xx = second[0] - mass * cx * cx, yy = second[1] - mass * cy * cy, zz = second[2] - mass * cz * cz;
  return {
    mass,
    center: [origin[0] + cx, origin[1] + cy, origin[2] + cz],
    inertia: [yy + zz, xx + zz, xx + yy, -(second[3] - mass * cx * cy), -(second[4] - mass * cx * cz), -(second[5] - mass * cy * cz)],
  };
}
