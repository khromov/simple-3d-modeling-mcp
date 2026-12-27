/**
 * Worker thread of PhysicsService: one table test per message. Weighing the part,
 * building its collision shape and the tests take up to several seconds, during
 * which the main thread must keep serving the viewer.
 *
 * Runs from the .ts sources in tests; see src/fea/stress-worker.ts for how, and for
 * the syntax this and what it imports must stick to.
 */

import * as nodeModule from "node:module";
import { parentPort } from "node:worker_threads";
import type { Mesh } from "../geometry/mesh.js";
import type { MassProperties, PrintSettings, Vec3 } from "../lab/types.js";
import type { CollisionShape, Pose } from "./world.js";

export type TableTest = { /** Degrees, like OpenSCAD's rotate(). */ rotation?: Vec3 } & (
  | { test: "stand" }
  | { test: "tip"; directions?: number[] }
  | { test: "push"; directions?: number[]; height?: number }
  | { test: "drop"; height: number }
);

export interface PhysicsJob {
  id: number;
  /** Identifies the mesh, so that its shape is built only once. */
  key: string;
  mesh: Pick<Mesh, "positions" | "indices">;
  print: PrintSettings;
  run: TableTest;
}

export interface PhysicsOutcome {
  /** What happened, in words. */
  report: string;
  /** Where the model ended up, or gave way. */
  pose: Pose;
  mass: MassProperties;
  friction: number;
  /** Volume of the collision shape compared with the model. */
  volumeRatio: number;
}

export type PhysicsReply = { id: number; outcome: PhysicsOutcome } | { id: number; error: string };

if (import.meta.url.endsWith(".ts") && !process.versions.bun) {
  nodeModule.registerHooks({
    resolve(specifier, context, next) {
      const local = specifier.startsWith(".") && specifier.endsWith(".js") && context.parentURL?.endsWith(".ts");
      return next(local ? specifier.slice(0, -3) + ".ts" : specifier, context);
    },
  });
}

const { resolveMaterial } = await import("../lab/materials.js");
const { massProperties, voxelize } = await import("../lab/voxelize.js");
const { loadRapier } = await import("./rapier.js");
const { describeDrop, describePush, describeStand, describeTip, weakestDirection } = await import("./report.js");
const { testDrop, testPush, testStand, testTip } = await import("./tests.js");
const { buildCollisionShape } = await import("./world.js");

/** Plenty for a centre of mass. */
const MASS_CELLS = 40_000;
const MAX_SHAPES = 8;
const shapes = new Map<string, CollisionShape>();
const port = parentPort!;

port.on("message", async ({ id, key, mesh, print, run }: PhysicsJob) => {
  try {
    const R = await loadRapier();
    const material = resolveMaterial(print);
    const mass = massProperties(voxelize(mesh, print, { maxCells: MASS_CELLS }), material, print);
    let shape = shapes.get(key);
    if (!shape) {
      shapes.set(key, (shape = buildCollisionShape(R, mesh)));
      if (shapes.size > MAX_SHAPES) shapes.delete(shapes.keys().next().value!);
    }
    const part = { shape, mass, friction: material.frictionOnWood };
    const { rotation } = run;
    let report: string;
    let pose: Pose;
    if (run.test === "stand") {
      const r = testStand(R, part, { rotation });
      [report, pose] = [describeStand(r), r.pose];
    } else if (run.test === "tip") {
      const r = testTip(R, part, { rotation, directions: run.directions });
      [report, pose] = [describeTip(r), weakestDirection(r)!.pose];
    } else if (run.test === "push") {
      const r = (run.directions ?? [0]).map((direction) => testPush(R, part, { rotation, direction, height: run.height }));
      [report, pose] = [r.map(describePush).join("\n"), r[0].pose];
    } else {
      const r = testDrop(R, part, { rotation, height: run.height });
      [report, pose] = [describeDrop(r), r.pose];
    }
    port.postMessage({ id, outcome: { report, pose, mass, friction: part.friction, volumeRatio: shape.volumeRatio } } satisfies PhysicsReply);
  } catch (e) {
    port.postMessage({ id, error: (e as Error).message } satisfies PhysicsReply);
  }
});
