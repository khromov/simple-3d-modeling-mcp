/** Validation and defaults of a force test setup, for the viewer's PUT requests and the MCP tools. */

import { z } from "zod";
import { UserError } from "../errors.js";
import { DEFAULT_PRINT } from "./materials.js";
import type { PrintSettings, StressSetup, Vec3 } from "./types.js";

/**
 * Three numbers, such as [x, y, z]. An array of length 3 and not z.tuple(): that becomes a list under `items`,
 * which JSON Schema 2020-12 does not allow, and Claude drops every tool whose input schema is invalid.
 */
export const vec3Of = (value: z.ZodNumber) => z.array(value).length(3) as unknown as z.ZodType<Vec3, Vec3>;

/** A coordinate. Far beyond these bounds a 32-bit float is Infinity. */
const mm = z.number().min(-10_000).max(10_000);
export const vec3 = vec3Of(mm);

export const materialSchema = z.enum(["pla", "petg", "abs", "asa", "pc", "pa", "custom"]);

export const printSchema = z.object({
  material: materialSchema.describe("Plastic. pa = nylon. custom = your own numbers in `custom`, the rest from PLA."),
  custom: z
    .object({
      density: z.number().min(0.1).max(10).optional().describe("g/cm³"),
      modulus: z.number().min(10).max(50_000).optional().describe("Stiffness along the layers, MPa"),
      modulusAcross: z.number().min(10).max(50_000).optional().describe("Stiffness across the layers, MPa"),
      poisson: z.number().min(0).max(0.45).optional(),
      strength: z.number().min(0.5).max(1000).optional().describe("Tensile strength along the layers, MPa"),
      strengthAcross: z.number().min(0.5).max(1000).optional().describe("Tensile strength across the layers, MPa"),
      glassTransition: z.number().min(-50).max(400).optional().describe("°C"),
    })
    .optional()
    .describe("Replaces values of the material, e.g. from the filament's data sheet. They stay until another plastic is named; {} removes them."),
  walls: z.number().int().min(1).max(50).describe("Number of perimeters"),
  topBottomLayers: z.number().int().min(0).max(200).describe("Solid layers at the top and bottom"),
  infill: z.number().min(0).max(100).describe("Infill in percent"),
  lineWidth: z.number().min(0.1).max(2).describe("mm"),
  layerHeight: z.number().min(0.04).max(1.2).describe("mm"),
  up: z.enum(["x", "y", "z"]).describe("Model axis that points away from the print bed. Parts are weakest when pulled along it."),
});

export const selectorSchema = z.union([
  z.object({ side: z.enum(["bottom", "top", "left", "right", "front", "back"]) }).strict(),
  z.object({ point: vec3, radius: z.number().min(0.1).max(10_000).optional() }).strict(),
  z.object({ box: z.object({ min: vec3, max: vec3 }) }).strict(),
]);

export const supportSchema = z.object({
  at: selectorSchema,
  kind: z.enum(["fixed", "resting"]).describe("fixed = screwed or glued down; resting = just lying on something"),
});

const newtons = z.number().min(-1_000_000).max(1_000_000);
export const loadSchema = z.object({
  at: selectorSchema,
  force: vec3Of(newtons).describe("Total force [x, y, z] in newtons. 1 kg hanging or resting = [0, 0, -9.81]."),
});

export const setupSchema = z.object({
  print: printSchema,
  supports: z.array(supportSchema).max(32),
  loads: z.array(loadSchema).max(32),
  ownWeight: z.boolean(),
  temperature: z.number().min(-40).max(200),
  quality: z.enum(["fast", "normal", "fine"]),
});

/**
 * Applies changed print settings. What is left out stays as it is, custom numbers too: new ones are added to
 * those the plastic already has, and an empty `custom` removes them. Naming another plastic drops the numbers
 * of the old one, as picking one in the viewer's form does.
 */
export function changePrint(current: PrintSettings, change: Partial<PrintSettings> = {}): PrintSettings {
  const next = { ...current, ...change };
  const same = change.material === undefined || change.material === current.material;
  if (same && change.custom && Object.keys(change.custom).length > 0) next.custom = { ...current.custom, ...change.custom };
  if (!same && change.material !== "custom" && !change.custom) next.custom = undefined;
  if (next.custom && Object.keys(next.custom).length === 0) next.custom = undefined;
  if (next.custom === undefined) delete next.custom;
  return next;
}

export function defaultSetup(): StressSetup {
  return {
    print: { ...DEFAULT_PRINT },
    supports: [{ at: { side: "bottom" }, kind: "fixed" }],
    loads: [],
    ownWeight: true,
    temperature: 23,
    quality: "normal",
  };
}

/** Parses untrusted input; throws a UserError naming the first field that is wrong. */
export function parseWith<T>(schema: z.ZodType<T>, input: unknown): T {
  const r = schema.safeParse(input);
  if (r.success) return r.data;
  const issue = r.error.issues[0];
  throw new UserError(`${issue.path.join(".") || "input"}: ${issue.message}`);
}
