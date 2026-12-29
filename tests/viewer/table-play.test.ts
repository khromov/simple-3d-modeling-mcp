/**
 * The table of the Try it tab (viewer/src/table/play.ts) with its real physics. What it needs of a
 * browser is stood in for: the three.js stage draws nothing, shapes are built here instead of in a
 * web worker, and the server's answers about weight are made up.
 */

import RAPIER from "@dimforge/rapier3d-simd-compat";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Mesh } from "../../src/geometry/mesh.js";
import { DEFAULT_PRINT } from "../../src/lab/materials.js";
import type { MassProperties, PrintSettings } from "../../src/lab/types.js";
import type { Pose } from "../../src/physics/world.js";
import { changeTable, MAX_THINGS, NEW_TABLE, withNewObjects, type TableContents } from "../../src/physics/table-contents.js";
import { encodeViewerMesh } from "../../src/viewer/viewer-server.js";
import { getMass, getObjectMass } from "../../viewer/src/lib/api.js";
import { decodeViewerMesh, type ViewerMesh } from "../../viewer/src/lib/mesh.js";
import type { ShownObject } from "../../viewer/src/lib/objects.js";
import { TablePlay, type Print, type Shown, type Snapshot } from "../../viewer/src/table/play.js";
import type { Hit } from "../../viewer/src/table/stage.js";
import { box } from "../helpers/meshes.js";
import { solidMass } from "../physics/shapes.js";

type Listener = (e: object) => void;

const stage = vi.hoisted(() => ({
  /** The page's frame loop, which the stage drives: run by hand here. Returns whether anything moved. */
  frame: (_seconds: number): boolean => false,
  /** Where things were drawn last, in the page that was opened last. */
  poses: new Map<number, Pose>(),
  resets: 0,
  /** What the pointer is on. */
  hit: null as Hit | null,
  /** Those of the page that was opened last. The map also stands in for its canvas, as the target of events. */
  listeners: new Map<string, Listener[]>(),
}));

/** What happens on the canvas. x and y are mm in the world: the camera looks along +Y and has no perspective. */
function pointer(type: string, x: number, y: number, pointerId = 1): void {
  for (const listener of stage.listeners.get(type) ?? []) {
    listener({ target: stage.listeners, button: 0, buttons: 1, pointerType: "mouse", shiftKey: false, pointerId, clientX: x, clientY: y });
  }
}

vi.mock("../../viewer/src/table/stage.js", () => ({
  TableStage: class {
    constructor(_table: unknown, frame: (seconds: number) => boolean) {
      stage.frame = frame;
      this.poses = stage.poses = new Map();
    }
    poses: Map<number, Pose>;
    canvas = (() => {
      const listeners = (stage.listeners = new Map<string, Listener[]>());
      stage.hit = null;
      const addEventListener = (type: string, listener: Listener) => void listeners.set(type, [...(listeners.get(type) ?? []), listener]);
      return Object.assign(listeners, { style: {}, addEventListener, setPointerCapture() {}, ownerDocument: { addEventListener, elementFromPoint: () => null } });
    })();
    view = [0, 1, 0];
    target = [0, 0];
    orbiting = true;
    addModel() {}
    addObject() {}
    remove(id: number) {
      this.poses.delete(id);
    }
    setPose(id: number, pose: Pose) {
      this.poses.set(id, pose);
    }
    invalidate() {}
    setThread() {}
    setArrow() {}
    setRing() {}
    frame() {}
    resetView() {
      stage.resets++;
    }
    dispose() {}
    pick() {
      return stage.hit;
    }
    ray(x: number, y: number) {
      return { origin: [x, -1000, y], direction: [0, 1, 0] };
    }
    project() {
      return { x: 0, y: 0 };
    }
  },
}));

/** How many collision shapes were worked out: that takes seconds for a real model. */
const shapes = vi.hoisted(() => ({ built: 0 }));

vi.mock("../../viewer/src/table/shapes.js", async () => {
  const { default: R } = await import("@dimforge/rapier3d-simd-compat");
  const { buildCollisionShape } = await import("../../src/physics/world.js");
  return {
    ShapeBuilder: class {
      async build(positions: Float32Array) {
        shapes.built++;
        return buildCollisionShape(R, { positions });
      }
      dispose() {}
    },
  };
});

vi.mock("../../viewer/src/lib/api.js", () => ({ getMass: vi.fn(), getObjectMass: vi.fn() }));

/** As the page gets it from GET /mesh/:version. */
function viewerMesh(mesh: Mesh): ViewerMesh {
  const bytes = encodeViewerMesh({ mesh });
  return decodeViewerMesh(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
}

const print = (infill = DEFAULT_PRINT.infill): Print => ({ settings: { ...DEFAULT_PRINT, infill }, friction: 0.3 });
/** Solid PLA at 100% infill, and in proportion below that: enough to tell one setting from another. */
const printed = (mesh: Mesh, settings: PrintSettings): MassProperties => {
  const solid = solidMass(mesh), f = settings.infill / 100;
  return { ...solid, mass: solid.mass * f, inertia: solid.inertia.map((v) => v * f) as MassProperties["inertia"] };
};
const grams = (kg: number) => Math.round(kg * 1e4) / 10;

const tray = box([0, 0, 0], [40, 40, 10]), wider = box([0, 0, 0], [50, 40, 10]);
/** 1 µm thick: Rapier cannot build anything of it. */
const wire = box([0, 0, 0], [30, 0.001, 0.001]);
const lidMesh = box([5, 5, 10], [35, 35, 14]), coinMesh = box([60, 0, 0], [80, 20, 3]);
const meshes: Record<number, Mesh> = { 1: tray, 2: wider, 3: wire };

/** An object the AI shows with the model. Without `weight` it is printed like the model. */
function object(name: string, mesh: Mesh, held: boolean, weight?: number): ShownObject {
  const mass = weight === undefined ? printed(mesh, DEFAULT_PRINT) : { ...solidMass(mesh), mass: weight };
  return { name, color: "#4a6fa5", entry: entries++, held, anywhere: false, printed: weight === undefined, mass, mesh: viewerMesh(mesh) };
}
let entries = 0;
/** Several of a thing that can go anywhere, as the server sends them: side by side, starting 60 mm to the right. */
function copies(name: string, count: number, weight?: number): ShownObject[] {
  const all = Array.from({ length: count }, (_, i) => object(i === 0 ? name : `${name} ${i + 1}`, box([60 + i * 30, 0, 0], [70 + i * 30, 10, 20]), false, weight));
  return all.map((o) => ({ ...o, entry: all[0].entry, anywhere: true }));
}
const shown = (version: number, objects: ShownObject[] = [], revision = 0): Shown => ({ version, title: `v${version}`, mesh: viewerMesh(meshes[version]), objects, revision });

describe("the table of the Try it tab", () => {
  let play: TablePlay;
  let last: Snapshot;
  /** The server's part: every change comes back to all pages, which then arrange their tables. */
  let contents: TableContents;
  let pages: TablePlay[];
  let arranging: Promise<unknown>;
  const tell = (next: TableContents) => {
    contents = next;
    arranging = Promise.all([arranging, ...pages.map((page) => page.arrange(next))]);
  };
  const openPage = (emit: (snapshot: Snapshot) => void) => {
    const page = new TablePlay(emit, () => {}, (change) => tell(changeTable(contents, change)), (version) => `v${version}`);
    pages.push(page);
    void page.arrange(contents);
    return page;
  };
  /** Lets the table follow, and the snapshot that is queued after every change arrive. */
  const settled = async () => {
    await arranging;
    await new Promise((resolve) => setTimeout(resolve, 0));
    return last;
  };
  const things = async () => (await settled()).things.map((t) => ({ name: t.name, version: t.version, grams: grams(t.mass), holds: t.holds }));

  // The page loads the engine once; two loads at a time would leave the table with the wrong one.
  beforeAll(() => RAPIER.init());

  beforeEach(() => {
    vi.mocked(getMass).mockImplementation(async (version, settings) => printed(meshes[version], settings));
    vi.mocked(getObjectMass).mockImplementation(async (_version, _index, settings) => printed(lidMesh, settings));
    vi.stubGlobal("fetch", async (path: string) => {
      const bytes = encodeViewerMesh({ mesh: meshes[Number(/^\/mesh\/(\d+)$/.exec(path)![1])] });
      return { ok: true, arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) };
    });
    contents = NEW_TABLE;
    pages = [];
    arranging = Promise.resolve();
    play = openPage((snapshot) => (last = snapshot));
  });
  afterEach(() => {
    for (const page of pages) page.dispose();
    vi.unstubAllGlobals();
  });

  it("puts the model on the table with what it holds", async () => {
    await play.follow(shown(1, [object("Phone", lidMesh, true, 0.185)], 1), print());
    const model = printed(tray, DEFAULT_PRINT).mass;
    expect(await things()).toEqual([{ name: "v1", version: 1, grams: grams(model + 0.185), holds: ["Phone"] }]);
    expect(last.problem).toBeNull();
  });

  it("keeps the old model in working order when the next version is too thin for the table", async () => {
    await play.follow(shown(1), print());
    await play.follow(shown(3), print());
    expect((await settled()).problem).toBe("The model is too thin to collide with anything.");
    // The copy on the table is still v1, and everything that asks about it works.
    expect(await things()).toEqual([{ name: "v1", version: 1, grams: grams(printed(tray, DEFAULT_PRINT).mass), holds: [] }]);
    play.resetObjects();
    play.select(last.things[0].id);
    await play.setPrint(print(100));
    expect((await things())[0].grams).toBe(grams(printed(tray, print(100).settings).mass));
    // The table refuses v3 once more. Back to v1, which is still on it: what was wrong with v3 no longer shows.
    await play.follow(shown(3), print(100));
    expect((await settled()).problem).toBe("The model is too thin to collide with anything.");
    await play.follow(shown(1), print(100));
    expect((await settled()).problem).toBeNull();
    // The version after that takes the place of the one that is still there.
    await play.follow(shown(2), print(100));
    expect(await things()).toEqual([{ name: "v2", version: 2, grams: grams(printed(wider, print(100).settings).mass), holds: [] }]);
    expect(last.problem).toBeNull();
  });

  it("weighs the things a new version took over again when the print settings change", async () => {
    const lid = object("Lid", lidMesh, true);
    await play.follow(shown(1, [lid], 1), print());
    // The objects stay with the next version, under the same revision.
    await play.follow(shown(2, [lid], 1), print());
    const sparse = printed(wider, DEFAULT_PRINT).mass + printed(lidMesh, DEFAULT_PRINT).mass;
    expect((await things())[0]).toMatchObject({ version: 2, grams: grams(sparse), holds: ["Lid"] });
    await play.setPrint(print(100));
    const solid = printed(wider, print(100).settings).mass + printed(lidMesh, print(100).settings).mass;
    expect((await things())[0].grams).toBe(grams(solid));
    expect(vi.mocked(getObjectMass)).toHaveBeenLastCalledWith(2, 0, print(100).settings);
  });

  it("shows a version with what it holds, also when a bare copy of it was on the table before", async () => {
    const phone = object("Phone", lidMesh, true, 0.185);
    await play.follow(shown(1, [phone], 1), print());
    // From the history: versions come alone there.
    play.addCopy(2);
    expect((await things()).map((t) => t.holds)).toEqual([["Phone"], []]);
    await play.follow(shown(2, [phone], 1), print());
    const held = (await things()).find((t) => t.holds.length > 0);
    expect(held).toEqual({ name: "v2", version: 2, grams: grams(printed(wider, DEFAULT_PRINT).mass + 0.185), holds: ["Phone"] });
    // New print settings weigh both again, and the bare copy stays bare.
    await play.setPrint(print(100));
    const solid = printed(wider, print(100).settings).mass;
    expect((await things()).map((t) => ({ grams: t.grams, holds: t.holds }))).toEqual([{ grams: grams(solid + 0.185), holds: ["Phone"] }, { grams: grams(solid), holds: [] }]);
  });

  it("does not work out the shape again for a version that holds nothing and was on the table as a copy", async () => {
    await play.follow(shown(1), print());
    play.addCopy(2);
    await settled();
    const before = shapes.built;
    await play.follow(shown(2), print());
    expect(shapes.built).toBe(before);
    expect((await things()).map((t) => t.version)).toEqual([2, 2]);
  });

  /** Until everything lies still. */
  const rest = () => {
    for (let i = 0; i < 900 && stage.frame(1 / 60); i++);
  };
  const height = (id: number) => stage.poses.get(id)!.position[2];

  it("puts a box, its lid and three items down so that each can be picked up by itself", async () => {
    const lid = object("Lid", box([0, 0, 10.5], [40, 40, 14]), false);
    await play.follow(shown(1, [lid, ...copies("Item", 3, 0.02)], 1), print());
    expect((await settled()).problem).toBeNull();
    expect(last.things.map((t) => t.name)).toEqual(["v1", "Lid", "Item", "Item 2", "Item 3"]);
    expect(last.things.every((t) => t.holds.length === 0)).toBe(true);
    rest();
    for (const { id, name } of last.things.filter((t) => t.kind === "object")) {
      const before = new Map([...stage.poses].map(([key, pose]) => [key, pose.position]));
      // Poses move a mesh from where it was drawn; the copies all have the first one's.
      const middle = name === "Lid" ? [20, 20, 12] : [65, 5, 10];
      const [x, y, z] = before.get(id)!.map((v, k) => v + middle[k]) as [number, number, number];
      stage.hit = { id, point: [x, y, z], normal: [0, -1, 0] };
      pointer("pointerdown", x, z);
      expect((await settled()).holding).toBe(true);
      pointer("pointermove", x, z + 60);
      for (let i = 0; i < 60; i++) stage.frame(1 / 60);
      expect(height(id) - before.get(id)![2], name).toBeGreaterThan(50);
      for (const [other, at] of before) if (other !== id) expect(Math.abs(height(other) - at[2]), `${name} and thing ${other}`).toBeLessThan(0.5);
      pointer("pointermove", x, z);
      for (let i = 0; i < 60; i++) stage.frame(1 / 60);
      pointer("pointerup", x, z);
      rest();
    }
    expect((await settled()).things.some((t) => t.fallen)).toBe(false);
  });

  it("finds free places for things that can go anywhere, and works out the shape of copies once", async () => {
    await play.follow(shown(1), print());
    play.addObject("mug");
    await settled();
    const before = shapes.built;
    // The coin lies where the AI put it; the items must keep out of its way, and out of the way of the user's mug.
    await play.follow(shown(1, [...copies("Item", 5), object("Coin", box([-60, 0, 0], [-40, 20, 3]), false, 0.007)], 1), print());
    expect(shapes.built).toBe(before + 3); // the box, the item and the coin
    const things = (await settled()).things.filter((t) => t.kind === "object");
    expect(things).toHaveLength(6);
    // Nothing is pushed around by something it was put into, and nothing starts on top of another. (Falling the last 3 mm moves things by 1 to 2 mm.)
    const start = new Map(stage.poses);
    rest();
    for (const { id, name } of things) {
      const [a, b] = [start.get(id)!.position, stage.poses.get(id)!.position];
      expect(Math.hypot(a[0] - b[0], a[1] - b[1]), name).toBeLessThan(3);
      expect(Math.abs(b[2]), name).toBeLessThan(1);
    }
    // Reset puts each back on its own place.
    play.drop(things[1].id);
    play.resetObjects();
    rest();
    for (const { id, name } of things) expect(Math.hypot(...[0, 1].map((k) => start.get(id)!.position[k] - stage.poses.get(id)!.position[k])), name).toBeLessThan(3);
  });

  it("keeps the balance of copies when the print settings change after they made room for a larger version", async () => {
    const items = copies("Item", 2);
    const itemMeshes = [box([60, 0, 0], [70, 10, 20]), box([90, 0, 0], [100, 10, 20])];
    await play.follow(shown(1, items, 1), print());
    // The server moves them aside for the next version; on the table they stay where they are.
    const moved = items.map((o, i) => ({ ...o, mesh: viewerMesh(box([160 + i * 30, 0, 0], [170 + i * 30, 10, 20])) }));
    await play.follow(shown(2, moved, 1), print());
    vi.mocked(getObjectMass).mockImplementation(async (_version, index, settings) => printed(box([160 + index * 30, 0, 0], [170 + index * 30, 10, 20]), settings));
    await play.setPrint(print(100));
    const solid = grams(printed(itemMeshes[0], print(100).settings).mass);
    expect((await things()).slice(1).map((t) => t.grams)).toEqual([solid, solid]);
    // Asked for once: the copies weigh the same.
    expect(vi.mocked(getObjectMass).mock.calls.filter(([, , settings]) => settings.infill === 100).map(([version, index]) => [version, index])).toEqual([[2, 0]]);
    // With its weight 100 mm off to one side an item would tip over at once.
    rest();
    for (const { id } of last.things.filter((t) => t.kind === "object")) expect(Math.abs(stage.poses.get(id)!.rotation[3])).toBeGreaterThan(0.999);
  });

  /** Takes hold of the only model on the table (40 × 40 × 10 mm, drawn from 0) and lifts it by 60 mm. */
  const lift = () => {
    const { id } = last.things[0], [x, y, z] = stage.poses.get(id)!.position.map((v, k) => v + [20, 0, 5][k]) as [number, number, number];
    stage.hit = { id, point: [x, y, z], normal: [0, -1, 0] };
    pointer("pointerdown", x, z);
    pointer("pointermove", x, z + 60);
    for (let i = 0; i < 60; i++) stage.frame(1 / 60);
    return id;
  };

  it("adds things while another one is held, which stays in the hand", async () => {
    await play.follow(shown(1), print());
    await settled();
    rest();
    const id = lift();
    const held = height(id);
    play.addCopy(1);
    play.addObject("phone");
    for (let i = 0; i < 30; i++) {
      stage.frame(1 / 60);
      await Promise.resolve();
    }
    expect((await settled()).things.map((t) => t.name).sort()).toEqual(["Phone", "v1", "v1"]);
    expect(last).toMatchObject({ holding: true, problem: null });
    for (let i = 0; i < 30; i++) stage.frame(1 / 60);
    expect(Math.abs(height(id) - held)).toBeLessThan(5);
    pointer("pointerup", 0, 0);
    expect((await settled()).holding).toBe(false);
  });

  it("keeps what is added before the model is on the table", async () => {
    play.addCopy(1);
    play.addObject("mug");
    expect((await settled()).problem).toBeNull();
    await play.follow(shown(1), print());
    expect((await things()).map((t) => t.name).sort()).toEqual(["Mug", "v1", "v1"]);
    expect(last).toMatchObject({ working: null, problem: null });
  });

  it("adds the version that was picked while the next one is on its way to the table", async () => {
    await play.follow(shown(1), print());
    const next = play.follow(shown(2), print());
    play.addCopy(1);
    await next;
    // Not another v2, which copies of v1 are swapped for when it arrives.
    expect((await things()).map((t) => t.version)).toEqual([2, 1]);
  });

  it("adds the version that was picked, also in the moment before the next one starts to load", async () => {
    await play.follow(shown(1), print());
    play.expect(2); // the page still has to ask for its print settings
    play.addCopy(1);
    await settled();
    await play.follow(shown(2), print());
    expect((await things()).map((t) => t.version)).toEqual([2, 1]);
  });

  it("adds the version that was picked, also when the page could not get what it needs to show it", async () => {
    await play.follow(shown(1), print());
    play.expect(2);
    play.expect(null); // its print settings did not arrive, so follow() is never called
    play.addCopy(2);
    expect((await things()).map((t) => t.version)).toEqual([1, 2]);
    play.addCopy(1); // this one is on show
    await settled();
    await play.follow(shown(2), print());
    expect((await things()).map((t) => t.version)).toEqual([2, 2, 2]);
  });

  it("gives up on a version as soon as another one is picked, and on what went wrong with it", async () => {
    await play.follow(shown(1), print());
    const other = play.follow(shown(2), print());
    play.expect(1); // the page still has to ask for its print settings
    await other;
    expect(await things()).toMatchObject([{ name: "v1", version: 1 }]);
    vi.mocked(getMass).mockRejectedValueOnce(new Error("Gone from the server."));
    const gone = play.follow(shown(2), print(50));
    await play.follow(shown(1), print());
    await gone;
    expect(await things()).toMatchObject([{ name: "v1", version: 1 }]);
    expect(last).toMatchObject({ working: null, problem: null });
  });

  it("stays on a version that is picked again while another one is on its way", async () => {
    await play.follow(shown(1), print());
    const other = play.follow(shown(2), print());
    await play.follow(shown(1), print());
    await other;
    expect(await things()).toMatchObject([{ name: "v1", version: 1 }]);
    expect(last).toMatchObject({ working: null, problem: null });
    // And the other one can still be picked.
    await play.follow(shown(2), print());
    expect(await things()).toMatchObject([{ name: "v2", version: 2 }]);
  });

  it("copies what is on the table by then when the next version is on its way", async () => {
    await play.follow(shown(1), print());
    const { id } = (await settled()).things[0];
    const next = play.follow(shown(2), print());
    play.duplicate(id);
    await next;
    expect((await things()).map((t) => [t.name, t.version])).toEqual([["v2", 2], ["v2", 2]]);
  });

  it("leaves one copy when the table is cleared while the next version is on its way", async () => {
    await play.follow(shown(1), print());
    play.addCopy();
    const next = play.follow(shown(2), print());
    play.startOver();
    await next;
    expect((await things()).map((t) => t.version)).toEqual([2]);
  });

  it("says why the next version is not there when the table is cleared while it is on its way", async () => {
    await play.follow(shown(1), print());
    const next = play.follow(shown(3), print());
    play.startOver();
    await next;
    expect((await settled()).things.map((t) => t.version)).toEqual([1]);
    expect(last.problem).toBe("The model is too thin to collide with anything.");
    // Back to the version that is on the table: now it no longer matters.
    await play.follow(shown(1), print());
    expect((await settled()).problem).toBeNull();
  });

  it("goes on saying why the only version is not there when the table is cleared", async () => {
    await play.follow(shown(3), print());
    play.startOver();
    expect(await settled()).toMatchObject({ things: [], problem: "The model is too thin to collide with anything." });
  });

  it("resets a copy to its own place when the one the AI placed around the model is gone", async () => {
    const dice = copies("Die", 3, 0.02).map((o, i) => ({ ...o, anywhere: i > 0 }));
    await play.follow(shown(1, dice, 1), print());
    rest();
    const [first, second] = (await settled()).things.filter((t) => t.kind === "object");
    const [x, y] = stage.poses.get(second.id)!.position;
    play.remove(first.id);
    expect((await settled()).things).toHaveLength(3);
    play.resetObjects();
    rest();
    expect(second.name).toBe("Die 2");
    expect(Math.hypot(stage.poses.get(second.id)!.position[0] - x, stage.poses.get(second.id)!.position[1] - y)).toBeLessThan(3);
  });

  it("says why something could not be added", async () => {
    await play.follow(shown(1), print());
    vi.stubGlobal("fetch", async () => ({ ok: false, status: 404 }));
    play.addCopy(2);
    expect((await settled()).problem).toBe("Version 2 is no longer on the server.");
    for (let i = 0; i < MAX_THINGS; i++) play.addObject("phone");
    // The page turns off its buttons then.
    expect((await settled()).full).toBe(true);
    expect(last.things).toHaveLength(MAX_THINGS);
  });

  it("lets the loose objects drop when one of them could not be placed", async () => {
    await play.follow(shown(1), print());
    for (let i = 0; i < 600 && stage.frame(1 / 60); i++);
    expect(stage.frame(1 / 60)).toBe(false); // everything is at rest, so the table stands still
    // A coin that starts 50 mm above the table, and a wire that the table cannot take.
    const above = box([60, 0, 50], [80, 20, 53]);
    await play.follow(shown(1, [object("Wire", wire, false, 0.001), object("Coin", above, false, 0.007)], 2), print());
    expect((await things()).map((t) => t.name)).toEqual(["v1", "Coin"]);
    // The table runs again, or the coin would hang in the air until something else is touched.
    expect(stage.frame(1 / 60)).toBe(true);
  });

  it("puts down the loose objects it can when one of them is too thin for the table", async () => {
    await play.follow(shown(1, [object("Coin", coinMesh, false, 0.007)], 1), print());
    expect((await things()).map((t) => t.name)).toEqual(["v1", "Coin"]);
    await play.follow(shown(1, [object("Wire", wire, false, 0.001), object("Coin", coinMesh, false, 0.007)], 2), print());
    expect((await settled()).problem).toBe("The model is too thin to collide with anything.");
    expect((await things()).map((t) => t.name)).toEqual(["v1", "Coin"]);
    // Shown again as it is, the problem stays: the wire is still not on the table.
    await play.follow(shown(1, [object("Wire", wire, false, 0.001), object("Coin", coinMesh, false, 0.007)], 2), print());
    expect((await settled()).problem).toBe("The model is too thin to collide with anything.");
    play.resetObjects();
    // Without the wire all is well again.
    await play.follow(shown(1, [object("Coin", coinMesh, false, 0.007)], 3), print());
    expect((await settled()).problem).toBeNull();
    expect((await things()).map((t) => t.name)).toEqual(["v1", "Coin"]);
  });

  describe("shared by several pages", () => {
    let other: Snapshot;
    const names = (snapshot: Snapshot) => snapshot.things.map((t) => (t.version === undefined ? t.name : `v${t.version}`)).sort();
    const coins = [object("Coin", coinMesh, false, 0.007), object("Pin", box([90, 0, 0], [95, 5, 5]), false, 0.001)];

    it("puts what one page adds on the table in all of them, and in one that opens later", async () => {
      const second = openPage((snapshot) => (other = snapshot));
      await Promise.all([play.follow(shown(1), print()), second.follow(shown(1), print())]);
      play.addObject("mug");
      play.addCopy(2);
      second.addObject("phone");
      await settled();
      expect(names(last)).toEqual(["Mug", "Phone", "v1", "v2"]);
      expect(names(other)).toEqual(names(last));
      let later!: Snapshot;
      const third = openPage((snapshot) => (later = snapshot));
      await third.follow(shown(1), print());
      await settled();
      expect(names(later)).toEqual(names(last));
      // Each page selects what was added in it, and leaves the choice alone otherwise.
      const chosen = (s: Snapshot) => s.things.find((t) => t.id === s.selected)?.name;
      expect([chosen(last), chosen(other), chosen(later)]).toEqual(["v2", "Phone", "v1"]);
    });

    it("takes things off, copies and clears in every page", async () => {
      const second = openPage((snapshot) => (other = snapshot));
      await Promise.all([play.follow(shown(1, coins, 1), print()), second.follow(shown(1, coins, 1), print())]);
      await settled();
      expect(names(other)).toEqual(["Coin", "Pin", "v1"]);
      const id = (s: Snapshot, name: string) => s.things.find((t) => t.name === name)!.id;
      play.duplicate(id(last, "Coin"));
      second.remove(id(other, "Pin"));
      await settled();
      expect(names(last)).toEqual(["Coin", "Coin", "v1"]);
      expect(names(other)).toEqual(names(last));
      // What was taken off stays off when the next version keeps the objects.
      await Promise.all([play.follow(shown(2, coins, 1), print()), second.follow(shown(2, coins, 1), print())]);
      await settled();
      expect(names(last)).toEqual(["Coin", "Coin", "v2"]);
      play.addObject("book");
      second.startOver();
      await settled();
      expect(names(last)).toEqual(["Coin", "Pin", "v2"]);
      expect(names(other)).toEqual(names(last));
    });

    it("tells several of a kind apart, though they share their shape", async () => {
      const second = openPage((snapshot) => (other = snapshot));
      const dice = copies("Die", 3, 0.02).map((o, i) => ({ ...o, anywhere: i > 0 }));
      await Promise.all([play.follow(shown(1, dice, 1), print()), second.follow(shown(1, dice, 1), print())]);
      await settled();
      expect(names(last)).toEqual(["Die", "Die 2", "Die 3", "v1"]);
      expect(names(other)).toEqual(names(last));
      const id = (s: Snapshot, name: string) => s.things.find((t) => t.name === name)!.id;
      play.duplicate(id(last, "Die 3"));
      await settled();
      play.duplicate(last.selected!); // the copy is one of Die 3 too
      second.remove(id(other, "Die 2"));
      await settled();
      expect(names(last)).toEqual(["Die", "Die 3", "Die 3", "Die 3", "v1"]);
      expect(names(other)).toEqual(names(last));
      const later = openPage((snapshot) => (other = snapshot));
      await later.follow(shown(1, dice, 1), print());
      await settled();
      expect(names(other)).toEqual(names(last));
    });

    it("keeps what can go anywhere clear of everything when a page opens on a table with things on it", async () => {
      const dice = [object("Coin", box([60, 0, 0], [80, 20, 3]), false, 0.007), ...copies("Die", 4, 0.02)];
      await play.follow(shown(1, dice, 1), print());
      play.addObject("phone");
      play.addObject("book");
      play.addCopy(2);
      await settled();
      const later = openPage((snapshot) => (other = snapshot));
      await later.follow(shown(1, dice, 1), print());
      await settled();
      expect(names(other)).toEqual(["Book", "Coin", "Die", "Die 2", "Die 3", "Die 4", "Phone", "v1", "v2"]);
      // What starts inside something else is pushed away by it. (Falling the last 3 mm moves things by 1 to 2 mm.)
      const start = new Map(stage.poses);
      rest();
      for (const { id, name } of other.things) {
        const [a, b] = [start.get(id)!.position, stage.poses.get(id)!.position];
        expect(Math.hypot(a[0] - b[0], a[1] - b[1]), name).toBeLessThan(3);
      }
    });

    it("swaps every copy of the version on show for the next one, and no copy of another version", async () => {
      await play.follow(shown(1), print());
      play.addCopy();
      play.addCopy(2);
      await settled();
      await play.follow(shown(2), print());
      expect(names(last)).toEqual(["v2", "v2", "v2"]);
      await play.follow(shown(1), print());
      await settled();
      expect(names(last)).toEqual(["v1", "v1", "v2"]);
    });

    it("puts the AI's objects down once there is room for them", async () => {
      await play.follow(shown(1), print());
      for (let i = 0; i < 19; i++) play.addObject("phone");
      await settled();
      expect(last.things).toHaveLength(20);
      tell(withNewObjects(contents));
      await play.follow(shown(1, coins, 1), print());
      expect((await settled()).problem).toBe("The table is full: 20 things at most. Remove 2 to make room for Coin, Pin.");
      play.remove(last.things.find((t) => t.kind === "phone")!.id);
      expect((await settled()).problem).toBe("The table is full: 20 things at most. Remove one to make room for Pin.");
      expect(names(last)).toContain("Coin");
      play.remove(last.things.find((t) => t.kind === "phone")!.id);
      expect((await settled()).problem).toBeNull();
      expect(names(last)).toContain("Pin");
      expect(last.things).toHaveLength(20);
    });

    it("puts nothing down twice when changes arrive faster than the table follows", async () => {
      stage.resets = 0;
      const following = play.follow(shown(1, coins, 1), print());
      play.addObject("mug");
      play.addCopy(2);
      play.addObject("book");
      await following;
      play.addObject("weight");
      play.startOver();
      play.addObject("mug");
      await settled();
      expect(names(last)).toEqual(["Coin", "Mug", "Pin", "v1"]);
      expect(stage.resets).toBe(1); // cleared once, although the mug came before that was done
    });

    it("shows an empty table when everything had been taken off before the page opened", async () => {
      tell(changeTable(contents, { type: "remove", id: "model" }));
      await play.follow(shown(1), print());
      expect(await settled()).toMatchObject({ things: [], ready: true, problem: null });
      play.addObject("mug");
      expect(names(await settled())).toEqual(["Mug"]);
    });

    it("keeps a bare copy bare and the model with what it holds, whatever was loaded when", async () => {
      const phone = [object("Phone", lidMesh, true, 0.185)];
      const holds = (s: Snapshot) => s.things.map((t) => t.holds);
      await play.follow(shown(1), print());
      play.addCopy(2);
      await settled();
      // Something else changes while the version is on its way to the table.
      let arrive!: () => void;
      const way = new Promise<void>((resolve) => (arrive = resolve));
      vi.mocked(getMass).mockImplementation(async (version, settings) => (await way, printed(meshes[version], settings)));
      const following = play.follow(shown(2, phone, 1), print(100));
      play.addObject("mug");
      await settled();
      arrive();
      await following;
      await settled();
      expect(holds(last)).toEqual([["Phone"], [], []]);
      // A page that opens now has v2 with the phone from the start.
      const second = openPage((snapshot) => (other = snapshot));
      await second.follow(shown(2, phone, 1), print(100));
      await settled();
      expect(holds(other)).toEqual(holds(last));
      play.startOver();
      await settled();
      expect([holds(last), holds(other)]).toEqual([[["Phone"]], [["Phone"]]]);
    });

    it("takes a copy the table cannot take off the list again, and says why in the page that added it", async () => {
      const second = openPage((snapshot) => (other = snapshot));
      await Promise.all([play.follow(shown(1), print()), second.follow(shown(1), print())]);
      play.addCopy(3);
      play.addObject("book");
      await settled();
      // Left on the list, it would take up a place that nobody can see or free.
      expect(contents.items.map((i) => i.kind)).toEqual(["model", "book"]);
      expect([last.problem, other.problem]).toEqual(["The model is too thin to collide with anything.", null]);
      second.addObject("mug");
      expect((await settled()).problem).not.toBeNull(); // not this page's doing
      play.addObject("phone");
      expect((await settled()).problem).toBeNull();
      expect(names(last)).toEqual(["Book", "Mug", "Phone", "v1"]);
      expect(names(other)).toEqual(names(last));
    });

    it("keeps saying why a version is not on the table when things change in another page", async () => {
      const second = openPage((snapshot) => (other = snapshot));
      await Promise.all([play.follow(shown(1), print()), second.follow(shown(1), print())]);
      await play.follow(shown(3), print());
      second.addObject("mug");
      expect((await settled()).problem).toBe("The model is too thin to collide with anything.");
      expect(names(last)).toEqual(["Mug", "v1"]);
      await play.follow(shown(1), print());
      expect((await settled()).problem).toBeNull();
    });

    it("puts down everything else when the table refuses the first version", async () => {
      play.addObject("mug");
      await play.follow(shown(3), print());
      expect(names(await settled())).toEqual(["Mug"]);
      play.addObject("book");
      play.addCopy(1);
      expect(names(await settled())).toEqual(["Book", "Mug", "v1"]);
      expect(last.problem).toBe("The model is too thin to collide with anything.");
      await play.follow(shown(2), print());
      expect(names(await settled())).toEqual(["Book", "Mug", "v1", "v2"]);
      expect(last.problem).toBeNull();
    });

    it("does not look like a table that is still being set when the first version is refused", async () => {
      await play.follow(shown(3), print());
      play.startOver();
      await play.setPrint(print(100));
      expect(await settled()).toMatchObject({ things: [], ready: false, working: null, problem: "The model is too thin to collide with anything." });
    });

    it("is full when copies that belong to another version take up places", async () => {
      await play.follow(shown(1, coins, 1), print());
      await settled();
      for (let i = 0; i < 5; i++) play.duplicate(last.things.find((t) => t.name === "Coin")!.id);
      await play.follow(shown(2), print());
      for (let i = 0; i < 13; i++) play.addObject("mug");
      expect((await settled()).full).toBe(false);
      play.addObject("mug");
      expect((await settled()).full).toBe(true); // the server takes no more, although only 15 things are here
      expect(last.things).toHaveLength(15);
    });

    it("leaves the AI's objects their place when other things are on the table before the page opens", async () => {
      await play.follow(shown(1, coins, 1), print());
      play.addObject("phone");
      play.addCopy();
      await settled();
      const later = openPage((snapshot) => (other = snapshot));
      await later.follow(shown(1, coins, 1), print());
      await settled();
      expect(names(other)).toEqual(["Coin", "Phone", "Pin", "v1", "v1"]);
      // Before anything moves: what starts inside something else is pushed away by it. Corners as drawn, mm.
      const corners: Record<string, [number, number, number, number]> = { Coin: [60, 0, 80, 20], Pin: [90, 0, 95, 5], Phone: [-36, -74, 36, 74], v1: [0, 0, 40, 40] };
      const areas = other.things.map(({ id, name }) => {
        const [x, y] = stage.poses.get(id)!.position, [left, front, right, back] = corners[name];
        return { name, left: x + left, right: x + right, front: y + front, back: y + back };
      });
      const touching = areas.flatMap((a, i) => areas.slice(i + 1).filter((b) => a.left < b.right && b.left < a.right && a.front < b.back && b.front < a.back).map((b) => `${a.name} and ${b.name}`));
      expect(touching).toEqual([]);
    });
  });
});
