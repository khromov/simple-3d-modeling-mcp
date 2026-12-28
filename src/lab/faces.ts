/**
 * Turns a face selector ("the top side", "the face I clicked", "everything in
 * this box") into a piece of the model's surface, cut to the selection.
 */

import { UserError } from "../errors.js";
import { facingOutward, weldVertices, type Mesh } from "../geometry/mesh.js";
import { computeStats } from "../geometry/stats.js";
import type { FaceRegion, FaceSelector, Side, Vec3 } from "./types.js";

/** Axis and direction of each side, matching the camera presets (front looks at -Y). */
const SIDES: Record<Side, { axis: 0 | 1 | 2; sign: 1 | -1 }> = {
  left: { axis: 0, sign: -1 },
  right: { axis: 0, sign: 1 },
  front: { axis: 1, sign: -1 },
  back: { axis: 1, sign: 1 },
  bottom: { axis: 2, sign: -1 },
  top: { axis: 2, sign: 1 },
};

/** Triangles within this angle of each other count as one flat face. */
const FLAT_COS = Math.cos((1 * Math.PI) / 180);
/** Neighbouring facets up to this angle apart count as one curved face ($fn = 12 gives 30°). */
const CURVE_COS = Math.cos((31 * Math.PI) / 180);
/** A flat face this many times bigger than its smooth neighbours is a real flat face, not a facet of a curve. */
const FACET_RATIO = 3;
/** Sides of the polygon that stands in for a round patch. */
const PATCH_SIDES = 24;

type Polygon = Vec3[];
/** Keeps the points p with n · p <= d. */
interface Plane {
  n: Vec3;
  d: number;
}

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const length = (a: Vec3): number => Math.hypot(a[0], a[1], a[2]);

/** Per-triangle corners, unit normals and areas. */
class Surface {
  readonly count: number;
  readonly normals: Vec3[] = [];
  readonly areas: Float64Array;

  constructor(readonly mesh: Mesh) {
    this.count = mesh.indices.length / 3;
    this.areas = new Float64Array(this.count);
    for (let t = 0; t < this.count; t++) {
      const [a, b, c] = this.corners(t);
      const n = cross(sub(b, a), sub(c, a));
      const l = length(n);
      this.areas[t] = l / 2;
      this.normals.push(l > 0 ? [n[0] / l, n[1] / l, n[2] / l] : [0, 0, 0]);
    }
  }

  corners(t: number): [Vec3, Vec3, Vec3] {
    const { positions: p, indices } = this.mesh;
    const at = (k: number): Vec3 => {
      const v = indices[t * 3 + k] * 3;
      return [p[v], p[v + 1], p[v + 2]];
    };
    return [at(0), at(1), at(2)];
  }
}

export function resolveFaces(model: Mesh, selector: FaceSelector): FaceRegion {
  const mesh = facingOutward(model);
  if (mesh.indices.length === 0) throw new UserError("The model has no surface to select.");
  if ("side" in selector) return selectSide(new Surface(mesh), selector.side);
  if ("point" in selector) return selectPoint(new Surface(weldVertices(mesh)), selector.point, selector.radius);
  return selectBox(new Surface(mesh), selector.box.min, selector.box.max);
}

function selectSide(s: Surface, side: Side): FaceRegion {
  const { axis, sign } = SIDES[side];
  const { min, max, size } = computeStats(s.mesh);
  const level = sign > 0 ? max[axis] : min[axis];
  const diagonal = Math.max(length(size), 1e-6);

  // Flat faces lying on that side of the bounding box; a rounded side has none, so take the cap nearest to it.
  for (const [depth, facing] of [[diagonal * 1e-4, FLAT_COS], [size[axis] * 0.02, 0.5]]) {
    const picked: Polygon[] = [];
    const limit: Plane = { n: axisVector(axis, -sign), d: -sign * level + depth };
    for (let t = 0; t < s.count; t++) {
      if (s.normals[t][axis] * sign < facing) continue;
      const cut = clip(s.corners(t), [limit]);
      if (cut) picked.push(cut);
    }
    if (picked.length > 0) return region(picked);
  }
  throw new UserError(`The model has no surface facing its ${side} side. Pick a point or a box instead.`);
}

function selectBox(s: Surface, min: Vec3, max: Vec3): FaceRegion {
  // A box drawn exactly along a face should catch that face despite rounding.
  const slack = Math.max(length(computeStats(s.mesh).size), 1) * 1e-5;
  const planes: Plane[] = [];
  for (const axis of [0, 1, 2] as const) {
    if (min[axis] > max[axis]) throw new UserError(`The box is inside out on ${"XYZ"[axis]}: min ${min[axis]} is above max ${max[axis]}.`);
    planes.push({ n: axisVector(axis, 1), d: max[axis] + slack }, { n: axisVector(axis, -1), d: -min[axis] + slack });
  }
  // A flat box on the bottom also shaves a line as thin as the slack off the side walls. Those lines carry next
  // to no area, but as a resting support they would hold the part sideways, so they are left out.
  const isLine = (poly: Polygon) => polygonArea(poly) < 10 * slack * length(extentOf(poly));
  const picked: Polygon[] = [];
  let lines = 0;
  for (let t = 0; t < s.count; t++) {
    const cut = clip(s.corners(t), planes);
    if (!cut) continue;
    if (isLine(cut)) lines++;
    else picked.push(cut);
  }
  if (picked.length === 0 && lines > 0) {
    // E.g. the top moved from z = 5 to z = 8 since the box was drawn.
    const b = computeStats(s.mesh);
    throw new UserError(`The box ${fmt(min)} to ${fmt(max)} only touches an edge of the model, not a face. Did the model change? It now spans ${fmt(b.min)} to ${fmt(b.max)}.`);
  }
  if (picked.length === 0) {
    const b = computeStats(s.mesh);
    throw new UserError(`No surface inside the box ${fmt(min)} to ${fmt(max)}. The model spans ${fmt(b.min)} to ${fmt(b.max)}.`);
  }
  return region(picked);
}

function selectPoint(s: Surface, point: Vec3, radius?: number): FaceRegion {
  let seed = -1;
  let best = Infinity;
  for (let t = 0; t < s.count; t++) {
    if (s.areas[t] === 0) continue;
    const d = distanceToTriangle(point, s.corners(t));
    if (d < best) {
      best = d;
      seed = t;
    }
  }
  if (seed < 0) throw new UserError("The model has no surface to select.");
  const { size, min, max } = computeStats(s.mesh);
  if (best > Math.max(length(size) * 0.05, 1)) {
    throw new UserError(`${fmt(point)} is ${best.toFixed(1)} mm away from the model, which spans ${fmt(min)} to ${fmt(max)}.`);
  }

  const face = growFace(s, seed);
  if (radius === undefined) return region(face.map((t) => s.corners(t)));

  // A round patch: cut with a many-sided prism standing on the clicked spot.
  const n = s.normals[seed];
  const u = unit(cross(n, Math.abs(n[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0]));
  const v = cross(n, u);
  // Same area as the circle, so that a pressure on the patch is what the user expects.
  const step = (2 * Math.PI) / PATCH_SIDES;
  const apothem = radius * Math.sqrt(Math.PI / (PATCH_SIDES * Math.tan(step / 2)));
  const prism: Plane[] = Array.from({ length: PATCH_SIDES }, (_, i) => {
    const c = Math.cos(i * step), sn = Math.sin(i * step);
    const side: Vec3 = [c * u[0] + sn * v[0], c * u[1] + sn * v[1], c * u[2] + sn * v[2]];
    return { n: side, d: dot(side, point) + apothem };
  });
  // On a curved face, keep the prism from also reaching the far side: nothing deeper than the patch is wide,
  // and nothing that looks the other way, which is all that keeps a patch off the back of a thin rod.
  prism.push({ n: [-n[0], -n[1], -n[2]], d: -dot(n, point) + radius + best });
  const picked = face.filter((t) => dot(s.normals[t], n) > 1e-6).map((t) => clip(s.corners(t), prism)).filter((p) => p !== null);
  if (picked.length === 0) throw new UserError(`The ${radius} mm spot at ${fmt(point)} lies beside the face nearest to it, ${best.toFixed(1)} mm away. Move it onto the model or make it larger.`);
  return region(picked);
}

/** The flat face around `seed`, or the whole curved face when `seed` is one facet of a curve. */
function growFace(s: Surface, seed: number): number[] {
  const { indices } = s.mesh;
  const byEdge = new Map<string, number[]>();
  const edgeKey = (a: number, b: number) => (a < b ? `${a},${b}` : `${b},${a}`);
  for (let t = 0; t < s.count; t++) {
    for (let k = 0; k < 3; k++) {
      const key = edgeKey(indices[t * 3 + k], indices[t * 3 + ((k + 1) % 3)]);
      const list = byEdge.get(key);
      if (list) list.push(t);
      else byEdge.set(key, [t]);
    }
  }
  const neighbours = (t: number): number[] =>
    [0, 1, 2].flatMap((k) => byEdge.get(edgeKey(indices[t * 3 + k], indices[t * 3 + ((k + 1) % 3)]))!.filter((o) => o !== t));

  const facetOf = new Map<number, { triangles: number[]; area: number; next: Set<number> }>();
  /** The flat piece `start` belongs to, plus the triangles just across its edges. */
  const facet = (start: number) => {
    const known = facetOf.get(start);
    if (known) return known;
    const found = { triangles: [start], area: 0, next: new Set<number>() };
    facetOf.set(start, found);
    for (let i = 0; i < found.triangles.length; i++) {
      const t = found.triangles[i];
      found.area += s.areas[t];
      for (const o of neighbours(t)) {
        if (facetOf.get(o) === found) continue;
        // Slivers have no usable normal: let them join whatever they touch.
        if (!facetOf.has(o) && (s.areas[o] === 0 || dot(s.normals[start], s.normals[o]) >= FLAT_COS)) {
          facetOf.set(o, found);
          found.triangles.push(o);
        } else if (dot(s.normals[t], s.normals[o]) >= CURVE_COS) {
          found.next.add(o);
        }
      }
    }
    return found;
  };

  const first = facet(seed);
  const smooth = [...first.next].map(facet);
  if (smooth.length === 0 || first.area > FACET_RATIO * Math.max(...smooth.map((f) => f.area))) return first.triangles;

  const taken = new Set([first]);
  for (const f of taken) {
    for (const o of f.next) {
      const g = facet(o);
      if (g.area <= FACET_RATIO * first.area) taken.add(g);
    }
  }
  return [...taken].flatMap((f) => f.triangles);
}

/** Cuts a convex polygon down to the inside of all planes; null when nothing is left. */
function clip(polygon: Polygon, planes: Plane[]): Polygon | null {
  let poly = polygon;
  for (const { n, d } of planes) {
    const out: Polygon = [];
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i], b = poly[(i + 1) % poly.length];
      const da = dot(n, a) - d, db = dot(n, b) - d;
      if (da <= 0) out.push(a);
      if (da < 0 !== db < 0 && da !== 0 && db !== 0) {
        const f = da / (da - db);
        out.push([a[0] + f * (b[0] - a[0]), a[1] + f * (b[1] - a[1]), a[2] + f * (b[2] - a[2])]);
      }
    }
    if (out.length < 3) return null;
    poly = out;
  }
  return poly;
}

function region(polygons: Polygon[]): FaceRegion {
  const positions: number[] = [];
  let area = 0;
  const center: Vec3 = [0, 0, 0];
  const normal: Vec3 = [0, 0, 0];
  for (const poly of polygons) {
    for (let i = 1; i + 1 < poly.length; i++) {
      const a = poly[0], b = poly[i], c = poly[i + 1];
      const n = cross(sub(b, a), sub(c, a));
      const half = length(n) / 2;
      if (half <= 1e-12) continue;
      positions.push(...a, ...b, ...c);
      area += half;
      for (let k = 0; k < 3; k++) {
        center[k] += (half * (a[k] + b[k] + c[k])) / 3;
        normal[k] += n[k] / 2;
      }
    }
  }
  if (area <= 0) throw new UserError("The selection touches the model but covers no area. Make it larger.");
  const l = length(normal);
  return {
    positions,
    area,
    center: [center[0] / area, center[1] / area, center[2] / area],
    normal: l > area * 1e-3 ? [normal[0] / l, normal[1] / l, normal[2] / l] : [0, 0, 0],
  };
}

function polygonArea(poly: Polygon): number {
  let area = 0;
  for (let i = 1; i + 1 < poly.length; i++) area += length(cross(sub(poly[i], poly[0]), sub(poly[i + 1], poly[0]))) / 2;
  return area;
}

function extentOf(poly: Polygon): Vec3 {
  const size = (k: 0 | 1 | 2) => Math.max(...poly.map((p) => p[k])) - Math.min(...poly.map((p) => p[k]));
  return [size(0), size(1), size(2)];
}

/** Distance from a point to a triangle (Ericson, Real-Time Collision Detection, 5.1.5). */
function distanceToTriangle(p: Vec3, [a, b, c]: [Vec3, Vec3, Vec3]): number {
  const ab = sub(b, a), ac = sub(c, a), ap = sub(p, a);
  const at = (v: number, w: number) => length(sub(ap, [v * ab[0] + w * ac[0], v * ab[1] + w * ac[1], v * ab[2] + w * ac[2]]));
  const d1 = dot(ab, ap), d2 = dot(ac, ap);
  if (d1 <= 0 && d2 <= 0) return at(0, 0);
  const bp = sub(p, b), d3 = dot(ab, bp), d4 = dot(ac, bp);
  if (d3 >= 0 && d4 <= d3) return at(1, 0);
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) return at(d1 / (d1 - d3), 0);
  const cp = sub(p, c), d5 = dot(ab, cp), d6 = dot(ac, cp);
  if (d6 >= 0 && d5 <= d6) return at(0, 1);
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) return at(0, d2 / (d2 - d6));
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const w = (d4 - d3) / (d4 - d3 + (d5 - d6));
    return at(1 - w, w);
  }
  const sum = va + vb + vc;
  return at(vb / sum, vc / sum);
}

function axisVector(axis: 0 | 1 | 2, value: number): Vec3 {
  const v: Vec3 = [0, 0, 0];
  v[axis] = value;
  return v;
}

function unit(a: Vec3): Vec3 {
  const l = length(a);
  return [a[0] / l, a[1] / l, a[2] / l];
}

function fmt(v: Vec3): string {
  return `[${v.map((x) => Math.round(x * 100) / 100).join(", ")}]`;
}
