/** Calls to the viewer server's /lab/ endpoints (src/viewer/lab-routes.ts). Errors carry the server's own explanation. */

import type { FaceRegion, FaceSelector, MassProperties, Material, PrintSettings, StressField, StressSetup } from "../../../src/lab/types.js";
import { decodeStressField } from "./stress-field.js";

async function request(path: string, method = "GET", body?: unknown): Promise<Response> {
  const res = await fetch(path, { method, body: body === undefined ? undefined : JSON.stringify(body) });
  if (res.ok) return res;
  let message = `The viewer server answered with an error (${res.status}).`;
  try {
    message = (await res.json()).error ?? message;
  } catch {
    // Not one of the lab's own errors.
  }
  throw new Error(message);
}

let materials: Promise<{ materials: Material[]; defaults: PrintSettings }> | null = null;
/** Asked for once: they do not change while the server runs. */
export function getMaterials(): Promise<{ materials: Material[]; defaults: PrintSettings }> {
  materials ??= request("/lab/materials").then((res) => res.json());
  materials.catch(() => (materials = null));
  return materials;
}
export const getSetup = async (version: number): Promise<StressSetup> => (await request(`/lab/setup/${version}`)).json();
export const putSetup = async (version: number, setup: StressSetup): Promise<StressSetup> => (await request(`/lab/setup/${version}`, "PUT", setup)).json();
export const findFaces = async (version: number, at: FaceSelector): Promise<FaceRegion> => (await request(`/lab/faces/${version}`, "POST", at)).json();
export const getMass = async (version: number, print: PrintSettings): Promise<MassProperties> => (await request(`/lab/mass/${version}`, "POST", print)).json();
/** Weight of an object shown with the model, when it is printed like the model. */
export const getObjectMass = async (version: number, index: number, print: PrintSettings): Promise<MassProperties> => (await request(`/lab/mass/${version}/${index}`, "POST", print)).json();
/** Starts a run; progress and the outcome arrive as stress-status messages. */
export const startStress = async (version: number): Promise<void> => void (await request(`/lab/stress/${version}`, "POST"));
export const getStressField = async (version: number): Promise<StressField> => decodeStressField(await (await request(`/lab/stress/${version}`)).arrayBuffer());
