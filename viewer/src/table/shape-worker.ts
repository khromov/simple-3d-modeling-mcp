/** Web worker: builds collision shapes, which takes seconds for large meshes. */

import RAPIER from "@dimforge/rapier3d-simd-compat";
import { buildCollisionShape } from "../../../src/physics/shape.js";
import type { ShapeReply, ShapeRequest } from "./shapes.js";

const ready = RAPIER.init();

self.onmessage = async ({ data }: MessageEvent<ShapeRequest>) => {
  let reply: ShapeReply;
  try {
    await ready;
    reply = { id: data.id, shape: buildCollisionShape(RAPIER, { positions: data.positions }) };
  } catch (e) {
    reply = { id: data.id, error: e instanceof Error ? e.message : String(e) };
  }
  self.postMessage(reply);
};
