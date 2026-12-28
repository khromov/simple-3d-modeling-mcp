/**
 * Table tests without a browser: does it stand, when does it tip or slide,
 * what happens when it is dropped. Each test builds its own small world, so
 * results do not depend on each other and repeat exactly.
 */

import { UserError } from "../errors.js";
import type { Mesh } from "../geometry/mesh.js";
import { DEFAULT_CUT_COLOR, DEFAULT_FACE_COLOR } from "../geometry/mesh.js";
import type { MassProperties, Vec3 } from "../lab/types.js";
import {
  eulerRotation,
  GRAVITY,
  MotionWatch,
  rotate,
  TABLE,
  TableWorld,
  TIMESTEP,
  toWorld,
  type BodyId,
  type CollisionShape,
  type Motion,
  type Pose,
  type Rapier,
} from "./world.js";

export interface PhysicsModel {
  shape: CollisionShape;
  mass: MassProperties;
  /** Friction coefficient on the table (Material.frictionOnWood). */
  friction: number;
  restitution?: number;
}

/** Degrees about X, then Y, then Z, like OpenSCAD's rotate([x, y, z]); turns the model before it is put down. */
type Turned = { rotation?: Vec3 };

/** Directions on the table are degrees from +X (right), counter-clockwise: 90 is +Y, away from the front. */
export function directionName(degrees: number): string {
  const names = ["right (+X)", "back right", "back (+Y)", "back left", "left (-X)", "front left", "front (-Y)", "front right"];
  return names[((Math.round(degrees / 45) % 8) + 8) % 8];
}

// -- Place --------------------------------------------------------------------

/** Corners of a 10 mm cube, standing in for the model that holds a thing. */
const HOLDER = Float32Array.from({ length: 24 }, (_, i) => ((i / 3) >> (i % 3)) & 1 ? 10 : 0);

/**
 * Puts a thing down for a moment. Throws when that is impossible, as the viewer's table would. A thing
 * that is `held` is part of a larger body there, so it does not matter if there is nothing of it to touch.
 */
export function testPlace(R: Rapier, thing: PhysicsModel, opts: Turned & { held?: boolean } = {}): Pose {
  const shape = opts.held ? { ...thing.shape, hulls: [HOLDER, ...thing.shape.hulls] } : thing.shape;
  return onTable(R, { ...thing, shape }, opts, 0, (table, id) => {
    while (table.time < 0.05) table.step();
    return table.pose(id);
  });
}

// -- Stand --------------------------------------------------------------------

/** Degrees: a part that leans over by more than this did not stay as it was put down. */
const FALLEN = 5;

export interface StandResult {
  /** stands = still upright where it was put; shifts = upright, but it slid or turned; falls = leans over by more than 5°. */
  outcome: "stands" | "shifts" | "falls";
  /** Degrees it leans compared with how it was put down. */
  lean: number;
  /** How far its centre of mass moved sideways, mm. */
  moved: number;
  /** Which way it went over, when it falls. */
  fallsToward?: number;
  /** False when it was still moving after 10 s. */
  settled: boolean;
  onTable: boolean;
  pose: Pose;
}

/**
 * Puts the model down and lets go. A perfect simulation would balance a pencil
 * on its tip, so for the first two seconds the table leans by 0.5°, once around.
 */
export function testStand(R: Rapier, model: PhysicsModel, opts: Turned = {}): StandResult {
  return onTable(R, model, opts, 0, (table, id) => {
    const start = table.centerOfMass(id);
    let fallsToward: number | undefined;
    const settled = settle(table, id, 10, () => {
      table.setTilt(table.time < 2 ? 0.5 : 0, table.time * 180);
      if (fallsToward === undefined && table.tilt(id) > 15) fallsToward = leanDirection(table, id, opts);
    }, 2);
    const end = table.centerOfMass(id), lean = table.tilt(id);
    const moved = Math.hypot(end[0] - start[0], end[1] - start[1]);
    const outcome = lean > FALLEN || fallsToward !== undefined ? "falls" : moved > 1 ? "shifts" : "stands";
    return { outcome, lean, moved, fallsToward: outcome === "falls" ? fallsToward : undefined, settled, onTable: table.isOnTable(id), pose: table.pose(id) };
  });
}

// -- Tip ----------------------------------------------------------------------

export interface TipResult {
  /** Downhill direction, degrees from +X. */
  direction: number;
  /** Set when it went over on the level table, before any tilting: degrees it leans where it came to rest. Nothing was measured then. */
  fell?: number;
  /** What happens first as the table is tilted, and at which slope in degrees. Missing when it holds up to 85°. */
  first?: { motion: Motion; angle: number };
  /** Slope at which it falls over if it cannot slide. Missing when it holds up to 85°. */
  tipsAt?: number;
  /** Where it was when it gave way. */
  pose: Pose;
}

/** Flat plates tip at close to 80°, so go a little further. */
export const MAX_SLOPE = 85;

/** Tilts the table slowly until the model slides or falls over, once per direction. */
export function testTip(R: Rapier, model: PhysicsModel, opts: Turned & { directions?: number[] } = {}): TipResult[] {
  const directions = opts.directions ?? [0, 90, 180, 270];
  const fallen = fallsWhenPlaced(R, model, opts);
  if (fallen) return directions.map((direction) => ({ direction, ...fallen }));
  return directions.map((direction) => {
    const real = findSlope(R, model, opts, direction);
    const tipsAt = real.motion === "tips" ? real.angle : findSlope(R, { ...model, friction: 20 }, opts, direction).angle;
    return {
      direction,
      first: real.motion && real.angle !== undefined ? { motion: real.motion, angle: real.angle } : undefined,
      tipsAt,
      pose: real.pose,
    };
  });
}

interface Slope {
  motion?: Motion;
  angle?: number;
  pose: Pose;
}

/** A quick pass (20° per second) to find roughly where it gives way, then a slow one (3° per second) from just below. */
function findSlope(R: Rapier, model: PhysicsModel, opts: Turned, direction: number): Slope {
  const rough = tiltUntilItMoves(R, model, opts, direction, 0, 20);
  if (rough.angle === undefined) return rough;
  return tiltUntilItMoves(R, model, opts, direction, Math.max(0, rough.angle - 5), 3);
}

function tiltUntilItMoves(R: Rapier, model: PhysicsModel, opts: Turned, direction: number, from: number, rate: number): Slope {
  return onTable(R, model, opts, 0, (table, id) => {
    settle(table, id, 1);
    const watch = new MotionWatch(table, id);
    let lastStill = from;
    for (let angle = from; angle < MAX_SLOPE; angle += watch.ready ? rate * TIMESTEP : 0) {
      table.setTilt(angle, direction);
      table.step();
      const motion = watch.check();
      if (watch.still) lastStill = angle;
      if (motion) return { motion, angle: lastStill, pose: table.pose(id) };
    }
    return { pose: table.pose(id) };
  });
}

// -- Push ---------------------------------------------------------------------

export interface PushTestResult {
  /** Degrees from +X. */
  direction: number;
  /** Height of the push above the table, mm. */
  height: number;
  /** Set when it went over before it was pushed: degrees it leans where it came to rest. Nothing was measured then. */
  fell?: number;
  /** Missing when it withstood 20 times its own weight. */
  motion?: Motion;
  /** Force in N just before it gave way, or the largest one tried. */
  newtons: number;
  pose: Pose;
}

/** Pushes level, in line with the centre of mass, with a slowly growing force. */
export function testPush(R: Rapier, model: PhysicsModel, opts: Turned & { direction?: number; height?: number } = {}): PushTestResult {
  const fallen = fallsWhenPlaced(R, model, opts);
  if (fallen) return { direction: opts.direction ?? 0, height: opts.height ?? 0, newtons: 0, ...fallen };
  // As with the slope: a quick push to find roughly how much it takes, then a slow one from just below.
  const rough = pushUntilItMoves(R, model, opts, 0, 1);
  return rough.motion ? pushUntilItMoves(R, model, opts, rough.newtons * 0.8, 1 / 16) : rough;
}

/** `rate` is in body weights per second. */
function pushUntilItMoves(R: Rapier, model: PhysicsModel, opts: Turned & { direction?: number; height?: number }, from: number, rate: number): PushTestResult {
  return onTable(R, model, opts, 0, (table, id) => {
    settle(table, id, 1);
    const { min, max } = table.bounds(id);
    const direction = opts.direction ?? 0;
    const height = opts.height ?? (min[2] + max[2]) / 2;
    if (height > max[2] + 0.5) throw new UserError(`A push ${opts.height} mm above the table misses the part, which is only about ${max[2].toFixed(0)} mm high.`);
    const [x, y] = table.centerOfMass(id);
    const a = (direction * Math.PI) / 180;
    const weight = (table.mass(id) * GRAVITY) / 1000;
    // For a rigid body only the line along which a force acts matters, not the point on it.
    const push = table.push(id, { point: [x, y, height], direction: [Math.cos(a), Math.sin(a), 0], from, rate: weight * rate });
    let force = from;
    while (push.state === "pushing") {
      force = push.force;
      table.step();
    }
    return { direction, height, motion: push.result?.motion, newtons: push.result?.newtons ?? force, pose: table.pose(id) };
  });
}

// -- Drop ---------------------------------------------------------------------

export interface DropResult {
  /** Gap between its lowest point and the table at the start, mm. */
  height: number;
  /** mm/s when it first touches the table. */
  impactSpeed: number;
  /**
   * J, all of which the part and the table have to absorb. There is no peak force here on purpose:
   * it depends on how the plastic gives, which rigid bodies cannot tell.
   */
  impactEnergy: number;
  /** Clear bounces before it came to rest. A rough guide, as bounciness is a guess. */
  bounces: number;
  /** How the model lies in the end, going by its own Z axis. */
  rests: "upright" | "tilted" | "on its side" | "upside down";
  /** Degrees between the model's Z axis and the vertical. */
  lean: number;
  onTable: boolean;
  /** Seconds until it lay still; missing when it still moved after 15 s. */
  settledAfter?: number;
  pose: Pose;
}

export function testDrop(R: Rapier, model: PhysicsModel, opts: Turned & { height: number }): DropResult {
  return onTable(R, model, opts, opts.height, (table, id) => {
    let falling = false, bounces = 0;
    const settled = settle(table, id, 15, undefined, 0, () => {
      const now = table.velocity(id).linear[2];
      // Contacts give a little, so turning around takes a few steps.
      if (now < -50) falling = true;
      else if (now > 50 && falling) {
        falling = false;
        bounces++;
      }
    });
    const pose = table.pose(id);
    const up = rotate(pose.rotation, [0, 0, 1])[2];
    const lean = (Math.acos(Math.max(-1, Math.min(1, up))) * 180) / Math.PI;
    const v = Math.sqrt(2 * GRAVITY * opts.height); // it starts at rest and hits nothing on its way
    return {
      height: opts.height,
      impactSpeed: v,
      impactEnergy: (table.mass(id) * v * v) / 2 / 1e6,
      bounces,
      rests: lean < 5 ? "upright" : lean > 175 ? "upside down" : Math.abs(lean - 90) < 25 ? "on its side" : "tilted",
      lean,
      onTable: table.isOnTable(id),
      settledAfter: settled ? table.time : undefined,
      pose,
    };
  });
}

// -- Picture ------------------------------------------------------------------

const WOOD: Vec3 = [176, 132, 88];

/** The model in its pose on a piece of the table, ready for renderMeshPng(). */
export function tableScene(mesh: Mesh, pose: Pose): Mesh {
  const n = mesh.positions.length / 3, t = mesh.indices.length / 3;
  const positions = new Float32Array((n + 8) * 3);
  const min: Vec3 = [Infinity, Infinity, Infinity], max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < n; i++) {
    const p = toWorld(pose, [mesh.positions[i * 3], mesh.positions[i * 3 + 1], mesh.positions[i * 3 + 2]]);
    positions.set(p, i * 3);
    for (let k = 0; k < 3; k++) {
      min[k] = Math.min(min[k], p[k]);
      max[k] = Math.max(max[k], p[k]);
    }
  }
  // A board around the model, cut off at the real edges of the table; on the floor when it fell off.
  const margin = 0.35 * Math.max(max[0] - min[0], max[1] - min[1], max[2] - min[2]);
  const fell = min[2] < -TABLE.thickness;
  const limit = fell ? [Infinity, Infinity] : [TABLE.width / 2, TABLE.depth / 2];
  const lo = [0, 1].map((k) => Math.max(min[k] - margin, -limit[k]));
  const hi = [0, 1].map((k) => Math.min(max[k] + margin, limit[k]));
  const top = fell ? -TABLE.height : 0, bottom = top - Math.max(margin * 0.08, 0.5);
  for (let i = 0; i < 8; i++) positions.set([i & 1 ? hi[0] : lo[0], i & 2 ? hi[1] : lo[1], i & 4 ? top : bottom], (n + i) * 3);
  const board = [0, 2, 1, 1, 2, 3, 4, 5, 6, 5, 7, 6, 0, 1, 4, 1, 5, 4, 2, 6, 3, 3, 6, 7, 0, 4, 2, 2, 4, 6, 1, 3, 5, 3, 7, 5];
  const indices = new Uint32Array(mesh.indices.length + board.length);
  indices.set(mesh.indices);
  indices.set(board.map((i) => i + n), mesh.indices.length);
  const colors = new Uint8Array((t + 12) * 4);
  if (mesh.colors) colors.set(mesh.colors);
  else for (let i = 0; i < t; i++) colors.set([...DEFAULT_FACE_COLOR, 255], i * 4);
  for (let i = 0; i < 12; i++) colors.set([...WOOD, 255], (t + i) * 4);
  // The green of difference() cuts means nothing here and distracts from the wood.
  for (let i = 0; i < t * 4; i += 4) if (DEFAULT_CUT_COLOR.every((c, k) => colors[i + k] === c)) colors.set(DEFAULT_FACE_COLOR, i);
  return { positions, indices, colors };
}

// -- Shared -------------------------------------------------------------------

function onTable<T>(R: Rapier, model: PhysicsModel, { rotation }: Turned, lift: number, run: (table: TableWorld, id: BodyId) => T): T {
  const table = new TableWorld(R);
  try {
    const id = table.addModel(model.shape, model.mass, {
      friction: model.friction,
      restitution: model.restitution,
      rotation: rotation && eulerRotation(rotation),
      lift,
    });
    return run(table, id);
  } finally {
    table.dispose();
  }
}

/**
 * Tilting and pushing measure when a part at rest gives way. One that goes over by itself on the level table
 * was never at rest as it was put down: measured all the same, the numbers would be those of the part lying
 * where it fell, and would pass for the design's.
 */
function fallsWhenPlaced(R: Rapier, model: PhysicsModel, opts: Turned): { fell: number; pose: Pose } | undefined {
  return onTable(R, model, opts, 0, (table, id) => {
    settle(table, id, 1); // as the measurements start
    if (table.tilt(id) <= FALLEN) return undefined;
    settle(table, id, 10); // on to where it comes to rest, for the report and the picture
    return { fell: table.tilt(id), pose: table.pose(id) };
  });
}

/** Steps until the body has been still for a quarter of a second (true) or time is up (false). */
function settle(table: TableWorld, id: BodyId, seconds: number, before?: () => void, atLeast = 0, after?: () => void): boolean {
  let still = 0;
  while (table.time < seconds) {
    before?.();
    table.step();
    after?.();
    still = table.isStill(id) ? still + TIMESTEP : 0;
    if (still >= 0.25 && table.time >= atLeast) return true;
  }
  return false;
}

function leanDirection(table: TableWorld, id: BodyId, { rotation }: Turned): number {
  const start = rotation ? eulerRotation(rotation) : ([0, 0, 0, 1] as Pose["rotation"]);
  const up = rotate(table.pose(id).rotation, rotate([-start[0], -start[1], -start[2], start[3]], [0, 0, 1]));
  return ((Math.atan2(up[1], up[0]) * 180) / Math.PI + 360) % 360;
}
