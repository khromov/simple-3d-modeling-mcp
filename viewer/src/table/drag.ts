/**
 * Where a held point should go for a pointer position. Plain vector maths, no
 * three.js, so the tests can run it in Node.
 */

import type { Vec3 } from "../../../src/lab/types.js";

export interface Ray {
  origin: Vec3;
  /** Unit length. */
  direction: Vec3;
}

/** lift = the hand moves in the plane of the screen; slide = it stays at the height where it took hold. */
export type DragStyle = "lift" | "slide";

export interface DragStart {
  /** Where the thing was taken hold of. */
  point: Vec3;
  /** The camera's viewing direction at that moment, unit length. */
  view: Vec3;
}

/** How far from the middle of the table a hand reaches, mm: a bit past the edges, and well above it. */
const REACH: Vec3 = [900, 650, 900];
/**
 * A ray that runs level, or away from the level plane, meets it nowhere: it counts as this steep, which puts the
 * place far out of reach. It must not be more than that: a camera almost level with the held point sees
 * that point along a ray nearly as flat, and has to get the place where the ray really meets the plane.
 */
const LEVEL = 1e-6;

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const along = ({ origin, direction }: Ray, t: number): Vec3 => [origin[0] + t * direction[0], origin[1] + t * direction[1], origin[2] + t * direction[2]];

/**
 * Up lifts, sideways moves sideways, and down never presses the thing into the
 * table: below the height it was taken at, the pointer draws it across the
 * table toward the viewer instead. The two planes meet at that height, so the
 * switch is seamless.
 *
 * The camera can also be below the point that is held: the top of a tall part,
 * or a view from under the table's edge. The level plane is then seen from
 * underneath, and a pointer going down finds no place on it toward the viewer,
 * so the thing stays in the plane of the screen and is only kept from sinking.
 */
export function dragTarget(ray: Ray, start: DragStart, style: DragStyle): Vec3 {
  /** How far the held point is above the camera; negative when the camera looks down on it. */
  const above = start.point[2] - ray.origin[2];
  if (style === "lift") {
    const facing = dot(ray.direction, start.view);
    if (facing > 1e-3) {
      const from: Vec3 = [start.point[0] - ray.origin[0], start.point[1] - ray.origin[1], start.point[2] - ray.origin[2]];
      const hit = along(ray, dot(from, start.view) / facing);
      if (hit[2] >= start.point[2] || above > 0) return inReach(hit, start.point[2]);
    }
  }
  if (above === 0) return [...start.point]; // seen exactly edge-on, the whole plane is under the pointer
  // Toward the plane, at least a little: a ray that runs level or away from it gets a place far off, which inReach() brings back.
  const slope = above > 0 ? Math.max(ray.direction[2], LEVEL) : Math.min(ray.direction[2], -LEVEL);
  const hit = along(ray, above / slope);
  hit[2] = start.point[2];
  return inReach(hit, start.point[2]);
}

function inReach([x, y, z]: Vec3, floor: number): Vec3 {
  const clamp = (v: number, limit: number) => Math.min(limit, Math.max(-limit, v));
  return [clamp(x, REACH[0]), clamp(y, REACH[1]), Math.min(Math.max(z, floor), Math.max(REACH[2], floor))];
}
