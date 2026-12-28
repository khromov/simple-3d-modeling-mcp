/**
 * Worker thread of StressService: one force test per message.
 *
 * In the published package this is dist/fea/stress-worker.js and imports work as
 * usual. In tests it runs straight from this .ts file: Node strips the types, but
 * it does not map the ".js" in our import paths to the ".ts" files that exist. So
 * this file imports nothing from the project statically; it first teaches Node that
 * mapping and then loads the solver. Bun does the mapping by itself. The solver
 * and what it imports must stick to syntax that can simply be erased (no enums,
 * no constructor parameter properties).
 */

import * as nodeModule from "node:module";
import { parentPort } from "node:worker_threads";
import type { Mesh } from "../geometry/mesh.js";
import type { StressResult } from "../lab/types.js";
import type { StressModel } from "./solver.js";

export interface StressJob {
  id: number;
  mesh: Mesh;
  model: StressModel;
}

export type StressReply =
  | { id: number; type: "progress"; progress: number }
  | { id: number; type: "done"; result: StressResult }
  /** `user`: the message is meant for the user (UserError), not a bug. */
  | { id: number; type: "failed"; message: string; user: boolean };

if (import.meta.url.endsWith(".ts") && !process.versions.bun) {
  nodeModule.registerHooks({
    resolve(specifier, context, next) {
      const local = specifier.startsWith(".") && specifier.endsWith(".js") && context.parentURL?.endsWith(".ts");
      return next(local ? specifier.slice(0, -3) + ".ts" : specifier, context);
    },
  });
}

const { solveModel } = await import("./solver.js");
const port = parentPort!;

port.on("message", ({ id, mesh, model }: StressJob) => {
  const send = (reply: StressReply, transfer: ArrayBuffer[] = []) => port.postMessage(reply, transfer);
  let last = 0;
  try {
    const result = solveModel(mesh, model, {
      onProgress(progress) {
        const now = performance.now();
        if (now - last < 100) return;
        last = now;
        send({ id, type: "progress", progress });
      },
    });
    const { positions, indices, displacement, stress, usage } = result.field;
    send({ id, type: "done", result }, [positions, indices, displacement, stress, usage].map((a) => a.buffer as ArrayBuffer));
  } catch (e) {
    send({ id, type: "failed", message: (e as Error).message, user: (e as Error).name === "UserError" });
  }
});
