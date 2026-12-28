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
import { encodeViewerMesh } from "../../src/viewer/viewer-server.js";
import { getMass, getObjectMass } from "../../viewer/src/lib/api.js";
import { decodeViewerMesh, type ViewerMesh } from "../../viewer/src/lib/mesh.js";
import type { ShownObject } from "../../viewer/src/lib/objects.js";
import { TablePlay, type Print, type Shown, type Snapshot } from "../../viewer/src/table/play.js";
import { box } from "../helpers/meshes.js";
import { solidMass } from "../physics/shapes.js";

/** The page's frame loop, which the stage drives: run by hand here. Returns whether anything moved. */
const stage = vi.hoisted(() => ({ frame: (_seconds: number): boolean => false }));

vi.mock("../../viewer/src/table/stage.js", () => ({
  TableStage: class {
    constructor(_table: unknown, frame: (seconds: number) => boolean) {
      stage.frame = frame;
    }
    canvas = { style: {}, addEventListener() {}, setPointerCapture() {}, ownerDocument: { addEventListener() {} } };
    view = [0, 1, 0];
    target = [0, 0];
    orbiting = true;
    addModel() {}
    addObject() {}
    remove() {}
    setPose() {}
    invalidate() {}
    setThread() {}
    setArrow() {}
    setRing() {}
    frame() {}
    resetView() {}
    dispose() {}
    pick() {
      return null;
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
  return { name, color: "#4a6fa5", held, printed: weight === undefined, mass, mesh: viewerMesh(mesh) };
}
const shown = (version: number, objects: ShownObject[] = [], revision = 0): Shown => ({ version, title: `v${version}`, mesh: viewerMesh(meshes[version]), objects, revision });

describe("the table of the Try it tab", () => {
  let play: TablePlay;
  let last: Snapshot;
  /** Lets the snapshot that is queued after every change arrive. */
  const settled = async () => {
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
    play = new TablePlay((snapshot) => (last = snapshot), () => {});
  });
  afterEach(() => {
    play.dispose();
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
    await play.addCopy(2, "v2");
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
    await play.addCopy(2, "v2");
    const before = shapes.built;
    await play.follow(shown(2), print());
    expect(shapes.built).toBe(before);
    expect((await things()).map((t) => t.version)).toEqual([2, 2]);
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
});
