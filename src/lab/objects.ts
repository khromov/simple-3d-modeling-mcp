/**
 * Objects shown together with the model: a phone in its case, a plant in its
 * pot, the other half of a hinge. They are never part of the model, its export
 * or its force test.
 */

import type { Engine } from "../engine/types.js";
import { isDefaultColor, type Mesh } from "../geometry/mesh.js";
import { computeStats } from "../geometry/stats.js";
import { writeOff } from "../geometry/writers.js";
import { findSpot, footprintAt, GAP, type Footprint } from "../physics/spots.js";
import { eulerRotation, TABLE, toWorld } from "../physics/world.js";
import { DEFAULT_PRINT, resolveMaterial } from "./materials.js";
import type { MassProperties, PrintSettings, Vec3 } from "./types.js";
import { massProperties, voxelize } from "./voxelize.js";

export interface PlacedObject {
  name: string;
  /** Identifies shape and position, but for things that go {@link anywhere}: they keep it when they are moved. */
  key: string;
  /** Which entry of the call it was made from. Copies of one thing share it, and with it shape, colour and weight. */
  entry: number;
  /** Hex colour that stands for it in lists: that of most of its faces. */
  color: string;
  /** In the model's coordinates. */
  mesh: Mesh;
  /** With the print settings it was last asked for. */
  mass: MassProperties;
  /** Real weight in grams when it was given. Otherwise it is printed like the model: ask {@link massOf}. */
  grams?: number;
  /** Moves with the model, as if held by it; otherwise it lies on the table as a thing of its own. */
  held: boolean;
  /** Loose, and nobody said where it belongs: any free place on the table will do. {@link layOut} finds one. */
  anywhere: boolean;
  /** Volume shared with the model, mm³. Undefined until checked, null when it cannot be. */
  overlap?: number | null;
  /** Why the viewer's table cannot take it. Undefined until checked, null when it can. */
  tableProblem?: string | null;
}

export const OBJECT_COLORS = ["#4a6fa5", "#5f6b73", "#3f8f6b", "#a3546b", "#8a6fb0", "#b08a3e"];
const MASS_CELLS = 20_000;

/** Turns a mesh like OpenSCAD's rotate(), then moves it, and paints what has no colour yet. */
export function placeMesh(mesh: Mesh, position: Vec3, rotation: Vec3, color: string): Mesh {
  const pose = { position, rotation: eulerRotation(rotation) };
  const positions = new Float32Array(mesh.positions.length);
  for (let i = 0; i < positions.length; i += 3) positions.set(toWorld(pose, [mesh.positions[i], mesh.positions[i + 1], mesh.positions[i + 2]]), i);
  const triangles = mesh.indices.length / 3;
  const [r, g, b] = [1, 3, 5].map((k) => parseInt(color.slice(k, k + 2), 16));
  const colors = mesh.colors ? mesh.colors.slice() : new Uint8Array(triangles * 4);
  for (let t = 0; t < triangles * 4; t += 4) {
    // A face without a colour of its own can still be see-through: color(alpha = 0.3).
    if (!mesh.colors) colors.set([r, g, b, 255], t);
    else if (isDefaultColor(colors[t], colors[t + 1], colors[t + 2])) colors.set([r, g, b], t);
  }
  return { positions, indices: mesh.indices, colors };
}

/** Seen from the front and a little from the right, as the viewer looks at its table at first. */
const VIEW: [number, number] = [-0.42, 0.95];

/**
 * Gives what goes {@link PlacedObject.anywhere} a free place beside the model, standing on the same level. The rest
 * stays where it is. To be done again for every version of the model: a larger one can need the room.
 */
export function layOut(model: Mesh, objects: PlacedObject[]): PlacedObject[] {
  if (!objects.some((o) => o.anywhere)) return objects;
  const ground = computeStats(model);
  // The model stands in the middle of the table.
  const [cx, cy] = ground.center;
  const taken = [model, ...objects.filter((o) => !o.anywhere).map((o) => o.mesh)].map((mesh): Footprint => {
    const { min, max } = computeStats(mesh);
    return { min: [min[0] - cx, min[1] - cy], max: [max[0] - cx, max[1] - cy] };
  });
  return objects.map((o) => {
    if (!o.anywhere) return o;
    const { min, size, center } = computeStats(o.mesh);
    const area: [number, number] = [size[0], size[1]];
    // When the table is full, or too small for the model, on to the right of everything.
    const at = findSpot(area, taken, [0, 0], VIEW, TABLE) ?? [Math.max(...taken.map((t) => t.max[0])) + GAP + area[0] / 2, 0];
    taken.push(footprintAt(at, area));
    return moveObject(o, [cx + at[0] - center[0], cy + at[1] - center[1], ground.min[2] - min[2]]);
  });
}

function moveObject(o: PlacedObject, by: Vec3): PlacedObject {
  return {
    ...o,
    mesh: { ...o.mesh, positions: o.mesh.positions.map((v, i) => v + by[i % 3]) },
    mass: { ...o.mass, center: o.mass.center.map((v, k) => v + by[k]) as Vec3 },
    overlap: undefined,
  };
}

/** The colour of most faces, as hex. */
export function mainColor(mesh: Mesh): string {
  const counts = new Map<string, number>();
  const c = mesh.colors ?? new Uint8Array();
  for (let t = 0; t < c.length; t += 4) {
    const hex = `#${[c[t], c[t + 1], c[t + 2]].map((v) => v.toString(16).padStart(2, "0")).join("")}`;
    counts.set(hex, (counts.get(hex) ?? 0) + 1);
  }
  return [...counts].reduce((best, next) => (next[1] > best[1] ? next : best), ["#808080", 0] as [string, number])[0];
}

/** Evenly dense with a given weight, or else printed with the given settings. */
export function objectMass(mesh: Mesh, print: PrintSettings, grams?: number): MassProperties {
  const settings = grams === undefined ? print : { ...DEFAULT_PRINT, infill: 100 };
  const m = massProperties(voxelize(mesh, settings, { maxCells: MASS_CELLS }), resolveMaterial(settings), settings);
  if (grams === undefined || m.mass === 0) return m;
  const f = grams / 1000 / m.mass;
  return { ...m, mass: m.mass * f, inertia: m.inertia.map((v) => v * f) as MassProperties["inertia"] };
}

const weighedWith = new WeakMap<PlacedObject, string>();

/** What an object weighs: as given, or as if printed with these settings. */
export function massOf(object: PlacedObject, print: PrintSettings): MassProperties {
  if (object.grams !== undefined) return object.mass;
  const settings = JSON.stringify(print);
  if (weighedWith.get(object) !== settings) {
    object.mass = objectMass(object.mesh, print);
    weighedWith.set(object, settings);
  }
  return object.mass;
}

/** How much two meshes cut into each other, in mm³; null when OpenSCAD cannot tell (e.g. a mesh that is not closed). */
export async function overlapVolume(engine: Engine, a: Mesh, b: Mesh): Promise<number | null> {
  const [p, q] = [computeStats(a), computeStats(b)];
  if ([0, 1, 2].some((k) => p.max[k] <= q.min[k] || q.max[k] <= p.min[k])) return 0;
  const code = 'intersection() { import("model.off"); import("object.off"); }\n';
  const plain = (mesh: Mesh) => writeOff({ positions: mesh.positions, indices: mesh.indices });
  const r = await engine.computeMesh({
    code, deps: [], hash: "overlap",
    files: [{ name: "model.off", data: plain(a) }, { name: "object.off", data: plain(b) }],
  });
  if (r.ok && r.mesh) return computeStats(r.mesh).volume;
  return r.log.errors.concat(r.log.warnings).some((e) => /top level object is empty|no geometry/i.test(e)) && !r.log.errors.some((e) => /not closed|manifold|import/i.test(e)) ? 0 : null;
}

/**
 * Rounding of touching faces is no collision. It grows with the area in touch, which is at
 * most the surface of the smaller of the two, however large the other one is.
 */
export function collides(overlap: number, model: Mesh, object: Mesh): boolean {
  const [a, b] = [computeStats(model), computeStats(object)];
  return overlap > Math.min(2e-3 * Math.min(a.area, b.area), 0.01 * Math.min(a.volume, b.volume));
}
