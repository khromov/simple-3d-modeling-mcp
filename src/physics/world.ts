/**
 * The table: rigid bodies on a wooden table top, in mm, kg and s, Z up.
 *
 * Shared by the server's headless tests and the viewer page. The Rapier module
 * is passed in (each side loads its own copy) and only its types are imported.
 *
 * What is realistic: mass, balance and inertia (from the voxel model), gravity,
 * sliding and tipping. What is not: parts never bend or break, how high things
 * bounce is a guess per material, and rolling resistance is a small angular
 * damping, because Rapier has none.
 */

import type * as RAPIER from "@dimforge/rapier3d-simd-compat";
import { UserError } from "../errors.js";
import type { MassProperties, Vec3 } from "../lab/types.js";
import { EVERYDAY_OBJECTS, type ObjectKind, type ObjectPart } from "./objects.js";
import { outsideOf, sliceRoundFaces, type CollisionShape } from "./shape.js";

export { EVERYDAY_OBJECTS, type EverydayObject, type ObjectKind, type ObjectPart } from "./objects.js";
export { buildCollisionShape, type CollisionShape, type TriangleMesh } from "./shape.js";

/** The parts of the Rapier module used here; both its default export and its namespace fit. */
export type Rapier = Pick<typeof RAPIER, "World" | "RigidBodyDesc" | "ColliderDesc" | "CoefficientCombineRule">;

/** x, y, z, w (three.js order). */
export type Quat = [number, number, number, number];

/** Takes model coordinates to world coordinates: rotate, then move. */
export interface Pose {
  position: Vec3;
  rotation: Quat;
}

export type BodyId = number;

/** Standard gravity, mm/s². */
export const GRAVITY = 9806.65;
/** Seconds per step. */
export const TIMESTEP = 1 / 480;
/** The table top is centred on x = y = 0 with its surface at z = 0. */
export const TABLE = { width: 1200, depth: 700, thickness: 25, height: 740 } as const;
/** Things on the table at most. More than this gets slow, and there is little room left anyway. */
export const MAX_THINGS = 20;
/** How bouncy prints are when nothing else is known. A guess: it depends on the infill and on what is hit. */
export const DEFAULT_RESTITUTION = 0.3;

/** Collision groups: what it is in the high half, what it touches in the low half. */
const IS_TABLE = 1, IS_PART = 2, IS_BODY = 4;
const GROUPS = {
  table: (IS_TABLE << 16) | IS_PART,
  part: (IS_PART << 16) | IS_TABLE,
  compound: (IS_BODY << 16) | IS_BODY,
  /** A body with a single collider plays both roles. */
  whole: ((IS_PART | IS_BODY) << 16) | IS_TABLE | IS_BODY,
} as const;

const NO_ROTATION: Quat = [0, 0, 0, 1];
/** Below this a body counts as standing still: mm/s, and rad/s. */
const STILL = { speed: 0.5, spin: 0.01 };
/** Longest stretch advance() catches up on. A page that was in the background, or cannot keep up, runs slower instead of freezing. */
const MAX_CATCH_UP = 0.05;
const ANGULAR_DAMPING = 0.2;

export interface PlaceOptions {
  /** Where on the table the middle of the footprint goes. Default: the middle of the table. */
  at?: [number, number];
  rotation?: Quat;
  /** Gap between the lowest point and the table, mm. Default 0. */
  lift?: number;
}

export interface ModelOptions extends PlaceOptions {
  /** Friction coefficient on the table (Material.frictionOnWood). */
  friction: number;
  restitution?: number;
}

interface Body {
  id: BodyId;
  body: RAPIER.RigidBody;
  points: Float32Array[];
  home: Pose;
  previous: Pose;
  inverseMass: number;
}

export class TableWorld {
  private readonly world: RAPIER.World;
  private readonly bodies = new Map<BodyId, Body>();
  private readonly tasks = new Set<{ body: BodyId; beforeStep?(): void; afterStep?(): void; stop(): void }>();
  private nextId = 1;
  private owed = 0;
  private steps = 0;
  private disposed = false;

  private readonly R: Rapier;

  constructor(R: Rapier) {
    this.R = R;
    const world = new R.World({ x: 0, y: 0, z: -GRAVITY });
    this.world = world;
    world.lengthUnit = 1000;
    world.timestep = TIMESTEP;
    // Many small steps with one solver iteration beat fewer steps with more: with 4 or 8 iterations, Rapier lets
    // a part that is pushed at 60% of its grip creep along at 1 to 2 mm/s; like this it is under 0.01 mm/s.
    world.numSolverIterations = 1;
    world.numInternalPgsIterations = 2;
    world.maxCcdSubsteps = 4;
    // Contacts are springs. At Rapier's default of 30 Hz a stack of eight 20 mm
    // blocks sinks by 23 mm; at 120 Hz by 2 mm. At 200 Hz it starts to walk.
    world.integrationParameters.contact_natural_frequency = 120;
    // Look for contacts 2 mm ahead instead of 20: up to 4 times faster for parts made of many hulls, and just as exact.
    world.integrationParameters.normalizedPredictionDistance = 0.002;

    const slab = (hx: number, hy: number, hz: number, top: number) =>
      world.createCollider(
        // Multiplying by 1 makes a pair's friction and bounce those of the thing on the table.
        // Two things on the table touching each other use the average of theirs.
        R.ColliderDesc.cuboid(hx, hy, hz)
          .setTranslation(0, 0, top - hz)
          .setFriction(1)
          .setFrictionCombineRule(R.CoefficientCombineRule.Multiply)
          .setRestitution(1)
          .setRestitutionCombineRule(R.CoefficientCombineRule.Multiply)
          .setCollisionGroups(GROUPS.table),
      );
    slab(TABLE.width / 2, TABLE.depth / 2, TABLE.thickness / 2, 0);
    slab(20_000, 20_000, 250, -TABLE.height); // the floor
  }

  // -- Bodies -----------------------------------------------------------------

  /** Puts a printed model on the table. `shape` can be reused for any number of copies. */
  addModel(shape: CollisionShape, mass: MassProperties, opts: ModelOptions): BodyId {
    const { moments, frame } = principalAxes(mass.inertia);
    const place = placement(shape.hulls, opts);
    const desc = this.bodyDesc(place).setAdditionalMassProperties(mass.mass, xyz(mass.center), xyz(moments), quat(frame));
    const body = this.world.createRigidBody(desc);
    if (this.addColliders(body, shape.hulls, opts.friction, opts.restitution ?? DEFAULT_RESTITUTION).length === 0) {
      this.world.removeRigidBody(body);
      // The model's doing, not a fault of the table: as a UserError the AI gets it as it stands, not as an internal error.
      throw new UserError("The model is too thin to collide with anything.");
    }
    return this.register(body, shape.hulls, place);
  }

  addObject(kind: ObjectKind, opts: PlaceOptions = {}): BodyId {
    const object = EVERYDAY_OBJECTS[kind];
    const hulls = object.parts.filter((p) => !p.decoration).flatMap(partHulls), outside = outsideOf(hulls);
    const parts = hulls.flatMap((h) => sliceRoundFaces(this.R, h, outside));
    const place = placement(parts, opts);
    const body = this.world.createRigidBody(this.bodyDesc(place));
    const colliders = this.addColliders(body, parts, object.frictionOnWood, object.restitution);
    // Evenly dense, scaled to the object's real mass.
    const volume = colliders.reduce((sum, c) => sum + c.volume(), 0);
    for (const c of colliders) c.setDensity(object.mass / volume);
    body.recomputeMassPropertiesFromColliders();
    return this.register(body, parts, place);
  }

  remove(id: BodyId): void {
    const entry = this.entry(id);
    this.stopTasks(id);
    this.world.removeRigidBody(entry.body);
    this.bodies.delete(id);
  }

  /** Puts a body (or every body) back where it was added, at rest. */
  reset(id?: BodyId): void {
    for (const entry of id === undefined ? this.bodies.values() : [this.entry(id)]) {
      this.stopTasks(entry.id);
      this.setPose(entry.id, entry.home);
    }
  }

  clear(): void {
    for (const id of [...this.bodies.keys()]) this.remove(id);
  }

  has(id: BodyId): boolean {
    return this.bodies.has(id);
  }

  get ids(): BodyId[] {
    return [...this.bodies.keys()];
  }

  /** Moves a body and stops it. */
  setPose(id: BodyId, pose: Pose): void {
    const entry = this.entry(id);
    entry.body.setTranslation(xyz(pose.position), true);
    entry.body.setRotation(quat(pose.rotation), true);
    this.setVelocity(id, [0, 0, 0], [0, 0, 0]);
    entry.previous = this.pose(id);
  }

  setVelocity(id: BodyId, linear: Vec3, angular: Vec3 = [0, 0, 0]): void {
    const { body } = this.entry(id);
    body.setLinvel(xyz(linear), true);
    body.setAngvel(xyz(angular), true);
  }

  // -- Time -------------------------------------------------------------------

  /** One step of {@link TIMESTEP}. */
  step(): void {
    for (const entry of this.bodies.values()) entry.previous = readPose(entry.body);
    for (const task of this.tasks) task.beforeStep?.();
    this.world.step();
    this.steps++;
    for (const task of [...this.tasks]) task.afterStep?.();
  }

  /**
   * Runs as many steps as fit in `seconds` of real time and keeps the rest for next time. For animation loops.
   *
   * Once the steps have taken `limit` ms, the remaining ones are dropped, so things move in slow motion. Catching up
   * instead would make the next frame late too, which then asks for even more steps.
   */
  advance(seconds: number, limit = Infinity): void {
    this.owed = Math.min(this.owed + seconds, MAX_CATCH_UP);
    const start = performance.now();
    while (this.owed >= TIMESTEP) {
      this.step();
      this.owed -= TIMESTEP;
      if (performance.now() - start >= limit) this.owed %= TIMESTEP;
    }
  }

  /** Simulated seconds so far. */
  get time(): number {
    return this.steps * TIMESTEP;
  }

  /** Tilts the table by turning gravity instead: things then slide or fall toward `direction` (degrees from +X). */
  setTilt(angle: number, direction = 0): void {
    const a = rad(angle), d = rad(direction);
    this.world.gravity = { x: GRAVITY * Math.sin(a) * Math.cos(d), y: GRAVITY * Math.sin(a) * Math.sin(d), z: -GRAVITY * Math.cos(a) };
  }

  // -- Reading ----------------------------------------------------------------

  pose(id: BodyId): Pose {
    return readPose(this.entry(id).body);
  }

  /** The pose between the last two steps that matches the time left over by advance(); smooth to look at. */
  drawPose(id: BodyId): Pose {
    const { body, previous } = this.entry(id);
    return mix(previous, readPose(body), this.owed / TIMESTEP);
  }

  /** mm/s of the centre of mass, and rad/s. */
  velocity(id: BodyId): { linear: Vec3; angular: Vec3 } {
    const { body } = this.entry(id);
    return { linear: arr(body.linvel()), angular: arr(body.angvel()) };
  }

  /** kg */
  mass(id: BodyId): number {
    return this.entry(id).body.mass();
  }

  centerOfMass(id: BodyId): Vec3 {
    return arr(this.entry(id).body.worldCom());
  }

  bounds(id: BodyId): { min: Vec3; max: Vec3 } {
    const { points } = this.entry(id);
    return boundsOf(points, this.pose(id));
  }

  /** Degrees between the body's upright axis now and as it was put down. Turning on the spot does not count. */
  tilt(id: BodyId): number {
    return tiltBetween(this.entry(id).home.rotation, this.pose(id).rotation);
  }

  isStill(id: BodyId): boolean {
    const { linear, angular } = this.velocity(id);
    return Math.hypot(...linear) < STILL.speed && Math.hypot(...angular) < STILL.spin;
  }

  /** False once the centre of mass is over the edge or below the table top. */
  isOnTable(id: BodyId): boolean {
    const [x, y, z] = this.centerOfMass(id);
    return Math.abs(x) <= TABLE.width / 2 && Math.abs(y) <= TABLE.depth / 2 && z > -TABLE.thickness;
  }

  // -- Hands ------------------------------------------------------------------

  /** Takes hold of a body at a point in world coordinates. Gravity is carried, so the point ends up at the target. */
  grab(id: BodyId, point: Vec3, opts: GrabOptions = {}): Grab {
    const entry = this.entry(id);
    const grab = new Grab(entry.body, entry.inverseMass, point, opts, () => arr(this.world.gravity), () => this.tasks.delete(task));
    const task = { body: id, beforeStep: () => grab.apply(), stop: () => grab.release() };
    this.tasks.add(task);
    return grab;
  }

  /**
   * Pushes with a slowly growing force at a point in world coordinates, until the body slides, tips, or `max` is reached.
   * The point stays on the body and the direction stays as it is.
   */
  push(id: BodyId, opts: PushOptions): Push {
    const entry = this.entry(id);
    const watch = new MotionWatch(this, id);
    const push = new Push(entry.body, watch, opts, () => this.tasks.delete(task));
    const task = { body: id, beforeStep: () => push.apply(), afterStep: () => push.check(), stop: () => push.stop() };
    this.tasks.add(task);
    return push;
  }

  /** Frees the WASM memory. The world cannot be used afterwards. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.tasks.clear();
    this.bodies.clear();
    this.world.free();
  }

  // -- Internals --------------------------------------------------------------

  private bodyDesc(pose: Pose): RAPIER.RigidBodyDesc {
    return this.R.RigidBodyDesc.dynamic()
      .setTranslation(...pose.position)
      .setRotation(quat(pose.rotation))
      .setCcdEnabled(true)
      .setAngularDamping(ANGULAR_DAMPING)
      // Rapier puts anything slower than 0.4 m/s to sleep after 2 s, which would freeze a slow slide or fall.
      .setCanSleep(false);
  }

  /**
   * Massless colliders for a body made of convex parts; returns one per part.
   *
   * Against the table every part is a collider of its own: as one compound, Rapier keeps too few contact points,
   * and a gear then sits 0.6° askew and 0.5 mm deep. Against other bodies the parts do form one compound, as
   * otherwise things sliding over them catch on every seam. (Not with FIX_INTERNAL_EDGES: a peg fell through a
   * cup's floor with it.)
   */
  private addColliders(body: RAPIER.RigidBody, hulls: Float32Array[], friction: number, restitution: number): RAPIER.Collider[] {
    const R = this.R;
    const add = (desc: RAPIER.ColliderDesc, groups: number) =>
      this.world.createCollider(desc.setDensity(0).setFriction(friction).setRestitution(restitution).setCollisionGroups(groups), body);
    const usable = hulls.map((h) => R.ColliderDesc.convexHull(h)).filter((d): d is RAPIER.ColliderDesc => d !== null && isSolid(d));
    if (usable.length <= 1) return usable.map((d) => add(d, GROUPS.whole));
    const colliders = usable.map((d) => add(d, GROUPS.part));
    const compound = R.ColliderDesc.compound(
      usable.map((d) => d.shape),
      usable.map(() => ({ x: 0, y: 0, z: 0 })),
      usable.map(() => ({ x: 0, y: 0, z: 0, w: 1 })),
    );
    add(compound, GROUPS.compound);
    return colliders;
  }

  private register(body: RAPIER.RigidBody, points: Float32Array[], home: Pose): BodyId {
    // Rapier works out mass properties during a step; ask now, so they can be read before the first one.
    body.recomputeMassPropertiesFromColliders();
    const id = this.nextId++;
    this.bodies.set(id, { id, body, points, home, previous: home, inverseMass: 1 / body.mass() });
    return id;
  }

  private entry(id: BodyId): Body {
    const entry = this.bodies.get(id);
    if (!entry) throw new Error(`There is no body ${id} on the table.`);
    return entry;
  }

  private stopTasks(id: BodyId): void {
    for (const task of [...this.tasks]) if (task.body === id) task.stop();
  }
}

/**
 * Whether Rapier can build the shape. convexHull() only stores the points and never returns null, whatever its type
 * says: for some slivers (a few µm thick) intoRaw() returns undefined, and createCollider() would throw on them.
 */
function isSolid(desc: RAPIER.ColliderDesc): boolean {
  const raw = desc.shape.intoRaw();
  raw?.free();
  return !!raw;
}

// ---------------------------------------------------------------------------
// Grab
// ---------------------------------------------------------------------------

export interface GrabOptions {
  /** Strongest pull in N. Default 40, about what fingers manage. */
  maxForce?: number;
}

/** Pulls a point of a body toward a target like a damped spring. Made by {@link TableWorld.grab}. */
export class Grab {
  /** Pull in N during the last step. */
  force = 0;
  private readonly anchor: Vec3;
  private target: Vec3;
  private readonly maxForce: number;
  private held = true;
  private readonly body: RAPIER.RigidBody;
  private readonly inverseMass: number;
  private readonly gravity: () => Vec3;
  private readonly onRelease: () => void;

  constructor(body: RAPIER.RigidBody, inverseMass: number, point: Vec3, opts: GrabOptions, gravity: () => Vec3, onRelease: () => void) {
    this.body = body;
    this.inverseMass = inverseMass;
    this.gravity = gravity;
    this.onRelease = onRelease;
    this.anchor = toLocal(readPose(body), point);
    this.target = [...point];
    this.maxForce = opts.maxForce ?? 40;
    // A hand also resists turning; without this a held part swings for ages.
    body.setAngularDamping(6);
  }

  /** The point being held, in world coordinates. */
  get point(): Vec3 {
    return toWorld(readPose(this.body), this.anchor);
  }

  moveTo(target: Vec3): void {
    this.target = [...target];
  }

  /** Lets go. The body keeps its velocity, so letting go in mid-swing throws it. */
  release(): void {
    if (!this.held) return;
    this.held = false;
    this.force = 0;
    this.body.setAngularDamping(ANGULAR_DAMPING);
    this.onRelease();
  }

  /** @internal An implicit spring (as in Box2D's mouse joint), which stays stable for any mass and lever arm. */
  apply(): void {
    const { body, inverseMass } = this;
    const h = TIMESTEP, mass = 1 / inverseMass;
    const omega = 2 * Math.PI * 7;
    const stiffness = mass * omega * omega, damping = 2 * mass * omega;
    const softness = 1 / (h * (damping + h * stiffness));
    const p = this.point;
    const v = arr(body.velocityAtPoint(xyz(p)));
    const r = sub(p, arr(body.worldCom()));
    // How easily the point moves when pulled: 1/m plus the share that turns the body.
    const inertia = worldInverseInertia(body);
    const mobility: number[][] = [0, 1, 2].map((col) => {
      const e: Vec3 = [0, 0, 0];
      e[col] = 1;
      return cross(times(inertia, cross(r, e)), r).map((x, row) => x + (row === col ? inverseMass : 0));
    });
    // First carry the weight, then correct what is left of the error with a spring and a damper.
    const g = this.gravity();
    const carry = g.map((x) => -x * mass * h) as Vec3;
    const carried = times(mobility, carry);
    const rhs = p.map((x, k) => -(v[k] + g[k] * h + carried[k] + (x - this.target[k]) * h * stiffness * softness)) as Vec3;
    const pull = solve3(mobility.map((row, i) => row.map((x, j) => x + (i === j ? softness : 0))), rhs);
    let impulse = carry.map((x, k) => x + pull[k]) as Vec3;
    const limit = this.maxForce * 1000 * h, size = Math.hypot(...impulse);
    if (size > limit) impulse = impulse.map((x) => (x * limit) / size) as Vec3;
    this.force = Math.min(size, limit) / h / 1000;
    body.applyImpulseAtPoint(xyz(impulse), xyz(p), true);
  }
}

// ---------------------------------------------------------------------------
// Push
// ---------------------------------------------------------------------------

export type Motion = "slides" | "tips";

export interface PushOptions {
  point: Vec3;
  direction: Vec3;
  /** N per second. Default: reaches the body's own weight in 2 s. Slower is more exact. */
  rate?: number;
  /** N to start with. Default 0. */
  from?: number;
  /** N. Default: 20 times the body's weight. */
  max?: number;
}

export interface PushResult {
  motion: Motion;
  /** The force just before it gave way. */
  newtons: number;
}

/** A measured push. Made by {@link TableWorld.push}. */
export class Push {
  /** N right now. */
  force = 0;
  state: "pushing" | "moved" | "held" | "stopped" = "pushing";
  /** Set once `state` is "moved". "held" means it withstood `max`. */
  result?: PushResult;
  readonly direction: Vec3;
  private readonly anchor: Vec3;
  private readonly rate: number;
  private readonly max: number;
  private lastStill = 0;
  private readonly body: RAPIER.RigidBody;
  private readonly watch: MotionWatch;
  private readonly onEnd: () => void;

  constructor(body: RAPIER.RigidBody, watch: MotionWatch, opts: PushOptions, onEnd: () => void) {
    this.body = body;
    this.watch = watch;
    this.onEnd = onEnd;
    const weight = (body.mass() * GRAVITY) / 1000;
    this.anchor = toLocal(readPose(body), opts.point);
    this.direction = unit(opts.direction);
    this.rate = opts.rate ?? weight / 2;
    this.force = this.lastStill = opts.from ?? 0;
    this.max = opts.max ?? weight * 20;
  }

  get point(): Vec3 {
    return toWorld(readPose(this.body), this.anchor);
  }

  stop(): void {
    this.end("stopped");
  }

  /** @internal */
  apply(): void {
    if (this.watch.ready) this.force += this.rate * TIMESTEP;
    const impulse = this.force * 1000 * TIMESTEP;
    this.body.applyImpulseAtPoint(xyz(this.direction.map((d) => d * impulse) as Vec3), xyz(this.point), true);
  }

  /** @internal */
  check(): void {
    const motion = this.watch.check();
    if (this.watch.still) this.lastStill = this.force;
    if (motion) {
      this.result = { motion, newtons: this.lastStill };
      this.end("moved");
    } else if (this.force >= this.max) this.end("held");
  }

  private end(state: Push["state"]): void {
    if (this.state !== "pushing") return;
    this.state = state;
    if (state !== "held") this.force = 0; // what it withstood is the answer
    this.onEnd();
  }
}

/** Tells sliding from tipping once a body has clearly left the place it stood in. */
export class MotionWatch {
  /** Whether the body stood still at the last check. */
  still = true;
  /** Seconds since it last did. */
  private restless = 0;
  private readonly start: Pose;
  private readonly center: Vec3;
  private readonly height: number;

  private readonly table: TableWorld;
  private readonly id: BodyId;

  constructor(table: TableWorld, id: BodyId) {
    this.table = table;
    this.id = id;
    this.start = table.pose(id);
    this.center = table.centerOfMass(id);
    this.height = Math.max(0, this.center[2] - table.bounds(id).min[2]); // it may stand on something else
  }

  /**
   * Whether to push harder or tilt further. Contacts give a little, so slender parts sway before they really go:
   * wait until that has calmed down, or the sway would pass for the moment they gave way.
   */
  get ready(): boolean {
    return this.still || this.restless > 0.3;
  }

  check(): Motion | undefined {
    const { table, id } = this;
    this.still = table.isStill(id);
    this.restless = this.still ? 0 : this.restless + TIMESTEP;
    const now = table.pose(id), c = table.centerOfMass(id);
    const tilt = tiltBetween(this.start.rotation, now.rotation);
    if (tilt > 5) return "tips";
    // Leaning over also moves the centre of mass sideways: only count what is beyond that.
    const sideways = Math.hypot(c[0] - this.center[0], c[1] - this.center[1]) - 1.2 * this.height * Math.sin(rad(tilt));
    if (sideways > 3 || angleBetween(this.start.rotation, now.rotation) - tilt > 5) return "slides";
    return undefined;
  }
}

// ---------------------------------------------------------------------------
// Shapes of the everyday objects
// ---------------------------------------------------------------------------

/** Convex pieces of a part, for collisions. */
function partHulls(part: ObjectPart): Float32Array[] {
  const [x, y, z] = part.at;
  const hulls: number[][] = [];
  if (part.shape === "box") {
    const [w, d, h] = part.size;
    hulls.push([-1, 1].flatMap((i) => [-1, 1].flatMap((j) => [-1, 1].flatMap((k) => [(i * w) / 2, (j * d) / 2, (k * h) / 2]))));
  } else if (part.shape === "cylinder") {
    const n = 32;
    const points: number[] = [];
    for (let i = 0; i < n; i++) {
      const a = (i / n) * 2 * Math.PI, px = part.radius * Math.cos(a), py = part.radius * Math.sin(a);
      points.push(px, py, -part.height / 2, px, py, part.height / 2);
    }
    hulls.push(points);
  } else if (part.shape === "tube") {
    const n = 20;
    // Outer corners a little further out, so that the flat facets enclose the same area as the round wall.
    const outer = part.outer / Math.sqrt(Math.sin((2 * Math.PI) / n) / ((2 * Math.PI) / n));
    for (let i = 0; i < n; i++) {
      const points: number[] = [];
      for (const a of [(i / n) * 2 * Math.PI, ((i + 1) / n) * 2 * Math.PI])
        for (const r of [part.inner, outer]) for (const h of [-0.5, 0.5]) points.push(r * Math.cos(a), r * Math.sin(a), h * part.height);
      hulls.push(points);
    }
  } else {
    const n = 6, half = part.thickness / 2;
    for (let i = 0; i < n; i++) {
      const points: number[] = [];
      for (const a of [((i / n) - 0.5) * Math.PI, (((i + 1) / n) - 0.5) * Math.PI])
        for (const r of [part.radius - half, part.radius + half]) for (const s of [-half, half]) points.push(r * Math.cos(a), s, r * Math.sin(a));
      hulls.push(points);
    }
  }
  return hulls.map((points) => Float32Array.from(points, (v, i) => v + [x, y, z][i % 3]));
}

// ---------------------------------------------------------------------------
// Maths
// ---------------------------------------------------------------------------

const rad = (degrees: number) => (degrees * Math.PI) / 180;
const deg = (radians: number) => (radians * 180) / Math.PI;
const xyz = (v: Vec3) => ({ x: v[0], y: v[1], z: v[2] });
const quat = (q: Quat) => ({ x: q[0], y: q[1], z: q[2], w: q[3] });
const arr = (v: { x: number; y: number; z: number }): Vec3 => [v.x, v.y, v.z];
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (v: Vec3): Vec3 => {
  const l = Math.hypot(...v);
  if (!(l > 0)) throw new Error("A direction needs a length.");
  return [v[0] / l, v[1] / l, v[2] / l];
};
const times = (m: number[][], v: Vec3): Vec3 => m.map((row) => row[0] * v[0] + row[1] * v[1] + row[2] * v[2]) as Vec3;

function readPose(body: RAPIER.RigidBody): Pose {
  const q = body.rotation();
  return { position: arr(body.translation()), rotation: [q.x, q.y, q.z, q.w] };
}

export function rotate(q: Quat, v: Vec3): Vec3 {
  const u: Vec3 = [q[0], q[1], q[2]];
  const t = cross(u, v).map((c) => 2 * c) as Vec3;
  const c = cross(u, t);
  return [v[0] + q[3] * t[0] + c[0], v[1] + q[3] * t[1] + c[1], v[2] + q[3] * t[2] + c[2]];
}

const inverse = (q: Quat): Quat => [-q[0], -q[1], -q[2], q[3]];

export function multiply(a: Quat, b: Quat): Quat {
  return [
    a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
    a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
    a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
    a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
  ];
}

/** Rotation by degrees about X, then Y, then Z, like OpenSCAD's rotate([x, y, z]). */
export function eulerRotation([x, y, z]: Vec3): Quat {
  const about = (k: number, angle: number): Quat => {
    const q: Quat = [0, 0, 0, Math.cos(rad(angle) / 2)];
    q[k] = Math.sin(rad(angle) / 2);
    return q;
  };
  return multiply(about(2, z), multiply(about(1, y), about(0, x)));
}

export function toWorld(pose: Pose, p: Vec3): Vec3 {
  const r = rotate(pose.rotation, p);
  return [r[0] + pose.position[0], r[1] + pose.position[1], r[2] + pose.position[2]];
}

export function toLocal(pose: Pose, p: Vec3): Vec3 {
  return rotate(inverse(pose.rotation), sub(p, pose.position));
}

/** Degrees between the vertical and where something that was vertical at `from` points at `to`. */
function tiltBetween(from: Quat, to: Quat): number {
  const up = rotate(to, rotate(inverse(from), [0, 0, 1]));
  return deg(Math.atan2(Math.hypot(up[0], up[1]), up[2]));
}

function angleBetween(a: Quat, b: Quat): number {
  const d = multiply(b, inverse(a));
  return deg(2 * Math.atan2(Math.hypot(d[0], d[1], d[2]), Math.abs(d[3])));
}

function mix(a: Pose, b: Pose, t: number): Pose {
  const same = a.rotation.reduce((sum, q, i) => sum + q * b.rotation[i], 0) >= 0 ? 1 : -1;
  const q = a.rotation.map((v, i) => v * (1 - t) + same * b.rotation[i] * t) as Quat;
  const l = Math.hypot(...q);
  return {
    position: a.position.map((v, i) => v * (1 - t) + b.position[i] * t) as Vec3,
    rotation: q.map((v) => v / l) as Quat,
  };
}

function boundsOf(hulls: Float32Array[], pose: Pose): { min: Vec3; max: Vec3 } {
  const min: Vec3 = [Infinity, Infinity, Infinity], max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const h of hulls) {
    for (let i = 0; i < h.length; i += 3) {
      const p = toWorld(pose, [h[i], h[i + 1], h[i + 2]]);
      for (let k = 0; k < 3; k++) {
        min[k] = Math.min(min[k], p[k]);
        max[k] = Math.max(max[k], p[k]);
      }
    }
  }
  return { min, max };
}

/** Things start this far above the table at least: for surfaces exactly in touch Rapier can pick a wrong contact direction and kick the part over. */
const MIN_LIFT = 0.02;

/** Lowest point `lift` above the table, middle of the footprint at `at`. */
function placement(hulls: Float32Array[], { at = [0, 0], rotation = NO_ROTATION, lift = 0 }: PlaceOptions): Pose {
  const { min, max } = boundsOf(hulls, { position: [0, 0, 0], rotation });
  return { position: [at[0] - (min[0] + max[0]) / 2, at[1] - (min[1] + max[1]) / 2, Math.max(lift, MIN_LIFT) - min[2]], rotation };
}

function worldInverseInertia(body: RAPIER.RigidBody): number[][] {
  const inv = arr(body.invPrincipalInertia());
  const f = body.principalInertiaLocalFrame(), b = body.rotation();
  const q = multiply([b.x, b.y, b.z, b.w], [f.x, f.y, f.z, f.w]);
  const axes = [rotate(q, [1, 0, 0]), rotate(q, [0, 1, 0]), rotate(q, [0, 0, 1])];
  return [0, 1, 2].map((i) => [0, 1, 2].map((j) => axes.reduce((sum, a, k) => sum + inv[k] * a[i] * a[j], 0)));
}

function solve3(m: number[][], b: Vec3): Vec3 {
  const det = (a: number[][]) =>
    a[0][0] * (a[1][1] * a[2][2] - a[1][2] * a[2][1]) - a[0][1] * (a[1][0] * a[2][2] - a[1][2] * a[2][0]) + a[0][2] * (a[1][0] * a[2][1] - a[1][1] * a[2][0]);
  const d = det(m);
  return [0, 1, 2].map((k) => det(m.map((row, i) => row.map((v, j) => (j === k ? b[i] : v)))) / d) as Vec3;
}

/** Turns an inertia tensor [xx, yy, zz, xy, xz, yz] into moments about its own axes and their orientation (Jacobi). */
export function principalAxes([xx, yy, zz, xy, xz, yz]: MassProperties["inertia"]): { moments: Vec3; frame: Quat } {
  const a = [[xx, xy, xz], [xy, yy, yz], [xz, yz, zz]];
  let frame: Quat = NO_ROTATION;
  for (let sweep = 0; sweep < 50; sweep++) {
    const off = [[0, 1], [0, 2], [1, 2]].reduce((m, p) => (Math.abs(a[p[0]][p[1]]) > Math.abs(a[m[0]][m[1]]) ? p : m));
    const [p, q] = off;
    if (Math.abs(a[p][q]) <= 1e-12 * (Math.abs(xx) + Math.abs(yy) + Math.abs(zz))) break;
    // Rotate in the p-q plane so that a[p][q] becomes 0.
    const angle = 0.5 * Math.atan2(2 * a[p][q], a[p][p] - a[q][q]);
    const c = Math.cos(angle), s = Math.sin(angle);
    for (let k = 0; k < 3; k++) [a[k][p], a[k][q]] = [c * a[k][p] + s * a[k][q], -s * a[k][p] + c * a[k][q]];
    for (let k = 0; k < 3; k++) [a[p][k], a[q][k]] = [c * a[p][k] + s * a[q][k], -s * a[p][k] + c * a[q][k]];
    // The matching turn about the third axis; X→Z turns the other way round.
    const turn: Quat = [0, 0, 0, Math.cos(angle / 2)];
    turn[3 - p - q] = (p === 0 && q === 2 ? -1 : 1) * Math.sin(angle / 2);
    frame = multiply(frame, turn);
  }
  return { moments: [Math.max(a[0][0], 1e-9), Math.max(a[1][1], 1e-9), Math.max(a[2][2], 1e-9)], frame };
}
