import { afterEach, beforeAll, describe, expect, it } from "vitest";
import type { Mesh } from "../../src/geometry/mesh.js";
import type { Vec3 } from "../../src/lab/types.js";
import { loadRapier } from "../../src/physics/rapier.js";
import {
  buildCollisionShape,
  eulerRotation,
  EVERYDAY_OBJECTS,
  GRAVITY,
  multiply,
  principalAxes,
  rotate,
  TABLE,
  TableWorld,
  TIMESTEP,
  type ModelOptions,
  type ObjectKind,
  type Rapier,
} from "../../src/physics/world.js";
import { box, cylinder } from "../helpers/meshes.js";
import { phoneStand, solidMass } from "./shapes.js";

let R: Rapier;
let table: TableWorld;
beforeAll(async () => {
  R = await loadRapier();
});
afterEach(() => table?.dispose());

const block = (x: number, y: number, z: number) => box([0, 0, 0], [x, y, z]);
const add = (mesh: Mesh, opts: Partial<ModelOptions> = {}, mass = solidMass(mesh)) =>
  table.addModel(buildCollisionShape(R, mesh), mass, { friction: 0.35, restitution: 0, ...opts });
const run = (seconds: number) => {
  for (let i = 0; i < seconds / TIMESTEP; i++) table.step();
};
const distance = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

describe("bodies", () => {
  it("leaves out parts that are too flat for a hull", () => {
    // 71 × 0.008 × 0.011 mm: left over from cutting up the raised screen of a phone.
    // To the last digit: rounded, Rapier can build it.
    const sliver = Float32Array.of(
      -11.584089279174805, 7.653430938720703, 88.28636169433594,
      36.900001525878906, 7.649388313293457, 88.27525329589844,
      -34.099998474121094, 7.649386405944824, 88.27525329589844,
      -28.830778121948242, 7.657475471496582, 88.27525329589844,
      25.556686401367188, 7.657474517822266, 88.27525329589844,
    );
    const mesh = box([-40, 0, 0], [40, 20, 100]), shape = buildCollisionShape(R, mesh), opts = { friction: 0.35, restitution: 0 };
    table = new TableWorld(R);
    const plain = table.addModel(shape, solidMass(mesh), { ...opts, at: [-200, 0] });
    const id = table.addModel({ ...shape, hulls: [...shape.hulls, sliver] }, solidMass(mesh), { ...opts, at: [200, 0] });
    run(0.5);
    expect(table.tilt(id)).toBeCloseTo(table.tilt(plain), 2);
    expect(table.centerOfMass(id)[2]).toBeCloseTo(table.centerOfMass(plain)[2], 2);
    expect(() => table.addModel({ ...shape, hulls: [sliver] }, solidMass(mesh), opts)).toThrow(/too thin/);
    expect(table.ids).toEqual([plain, id]);
  });

  it("takes mass, centre and inertia as given, whatever the shape", () => {
    table = new TableWorld(R);
    const id = add(block(40, 20, 60), {}, { mass: 0.05, center: [10, 12, 14], inertia: [20, 30, 40, 0, 0, 0] });
    expect(table.mass(id)).toBeCloseTo(0.05, 6);
    const { position } = table.pose(id);
    expect(distance(table.centerOfMass(id), [position[0] + 10, position[1] + 12, position[2] + 14])).toBeLessThan(1e-3);
    run(0.1);
    expect(table.mass(id)).toBeCloseTo(0.05, 6);
  });

  it("finds the principal axes of a skewed inertia tensor", () => {
    const inertia: [number, number, number, number, number, number] = [50, 70, 40, 8, -5, 12];
    const { moments, frame } = principalAxes(inertia);
    const axes = ([[1, 0, 0], [0, 1, 0], [0, 0, 1]] as Vec3[]).map((e) => rotate(frame, e));
    const back = (i: number, j: number) => axes.reduce((sum, a, k) => sum + moments[k] * a[i] * a[j], 0);
    [back(0, 0), back(1, 1), back(2, 2), back(0, 1), back(0, 2), back(1, 2)].forEach((v, i) => expect(v).toBeCloseTo(inertia[i], 6));
  });

  it("puts a model where asked, upright or turned, and brings it back on reset", () => {
    table = new TableWorld(R);
    const id = add(phoneStand(), { at: [100, -50], rotation: eulerRotation([90, 0, 0]), lift: 12 });
    const { min, max } = table.bounds(id);
    expect(min[2]).toBeCloseTo(12, 3);
    expect((min[0] + max[0]) / 2).toBeCloseTo(100, 3);
    expect((min[1] + max[1]) / 2).toBeCloseTo(-50, 3);
    const home = table.pose(id);
    run(0.5);
    expect(table.bounds(id).min[2]).toBeCloseTo(0, 0);
    table.reset();
    expect(distance(table.pose(id).position, home.position)).toBeLessThan(1e-3);
    expect(table.velocity(id).linear).toEqual([0, 0, 0]);
  });

  it("rests on the table without sinking in, also in a stack of eight", () => {
    table = new TableWorld(R);
    const ids = Array.from({ length: 8 }, (_, i) => add(block(40, 40, 20), { at: [i % 2, 0], lift: 20 * i }));
    run(3);
    ids.forEach((id, i) => {
      const { min } = table.bounds(id);
      expect(Math.abs(min[2] - 20 * i)).toBeLessThan(2.5);
      expect(table.tilt(id)).toBeLessThan(0.5);
      expect(table.isStill(id)).toBe(true);
    });
    table.remove(ids[0]);
    run(1);
    expect(table.has(ids[0])).toBe(false);
    expect(Math.abs(table.bounds(ids[1]).min[2])).toBeLessThan(1);
    expect(() => table.pose(ids[0])).toThrow(/no body/);
  });

  it("a cylinder with many sides sits flat and does not wander", () => {
    table = new TableWorld(R);
    const id = add(cylinder(30, 40, 64));
    const start = table.centerOfMass(id);
    run(3);
    expect(table.tilt(id)).toBeLessThan(0.05);
    expect(Math.abs(table.bounds(id).min[2])).toBeLessThan(0.05);
    expect(distance(table.centerOfMass(id), start)).toBeLessThan(0.1);
  });

  it("friction holds: a push at 60% of the grip does not move a part", () => {
    table = new TableWorld(R);
    const id = add(block(60, 60, 20));
    run(0.5);
    const start = table.centerOfMass(id);
    const grip = (0.35 * table.mass(id) * GRAVITY) / 1000;
    const push = table.push(id, { point: [0, 0, 5], direction: [1, 0, 0], from: 0.6 * grip, rate: 1e-9 });
    run(3);
    expect(push.state).toBe("pushing");
    expect(distance(table.centerOfMass(id), start)).toBeLessThan(0.1);
  });

  it("lets things fall off the edge, onto the floor", () => {
    table = new TableWorld(R);
    const id = add(block(40, 40, 40), { at: [TABLE.width / 2 + 5, 0] });
    const kept = add(block(40, 40, 40), { at: [TABLE.width / 2 - 25, 100] });
    run(1.5);
    expect(table.isOnTable(id)).toBe(false);
    expect(table.isOnTable(kept)).toBe(true);
    expect(table.bounds(id).min[2]).toBeCloseTo(-TABLE.height, 0);
  });

  it("does not let a thin plate pass through the table at 8 m/s", () => {
    table = new TableWorld(R);
    for (const rotation of [[0, 0, 0], [40, 25, 0], [90, 0, 0]] as Vec3[]) {
      const id = add(block(100, 60, 1), { lift: 200, rotation: eulerRotation(rotation) });
      table.setVelocity(id, [0, 0, -8000]);
      run(1);
      expect(table.bounds(id).min[2]).toBeGreaterThan(-1);
      table.remove(id);
    }
  });

  it("lets a block slide over a surface made of several parts", () => {
    table = new TableWorld(R);
    const u = box([0, 0, 0], [300, 60, 10]);
    // Lay the seams across the path by building the runway from three hulls.
    const third = (i: number) => box([i * 100, 0, 0], [(i + 1) * 100, 60, 10]).positions;
    const way = table.addModel({ ...buildCollisionShape(R, u), hulls: [third(0), third(1), third(2)] }, solidMass(u, 300), { friction: 0.35 }); // 54 kg: it stays put
    const y = table.pose(way).position[1] + 30;
    const id = add(block(20, 20, 10), { at: [-120, y], lift: 10, friction: 0.35 });
    run(0.2);
    table.setVelocity(id, [1000, 0, 0]);
    run(1);
    // v² / (2 µ g) = 146 mm, across the first seam.
    const travelled = table.centerOfMass(id)[0] + 120;
    expect(travelled).toBeGreaterThan(146 * 0.93);
    expect(travelled).toBeLessThan(146 * 1.07);
    expect(table.tilt(id)).toBeLessThan(1);
  });
});

describe("time", () => {
  it("advances by whole steps and draws in between", () => {
    table = new TableWorld(R);
    const id = add(block(20, 20, 20), { lift: 300 });
    table.advance(2.5 * TIMESTEP);
    expect(table.time).toBeCloseTo(2 * TIMESTEP, 9);
    const drawn = table.drawPose(id).position[2], exact = table.pose(id).position[2];
    expect(drawn).toBeGreaterThan(exact);
    table.advance(5);
    expect(table.time).toBeLessThan(0.12);
  });

  it("drops the steps that would take longer than the limit", () => {
    table = new TableWorld(R);
    add(block(20, 20, 20), { lift: 300 });
    table.advance(9.6 * TIMESTEP, 0); // one step is always taken
    expect(table.time).toBeCloseTo(TIMESTEP, 9);
    table.advance(0.5 * TIMESTEP, 0); // 0.6 of a step was left, not 8.6
    expect(table.time).toBeCloseTo(2 * TIMESTEP, 9);
  });

  it("gives the same result every time", () => {
    const once = () => {
      table = new TableWorld(R);
      const a = add(phoneStand(), { lift: 200, rotation: eulerRotation([30, 20, 10]) });
      table.addObject("mug", { at: [20, 10], lift: 350 });
      run(1.5);
      const pose = table.pose(a);
      table.dispose();
      return pose;
    };
    const first = once();
    expect(once()).toEqual(first);
    table = new TableWorld(R);
  });
});

describe("everyday objects", () => {
  it.each(Object.keys(EVERYDAY_OBJECTS) as ObjectKind[])("a %s has its real weight and size and stands still", (kind) => {
    table = new TableWorld(R);
    const id = table.addObject(kind);
    const object = EVERYDAY_OBJECTS[kind];
    expect(table.mass(id)).toBeCloseTo(object.mass, 4);
    const { min, max } = table.bounds(id);
    object.size.forEach((s, k) => expect(Math.abs(max[k] - min[k] - s)).toBeLessThan(2));
    run(1);
    expect(table.isStill(id)).toBe(true);
    expect(table.tilt(id)).toBeLessThan(0.3);
    expect(Math.abs(table.bounds(id).min[2])).toBeLessThan(0.2);
  });

  it("a phone leans in the phone stand instead of falling through it", () => {
    table = new TableWorld(R);
    const stand = add(phoneStand(), { friction: 0.4 });
    // Landscape, screen to the front, leaning back at 70° like the rest, a few mm in front of it.
    const phone = table.addObject("phone");
    const lean = (70 * Math.PI) / 180, front = table.pose(stand).position[1];
    table.setPose(phone, {
      position: [0, front + 27 + 36 * Math.cos(lean), 6 + 36 * Math.sin(lean)],
      rotation: multiply(eulerRotation([70, 0, 0]), eulerRotation([0, 0, 90])),
    });
    run(2);
    expect(table.isOnTable(phone)).toBe(true);
    expect(table.bounds(phone).max[2]).toBeGreaterThan(50);
    expect(table.isStill(phone)).toBe(true);
    expect(table.tilt(stand)).toBeLessThan(2);
  });
});

describe("grab", () => {
  it("carries a part to the target and holds it there", () => {
    table = new TableWorld(R);
    const id = add(block(40, 20, 60));
    const grab = table.grab(id, [0, 0, 60]);
    grab.moveTo([100, 50, 200]);
    run(2);
    expect(distance(grab.point, [100, 50, 200])).toBeLessThan(1);
    expect(grab.force).toBeCloseTo((table.mass(id) * GRAVITY) / 1000, 1);
    // It hangs from that point.
    expect(table.centerOfMass(id)[2]).toBeCloseTo(170, 0);
  });

  it("stays calm for light, heavy and off-centre holds", () => {
    table = new TableWorld(R);
    for (const [mesh, scale] of [[block(5, 5, 5), 1], [block(200, 10, 3), 1], [block(100, 100, 100), 3]] as const) {
      const mass = solidMass(mesh, 1.24 * scale);
      const id = add(mesh, {}, mass);
      const { min, max } = table.bounds(id);
      const grab = table.grab(id, [max[0], max[1], (min[2] + max[2]) / 2], { maxForce: 100 });
      grab.moveTo([50, 50, 300]);
      run(4);
      expect(distance(grab.point, [50, 50, 300])).toBeLessThan(2);
      expect(Math.hypot(...table.velocity(id).linear)).toBeLessThan(100); // the long one still swings a little
      table.remove(id);
    }
  });

  it("cannot lift more than the hand is strong", () => {
    table = new TableWorld(R);
    const id = table.addObject("weight");
    const grab = table.grab(id, [0, 0, 80], { maxForce: 8 }); // 1 kg needs 9.8 N
    grab.moveTo([0, 0, 300]);
    run(1);
    expect(table.bounds(id).min[2]).toBeLessThan(1);
    expect(grab.force).toBeCloseTo(8, 3);
  });

  it("throws: the part keeps its velocity when let go", () => {
    table = new TableWorld(R);
    const id = add(block(30, 30, 30), { at: [-400, 0], lift: 300 });
    const start = table.centerOfMass(id);
    const grab = table.grab(id, start);
    for (let i = 0; i < 120; i++) {
      grab.moveTo([start[0] + 1500 * i * TIMESTEP, 0, start[2]]);
      table.step();
    }
    const before = table.velocity(id).linear;
    expect(before[0]).toBeCloseTo(1500, -2);
    grab.release();
    const at = table.centerOfMass(id);
    expect(table.velocity(id).linear).toEqual(before);
    run(0.1);
    expect(table.velocity(id).linear[0]).toBeCloseTo(before[0], 0);
    // Straight on, and falling as it goes: 0.1 s · v, g · t² / 2 = 49 mm.
    const now = table.centerOfMass(id);
    expect(now[0] - at[0]).toBeCloseTo(before[0] * 0.1, 0);
    expect(Math.abs(at[2] - now[2] - 49)).toBeLessThan(3);
  });
});

describe("push", () => {
  const measure = (mesh: Mesh, height: number, friction = 0.35) => {
    table = new TableWorld(R);
    const id = add(mesh, { friction });
    run(0.5);
    const push = table.push(id, { point: [0, 0, height], direction: [1, 0, 0], rate: 0.1 });
    while (push.state === "pushing") table.step();
    return { push, weight: (table.mass(id) * GRAVITY) / 1000 };
  };

  it("reads µ · weight when a flat block starts to slide", () => {
    const { push, weight } = measure(block(60, 60, 20), 5);
    expect(push.result?.motion).toBe("slides");
    expect(push.result!.newtons / (0.35 * weight)).toBeCloseTo(1, 1);
  });

  it("reads weight · half base / height when a tall block tips", () => {
    const { push, weight } = measure(block(20, 40, 80), 80, 0.6);
    expect(push.result?.motion).toBe("tips");
    expect(push.result!.newtons / ((weight * 10) / 80)).toBeCloseTo(1, 1);
  });

  it("gives up at the maximum and can be stopped", () => {
    table = new TableWorld(R);
    const id = add(block(60, 60, 20));
    const push = table.push(id, { point: [0, 0, 5], direction: [1, 0, 0], rate: 1, max: 0.05 });
    run(0.2);
    expect(push.state).toBe("held");
    const other = table.push(id, { point: [0, 0, 5], direction: [1, 0, 0], rate: 0.01 });
    run(0.1);
    other.stop();
    expect(other.state).toBe("stopped");
    table.remove(id);
    run(0.1);
  });
});
