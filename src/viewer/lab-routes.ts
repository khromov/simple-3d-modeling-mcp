/**
 * The viewer server's /lab/ endpoints: materials, the force test setup, face
 * picking, mass properties and results. The caller has already checked the
 * Host header, and the Origin for anything but GET.
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import { UserError } from "../errors.js";
import { resolveFaces } from "../lab/faces.js";
import { encodeStressField } from "../lab/field.js";
import type { Lab } from "../lab/lab.js";
import { DEFAULT_PRINT, MATERIALS, resolveMaterial } from "../lab/materials.js";
import { massOf } from "../lab/objects.js";
import { parseWith, printSchema, selectorSchema, setupSchema } from "../lab/setup.js";
import { massProperties, voxelize } from "../lab/voxelize.js";
import type { ModelVersion } from "./viewer-state.js";

const MAX_BODY_BYTES = 64 * 1024;
/** Plenty for a centre of mass, and quick enough to run between two frames. */
const MASS_CELLS = 40_000;

/** Handles a /lab/ request; returns false when there is no such endpoint or version. */
export async function handleLab(
  req: IncomingMessage,
  res: ServerResponse,
  path: string,
  lab: Lab,
  getVersion: (version: number) => ModelVersion | undefined,
): Promise<boolean> {
  if (path === "/lab/materials" && req.method === "GET") {
    json(res, { materials: Object.values(MATERIALS), defaults: DEFAULT_PRINT });
    return true;
  }
  const m = /^\/lab\/(setup|faces|mass|stress)\/(\d+)(?:\/(\d+))?$/.exec(path);
  const model = m && getVersion(Number(m[2]));
  if (!m || !model) return false;
  const { version } = model;

  try {
    switch (`${req.method} ${m[1]}`) {
      case "GET setup":
        json(res, lab.setup(version));
        return true;
      case "PUT setup": {
        lab.setSetup(version, parseWith(setupSchema, await readJson(req)));
        json(res, lab.setup(version));
        return true;
      }
      case "POST faces":
        json(res, resolveFaces(model.mesh, parseWith(selectorSchema, await readJson(req))));
        return true;
      case "POST mass": {
        const print = parseWith(printSchema, await readJson(req));
        if (m[3] !== undefined) {
          // One of the objects shown with the model.
          const object = model.objects[Number(m[3])];
          if (!object) return false;
          json(res, massOf(object, print));
          return true;
        }
        json(res, massProperties(voxelize(model.mesh, print, { maxCells: MASS_CELLS }), resolveMaterial(print), print));
        return true;
      }
      case "POST stress":
        // The outcome, including a failure, reaches the page over the WebSocket.
        lab.run(model).catch(() => {});
        res.writeHead(202);
        res.end();
        return true;
      case "GET stress": {
        const result = lab.result(version);
        if (!result) return false;
        res.writeHead(200, { "Content-Type": "application/octet-stream", "Cache-Control": "no-cache" });
        res.end(encodeStressField(result.field));
        return true;
      }
      default:
        return false;
    }
  } catch (e) {
    if (!(e instanceof UserError)) throw e;
    json(res, { error: e.message }, 400);
    return true;
  }
}

function json(res: ServerResponse, body: unknown, status = 200): void {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-cache" });
  res.end(JSON.stringify(body));
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw new UserError("The request is too large.");
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new UserError("The request is not valid JSON.");
  }
}
