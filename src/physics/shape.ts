/**
 * Turns a triangle mesh into something Rapier can collide: one convex hull for
 * (nearly) convex parts, otherwise a set of hulls that keeps openings open.
 *
 * Plain data in, plain data out, and no Node APIs, so the page can also build
 * shapes in a web worker and post them back.
 */

import { UserError } from "../errors.js";
import type { Vec3 } from "../lab/types.js";
import type { Rapier } from "./world.js";

/** Triangles: `indices` may be left out when every three vertices form a triangle. */
export interface TriangleMesh {
  positions: Float32Array;
  indices?: Uint32Array;
}

export interface CollisionShape {
  /** Corner points (x, y, z, …) of each convex part, in model coordinates. */
  hulls: Float32Array[];
  min: Vec3;
  max: Vec3;
  /** Volume of the parts together divided by the mesh's volume: 1 is perfect, higher means corners were filled in. */
  volumeRatio: number;
}

/** A hull stands in for the part when what it fills in is at most this share of it, and at most this many mm³. */
const HULL_MAX_FILL = { share: 0.02, volume: 500 };
/** …or when the filled-in share is negligible (a screw hole in a big block). */
const HULL_NEGLIGIBLE_SHARE = 0.002;

/** Decompositions covering less of the mesh than this lost a thin wall. */
const MIN_COVERAGE = 0.97;
const MAX_PARTS = 64;
/** Voxels along the longest side. 256 takes seconds on bulky parts, but only thin-walled ones get there. */
const RESOLUTIONS = [64, 96, 128, 192, 256];
/**
 * Hulls with more corner points than `max` are thinned out: dense meshes give 300 and more, which slows
 * every step for nothing. `ring` is how many corners a round foot keeps: 32 puts its edge at most 0.5% too far in, 24 at most 0.9%.
 */
const WHOLE = { max: 96, ring: 32, spiral: 200 };
const PART = { max: 64, ring: 24, spiral: 64 };

export function meshVolumeAndArea(mesh: TriangleMesh): { volume: number; area: number } {
  const { positions: p, indices } = mesh;
  const count = indices ? indices.length : p.length / 3;
  let volume = 0, area = 0;
  for (let i = 0; i < count; i += 3) {
    const a = (indices ? indices[i] : i) * 3, b = (indices ? indices[i + 1] : i + 1) * 3, c = (indices ? indices[i + 2] : i + 2) * 3;
    const ax = p[a], ay = p[a + 1], az = p[a + 2];
    const ux = p[b] - ax, uy = p[b + 1] - ay, uz = p[b + 2] - az;
    const vx = p[c] - ax, vy = p[c + 1] - ay, vz = p[c + 2] - az;
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    volume += ax * nx + ay * ny + az * nz;
    area += Math.hypot(nx, ny, nz);
  }
  return { volume: Math.abs(volume) / 6, area: area / 2 };
}

export function buildCollisionShape(R: Rapier, mesh: TriangleMesh): CollisionShape {
  const { positions } = mesh;
  if (positions.length < 12) throw new UserError("The model has no volume to collide with.");
  const min: Vec3 = [Infinity, Infinity, Infinity], max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < positions.length; i++) {
    const k = i % 3;
    if (positions[i] < min[k]) min[k] = positions[i];
    if (positions[i] > max[k]) max[k] = positions[i];
  }
  const { volume, area } = meshVolumeAndArea(mesh);
  const measure = new HullMeter(R);
  try {
    const hull = thinOut(positions, WHOLE);
    const hullVolume = measure.volume(hull);
    const filledIn = hullVolume - volume;
    const outside = outsideOf([hull]);
    const single = (): CollisionShape => ({ hulls: sliceRoundFaces(R, hull, outside), min, max, volumeRatio: volume > 0 ? hullVolume / volume : 1 });
    if (!(volume > 0) || hullVolume <= 0) return single();
    if (filledIn <= hullVolume * HULL_NEGLIGIBLE_SHARE) return single();
    if (filledIn <= hullVolume * HULL_MAX_FILL.share && filledIn <= HULL_MAX_FILL.volume) return single();

    const indices = mesh.indices ?? Uint32Array.from({ length: positions.length / 3 }, (_, i) => i);
    // Walls thinner than about two voxels come out as flat sheets or go missing, so start from the mean wall thickness.
    const thickness = (2 * volume) / area;
    const wanted = (2 * Math.max(max[0] - min[0], max[1] - min[1], max[2] - min[2])) / thickness;
    const sliced = (shape: CollisionShape): CollisionShape => ({ ...shape, hulls: shape.hulls.flatMap((h) => sliceRoundFaces(R, h, outside)) });
    const first = RESOLUTIONS.findIndex((r) => r >= wanted);
    let best: CollisionShape | undefined;
    for (const resolution of RESOLUTIONS.slice(first < 0 ? RESOLUTIONS.length - 2 : Math.min(first, RESOLUTIONS.length - 2))) {
      const hulls = decompose(R, positions, indices, resolution);
      if (!hulls) continue;
      const solid = hulls.map((h) => ({ h, v: measure.volume(h) })).filter(({ v }) => v > 1e-3);
      const volumeRatio = solid.reduce((sum, { v }) => sum + v, 0) / volume;
      const shape: CollisionShape = { hulls: solid.map(({ h }) => h), min, max, volumeRatio };
      if (solid.length > 0 && (!best || volumeRatio > best.volumeRatio)) best = shape;
      if (volumeRatio >= MIN_COVERAGE) return sliced(shape);
    }
    return best ? sliced(best) : single();
  } finally {
    measure.free();
  }
}

/** Rapier's V-HACD with exact hulls: parts lie on the mesh's own surface, so flat undersides stay flat and level. */
function decompose(R: Rapier, positions: Float32Array, indices: Uint32Array, resolution: number): Float32Array[] | null {
  try {
    const desc = R.ColliderDesc.convexDecomposition(positions, indices, {
      resolution,
      concavity: 0.001,
      maxConvexHulls: MAX_PARTS,
      planeDownsampling: 8,
      convexHullDownsampling: 8,
    });
    const compound = desc?.shape as unknown as { shapes: Array<{ vertices: Float32Array }> } | undefined;
    return compound ? compound.shapes.map((s) => thinOut(Float32Array.from(s.vertices), PART)) : null;
  } catch {
    // Parry can panic on slivers at some resolutions (seen at 256). The module stays usable; another resolution works.
    return null;
  }
}

/** Keeps the points furthest out in many directions; the extents along the axes stay exact to a hair. */
function thinOut(points: Float32Array, { max, ring, spiral }: typeof WHOLE): Float32Array {
  const n = points.length / 3;
  if (n <= max) return Float32Array.from(points);
  const keep = new Set<number>();
  for (const [x, y, z] of directions(ring, spiral)) {
    let best = -Infinity, at = 0;
    for (let i = 0; i < n; i++) {
      const d = points[i * 3] * x + points[i * 3 + 1] * y + points[i * 3 + 2] * z;
      if (d > best) {
        best = d;
        at = i;
      }
    }
    keep.add(at);
  }
  return Float32Array.from([...keep].flatMap((i) => [points[i * 3], points[i * 3 + 1], points[i * 3 + 2]]));
}

/**
 * Rings of directions just off each axis pick out the corners of flat faces
 * square to it (a foot, a rim); a spiral over the sphere covers the rest.
 */
function directions(ring: number, spiral: number): Vec3[] {
  const dirs: Vec3[] = [];
  for (let axis = 0; axis < 3; axis++) {
    for (const sign of [1, -1]) {
      for (let i = 0; i < ring; i++) {
        const a = (i / ring) * Math.PI * 2;
        const d: Vec3 = [0, 0, 0];
        d[axis] = sign;
        d[(axis + 1) % 3] = 0.001 * Math.cos(a);
        d[(axis + 2) % 3] = 0.001 * Math.sin(a);
        dirs.push(d);
      }
    }
  }
  for (let i = 0; i < spiral; i++) {
    const z = 1 - (2 * (i + 0.5)) / spiral, r = Math.sqrt(1 - z * z), a = i * Math.PI * (3 - Math.sqrt(5));
    dirs.push([r * Math.cos(a), r * Math.sin(a), z]);
  }
  return dirs;
}

/**
 * Flat faces with more corners than this are cut up. Rapier 0.21 keeps at most four contact
 * corners per face and drops the rest, so a hexagonal column would stand on four of its six
 * corners and tip over at half the right angle.
 */
const MAX_FACE_CORNERS = 4;
/**
 * Each slice has one edge of the face, so its own base is a triangle: Rapier can take a base of
 * four corners for two triangles and use only one of them. On finely divided circles a slice
 * spans this angle instead; a corner lost within it moves the edge by under 2%.
 */
const SLICE_ANGLE = Math.PI / 8 - 1e-6;

/** Tells whether a face lies on the outside of everything, so that it can stand flat on the table. */
export type Outside = (normal: Vec3, point: Vec3) => boolean;

export function outsideOf(parts: Float32Array[]): Outside {
  let size = 0;
  for (const p of parts) for (let i = 0; i < p.length; i++) size = Math.max(size, Math.abs(p[i] - parts[0][i % 3]));
  const slack = Math.max(0.01, 5e-4 * size);
  return (normal, point) => {
    const limit = dot(normal, point) + slack;
    return parts.every((p) => {
      for (let i = 0; i < p.length; i += 3) if (normal[0] * p[i] + normal[1] * p[i + 1] + normal[2] * p[i + 2] > limit) return false;
      return true;
    });
  };
}

/**
 * Cuts a convex part into slices, like a cake, wherever a flat face that can stand on the
 * table has too many corners. The slices fill it exactly.
 */
export function sliceRoundFaces(R: Rapier, points: Float32Array, outside: Outside, done: Vec3[] = []): Float32Array[] {
  const face = done.length < 3 ? roundFace(R, points, (normal, point) => outside(normal, point) && !done.some((d) => Math.abs(dot(d, normal)) > 0.999)) : undefined;
  if (!face) return [points];
  const { hull, normal, corners } = face;
  const center: Vec3 = [0, 0, 0];
  for (const c of corners) for (let k = 0; k < 3; k++) center[k] += c[k] / corners.length;
  // Angles around the face's normal.
  const u = unit(cross(normal, Math.abs(normal[0]) < 0.8 ? [1, 0, 0] : [0, 1, 0])), v = cross(normal, u);
  const angles = corners.map((c) => Math.atan2(dot(sub(c, center), v), dot(sub(c, center), u))).sort((a, b) => a - b);
  const cuts = [angles[0]];
  for (let i = 1; i < angles.length; i++) {
    const next = angles[i + 1] ?? angles[0] + 2 * Math.PI;
    if (angles[i] - cuts[cuts.length - 1] >= SLICE_ANGLE || next - cuts[cuts.length - 1] > 2.6) cuts.push(angles[i]);
  }
  const tip = axisCrossings(hull, center, normal);
  const slices: Float32Array[] = [];
  for (let i = 0; i < cuts.length; i++) {
    // The two cutting planes, as directions pointing into the slice.
    const planes = [[cuts[i], 1], [cuts[i + 1] ?? cuts[0] + 2 * Math.PI, -1]].map(
      ([angle, side]) => [0, 1, 2].map((k) => side * (v[k] * Math.cos(angle) - u[k] * Math.sin(angle))) as Vec3,
    );
    const inside = (p: Vec3) => planes.every((plane) => dot(sub(p, center), plane) > -1e-3);
    const kept = [...tip, ...hull.vertices.filter(inside)];
    for (const [a, b] of hull.edges) {
      for (const plane of planes) {
        const da = dot(sub(a, center), plane), db = dot(sub(b, center), plane);
        if (Math.min(da, db) > -1e-3 || Math.max(da, db) < 1e-3) continue;
        const p = [0, 1, 2].map((k) => a[k] + ((b[k] - a[k]) * da) / (da - db)) as Vec3;
        if (inside(p)) kept.push(p);
      }
    }
    const distinct = [...new Map(kept.map((p) => [p.map((c) => Math.round(c * 200)).join(), p])).values()];
    if (distinct.length >= 4) slices.push(...sliceRoundFaces(R, Float32Array.from(distinct.flat()), outside, [...done, normal]));
  }
  return slices.length > 0 ? slices : [points];
}

interface Hull {
  vertices: Vec3[];
  triangles: Vec3[][];
  /** Real edges only, not the seams between the triangles of a flat face. */
  edges: Array<[Vec3, Vec3]>;
}

/** The hull's surface, and its flat face with the most corners if that is too many. Only faces that `matters` count. */
function roundFace(R: Rapier, points: Float32Array, matters: Outside): { hull: Hull; normal: Vec3; corners: Vec3[] } | undefined {
  if (points.length / 3 <= MAX_FACE_CORNERS) return undefined;
  const world = new R.World({ x: 0, y: 0, z: 0 });
  try {
    const desc = R.ColliderDesc.convexHull(points);
    if (!desc) return undefined;
    const collider = world.createCollider(desc);
    const p = collider.vertices(), idx = collider.indices();
    if (!idx) return undefined;
    const vertices = Array.from({ length: p.length / 3 }, (_, i): Vec3 => [p[i * 3], p[i * 3 + 1], p[i * 3 + 2]]);
    const size = Math.max(...vertices.map((q) => Math.hypot(...sub(q, vertices[0]))));
    const triangles: Vec3[][] = [];
    const edges: Hull["edges"] = [];
    const open = new Map<string, Vec3>(); // edge → normal of the first triangle seen on it
    let best: { normal: Vec3; corners: Vec3[] } | undefined;
    const seen = new Set<string>();
    for (let t = 0; t < idx.length; t += 3) {
      const corner = [idx[t], idx[t + 1], idx[t + 2]];
      const [a, b, c] = corner.map((i) => vertices[i]);
      const n = cross(sub(b, a), sub(c, a));
      if (Math.hypot(...n) < 1e-6) continue;
      const normal = unit(n);
      triangles.push([a, b, c]);
      for (let k = 0; k < 3; k++) {
        const i = corner[k], j = corner[(k + 1) % 3], key = i < j ? `${i},${j}` : `${j},${i}`;
        const other = open.get(key);
        if (!other) open.set(key, normal);
        else if (dot(other, normal) < 1 - 1e-7) edges.push([vertices[i], vertices[j]]);
      }
      const key = normal.map((x) => x.toFixed(2)).join();
      if (seen.has(key)) continue;
      seen.add(key);
      const corners = vertices.filter((q) => dot(sub(q, a), normal) > -0.002);
      if (corners.length <= (best?.corners.length ?? MAX_FACE_CORNERS)) continue;
      // Nothing stands on the tiny flat spot at a sphere's pole.
      if (Math.max(...corners.map((q) => Math.hypot(...sub(q, corners[0])))) < 0.05 * size) continue;
      if (matters(normal, a)) best = { normal, corners };
    }
    return best && { hull: { vertices, triangles, edges }, ...best };
  } catch {
    return undefined;
  } finally {
    world.free();
  }
}

/** Where a line through the hull enters and leaves it. */
function axisCrossings({ triangles }: Hull, origin: Vec3, direction: Vec3): Vec3[] {
  let from = Infinity, to = -Infinity;
  for (const [a, b, c] of triangles) {
    const e1 = sub(b, a), e2 = sub(c, a), p = cross(direction, e2), det = dot(e1, p);
    if (Math.abs(det) < 1e-9) continue;
    const s = sub(origin, a), q = cross(s, e1);
    const x = dot(s, p) / det, y = dot(direction, q) / det;
    if (x < -1e-6 || y < -1e-6 || x + y > 1 + 1e-6) continue;
    const at = dot(e2, q) / det;
    from = Math.min(from, at);
    to = Math.max(to, at);
  }
  return Number.isFinite(from) ? [from, to].map((at) => origin.map((o, k) => o + direction[k] * at) as Vec3) : [origin];
}

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (v: Vec3): Vec3 => v.map((x) => x / Math.hypot(...v)) as Vec3;

/** Volume of the hull around some points, as Rapier sees it. */
class HullMeter {
  private readonly world;
  private readonly R: Rapier;
  constructor(R: Rapier) {
    this.R = R;
    this.world = new R.World({ x: 0, y: 0, z: 0 });
  }
  volume(points: Float32Array): number {
    try {
      const desc = this.R.ColliderDesc.convexHull(points);
      if (!desc) return 0;
      const collider = this.world.createCollider(desc);
      const v = collider.volume();
      this.world.removeCollider(collider, false);
      return Number.isFinite(v) ? v : 0;
    } catch {
      return 0; // flat or degenerate
    }
  }
  free(): void {
    this.world.free();
  }
}
