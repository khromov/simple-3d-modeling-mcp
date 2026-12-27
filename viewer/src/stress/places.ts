/** Plain words and arithmetic for what the user puts on the model: held faces and loads. No DOM, no three.js. */

import { bendScale } from "../../../src/lab/colors.js";
import type { FaceRegion, FaceSelector, Load, SagPoint, Side, Support, Vec3 } from "../../../src/lab/types.js";

/** N per kg, as in src/lab/report.ts. */
export const G = 9.81;

export type Unit = "kg" | "N";
export type Direction = "down" | "up" | "into" | "out" | "right" | "left" | "back" | "front" | "custom";

export const SIDES: { id: Side; label: string }[] = [
  { id: "bottom", label: "Bottom side" },
  { id: "top", label: "Top side" },
  { id: "left", label: "Left side" },
  { id: "right", label: "Right side" },
  { id: "front", label: "Front side" },
  { id: "back", label: "Back side" },
];

export const DIRECTIONS: { id: Exclude<Direction, "custom">; label: string; vector?: Vec3 }[] = [
  { id: "down", label: "Down", vector: [0, 0, -1] },
  { id: "up", label: "Up", vector: [0, 0, 1] },
  { id: "into", label: "Into the face" },
  { id: "out", label: "Out of the face" },
  { id: "right", label: "Right (+X)", vector: [1, 0, 0] },
  { id: "left", label: "Left (-X)", vector: [-1, 0, 0] },
  { id: "back", label: "Back (+Y)", vector: [0, 1, 0] },
  { id: "front", label: "Front (-Y)", vector: [0, -1, 0] },
];

export const KINDS: { id: Support["kind"]; label: string; title: string }[] = [
  { id: "fixed", label: "Fixed", title: "Screwed or glued down: it cannot move or turn" },
  { id: "resting", label: "Resting", title: "Only lying on something: it can slide and turn" },
];

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const round = (v: number, digits = 3) => Math.round(v * 10 ** digits) / 10 ** digits;
/** Hundredths of a millimetre are far below what a click means; short numbers keep the setup readable for the AI. */
export const roundPoint = (p: Vec3): Vec3 => [round(p[0]), round(p[1]), round(p[2])];

/** True when the region has one main direction to push along (a full cylinder wall has none). */
export const hasNormal = (region: FaceRegion | undefined): region is FaceRegion => region !== undefined && dot(region.normal, region.normal) > 0.5;

export const newtonsOf = (force: Vec3): number => Math.hypot(...force);
export const toUnit = (newtons: number, unit: Unit): number => round(unit === "kg" ? newtons / G : newtons);
export const toNewtons = (amount: number, unit: Unit): number => (unit === "kg" ? amount * G : amount);

/** Which of the listed directions a force follows; "custom" for anything else (the AI can set any vector). */
export function directionOf(force: Vec3, region: FaceRegion | undefined): Direction {
  const newtons = newtonsOf(force);
  if (newtons === 0) return "down";
  const along = (v: Vec3) => dot(force, v) / newtons > 0.99999;
  for (const { id, vector } of DIRECTIONS) if (vector && along(vector)) return id;
  if (hasNormal(region)) {
    if (along([-region.normal[0], -region.normal[1], -region.normal[2]])) return "into";
    if (along(region.normal)) return "out";
  }
  return "custom";
}

/** A force of this size in this direction. "custom", or a face without a direction, keeps the way `current` points. */
export function forceAlong(direction: Direction, newtons: number, region: FaceRegion | undefined, current: Vec3 = [0, 0, -1]): Vec3 {
  let vector = DIRECTIONS.find((d) => d.id === direction)?.vector;
  if (!vector && hasNormal(region) && (direction === "into" || direction === "out")) {
    const sign = direction === "into" ? -1 : 1;
    vector = [region.normal[0] * sign, region.normal[1] * sign, region.normal[2] * sign];
  }
  if (!vector) {
    const l = newtonsOf(current);
    vector = l > 0 ? [current[0] / l, current[1] / l, current[2] / l] : [0, 0, -1];
  }
  // + 0 turns -0 into 0, which would otherwise count as a change of the setup.
  return [round(vector[0] * newtons, 5) + 0, round(vector[1] * newtons, 5) + 0, round(vector[2] * newtons, 5) + 0];
}

/** "1.5 kg" */
export const amountText = (load: Load, unit: Unit): string => `${toUnit(newtonsOf(load.force), unit)} ${unit}`;

/** Which way a face looks, in the words of the sides. */
function facing(region: FaceRegion): string {
  if (!hasNormal(region)) return "Curved face";
  const names: [string, Vec3][] = [
    ["Top face", [0, 0, 1]],
    ["Bottom face", [0, 0, -1]],
    ["Right face", [1, 0, 0]],
    ["Left face", [-1, 0, 0]],
    ["Back face", [0, 1, 0]],
    ["Front face", [0, -1, 0]],
  ];
  return names.find(([, n]) => dot(n, region.normal) > 0.97)?.[0] ?? "Sloped face";
}

/** What a selector covers, for the list: "Top face", "Round patch, 10 mm, on the top face". */
export function placeName(at: FaceSelector, region: FaceRegion | undefined): string {
  if ("side" in at) return SIDES.find((s) => s.id === at.side)!.label;
  if ("box" in at) return "Surface in a box";
  const face = region ? facing(region) : "Face";
  return at.radius === undefined ? face : `Round patch on the ${face.toLowerCase()}`;
}

/** Equal selectors have equal keys, whoever wrote them. */
export function selectorKey(at: FaceSelector): string {
  if ("side" in at) return at.side;
  if ("point" in at) return `${at.point.join(",")}/${at.radius ?? "face"}`;
  return `${at.box.min.join(",")}..${at.box.max.join(",")}`;
}

/** 1, 2 or 5 times a power of ten, at most `v`. */
export function niceBelow(v: number): number {
  const power = 10 ** Math.floor(Math.log10(v));
  return [5, 2, 1].find((s) => s * power <= v * 1.0000001)! * power;
}

// ---------------------------------------------------------------------------
// Showing a result
// ---------------------------------------------------------------------------

/** Movement in mm with as many digits as make sense, like the report the AI gets. */
export function movementText(mm: number): string {
  return `${mm >= 10 ? mm.toFixed(1) : mm >= 0.01 || mm === 0 ? mm.toFixed(2) : Number(mm.toPrecision(1))} mm`;
}

/** Labels of summary.sag: short under a column, long for sentences and screen readers. */
export function momentText(hours: number): { short: string; long: string } {
  if (hours === 0) return { short: "Now", long: "Right away" };
  if (hours < 24) return { short: `${hours} h`, long: `After ${hours} hours` };
  const units: [number, string, string][] = [
    [24 * 365, "yr", "year"],
    [24 * 7, "wk", "week"],
    [24, "d", "day"],
  ];
  const [size, short, long] = units.find(([s]) => hours >= s && hours % s === 0) ?? [24, "d", "day"];
  const count = Math.round(hours / size);
  return { short: `${count} ${short}`, long: `After ${count} ${long}${count === 1 ? "" : "s"}` };
}

/** How many times the instant bend the part has bent at each moment. */
export const sagFactor = (sag: SagPoint[], index: number): number => (sag[0]?.deflection > 0 ? sag[index].deflection / sag[0].deflection : 1);

/** The stops of the "bending drawn" slider: 1, 2, 5, 10 … past what bends the picture out of shape. */
export function bendSteps(largest: number, diagonal: number): number[] {
  const steps = [1];
  const limit = Math.max(10, (0.4 * diagonal) / Math.max(largest, 1e-9));
  for (let power = 1; steps.at(-1)! < limit && power < 1e9; power *= 10) steps.push(...[2, 5, 10].map((s) => s * power).filter((s) => s <= limit * 1.0001));
  return [...new Set(steps)];
}

/** Starts from bendScale(), but leaves room for the sag: after years, the bend may fill a third of the part's size. */
export function defaultBend(sag: SagPoint[], instant: number, diagonal: number): number {
  const start = bendScale(instant, diagonal);
  const last = Math.max(instant, ...sag.map((s) => s.deflection));
  if (start === 1 || !(last > 0)) return 1;
  return Math.max(1, Math.min(start, niceBelow((0.33 * diagonal) / last)));
}
