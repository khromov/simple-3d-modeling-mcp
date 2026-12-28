/** Text of the force test tools: what a setup says, and what came out. */

import type { Mesh } from "../geometry/mesh.js";
import { fmtMm } from "../geometry/stats.js";
import { resolveFaces } from "./faces.js";
import { resolveMaterial } from "./materials.js";
import type { FaceSelector, Material, PrintSettings, StressSetup, StressSummary, Vec3 } from "./types.js";

const G = 9.81;

const list = (v: Vec3) => `[${v.map((x) => fmtMm(x)).join(", ")}]`;

export function describeSelector(at: FaceSelector): string {
  if ("side" in at) return `${at.side} side`;
  if ("point" in at) return `${at.radius === undefined ? "face" : `${fmtMm(at.radius)} mm patch`} at ${list(at.point)}`;
  return `surface inside ${list(at.box.min)} to ${list(at.box.max)}`;
}

function describeForce(force: Vec3): string {
  const total = Math.hypot(...force);
  return `${list(force)} N (${total.toFixed(1)} N, like ${(total / G).toFixed(2)} kg)`;
}

export function describePrint(print: PrintSettings): string {
  const material = resolveMaterial(print);
  return `${material.name}${Object.keys(print.custom ?? {}).length > 0 ? " with custom values" : ""}, ${print.walls} walls, ${print.topBottomLayers} top/bottom layers, ${print.infill}% infill, printed with ${print.up.toUpperCase()} up`;
}

/** What a selector caught, so that a place that slipped after a change of the model is noticed. */
function caught(at: FaceSelector, mesh: Mesh | undefined): string {
  if (!mesh) return "";
  const { area, normal } = resolveFaces(mesh, at);
  const side = (["+X", "+Y", "+Z"] as const).map((name, k) => (Math.abs(normal[k]) > 0.95 ? (normal[k] > 0 ? name : name.replace("+", "-")) : undefined)).find(Boolean);
  return ` = ${area >= 100 ? Math.round(area) : area.toPrecision(2)} mm²${side ? ` facing ${side}` : ""}`;
}

/** With a mesh, also says how much surface each place covers. */
export function describeSetup(setup: StressSetup, mesh?: Mesh): string {
  return [
    `Print: ${describePrint(setup.print)}`,
    `Held: ${setup.supports.map((s) => `${describeSelector(s.at)}${caught(s.at, mesh)} (${s.kind})`).join("; ") || "nothing yet"}`,
    `Loads: ${setup.loads.map((l) => `${describeForce(l.force)} on ${describeSelector(l.at)}${caught(l.at, mesh)}`).join("; ") || "none"}${setup.ownWeight ? ", plus the part's own weight" : ""}`,
    `Room temperature: ${setup.temperature} °C · Quality: ${setup.quality}`,
  ].join("\n");
}

function duration(hours: number): string {
  if (hours === 0) return "right away";
  const days = hours / 24;
  if (days < 1) return `after ${hours} h`;
  if (days < 7) return `after ${Math.round(days)} day${Math.round(days) === 1 ? "" : "s"}`;
  if (days < 30) return `after ${Math.round(days / 7)} week${Math.round(days / 7) === 1 ? "" : "s"}`;
  if (days < 360) return `after ${Math.round(days)} days`;
  return `after ${Math.round(days / 365)} year${Math.round(days / 365) === 1 ? "" : "s"}`;
}

/** Small movements need more digits than fmtMm keeps. */
export function movement(mm: number): string {
  return mm >= 10 ? mm.toFixed(1) : mm >= 0.01 ? mm.toFixed(2) : mm.toPrecision(1);
}

/** A strength or stiffness in MPa. One worked out from a custom value has more digits than mean anything. */
const mpa = (v: number) => (v >= 100 ? Math.round(v) : Number(v.toPrecision(3)));
const times = (s: number) => (s >= 100 ? "100× or more" : `${s.toFixed(s < 10 ? 1 : 0)}×`);

export const SMALL_PRINT =
  "This is an estimate from typical material data, not a certificate. Sag over months and years is extrapolated from creep tests that lasted hours to weeks. Real prints vary with temperature, cooling, moisture and age. Test the real part before trusting it with anything valuable.";

export interface Verdict {
  /** One or two words, for a headline. */
  word: string;
  level: "bad" | "warn" | "good";
  text: string;
  /** Why there is no sag forecast, when there is none. */
  noForecast?: string;
}

/**
 * Below this safety factor a part breaks even at a spot whose number is uncertain. The factor at a support or
 * in a sharp corner falls with every finer grid: parts that a hand calculation puts exactly at their limit
 * came out near 0.6 at normal quality and 0.4 at fine.
 */
const SURELY_BREAKS = 0.4;

/** What a result means in plain words. `where` replaces the coordinates, e.g. when the spot is marked in a picture. */
export function verdict(summary: StressSummary, where = `at ${list(summary.safetyFactor.at)}`): Verdict {
  const s = summary.safetyFactor.value;
  const rest = summary.safetyElsewhere.value;
  if (summary.tooWarm) {
    const { temperature, softensAt, material, losesShape } = summary.tooWarm;
    const noForecast = `the creep data does not cover ${temperature} °C.`;
    if (!losesShape) {
      return { word: "Too warm to judge", level: "warn", text: `At ${temperature} °C ${material} is softer than at room temperature, by an amount that is not known here. The numbers below are for room temperature.`, noForecast };
    }
    return { word: "Too hot", level: "bad", text: `${material} turns soft near ${softensAt} °C, so at ${temperature} °C the part cannot be relied on to keep its shape. The numbers below are for room temperature.`, noForecast };
  }
  // One spot whose number depends on the grid should not condemn a part that is otherwise fine.
  if (summary.peakAt !== "open surface" && s < 4 && rest >= 1.5 * s && rest >= 1) {
    const [spot, fix] =
      summary.peakAt === "support"
        ? ["Where the part is held", "Spread the hold over a larger area, or thicken the part there."]
        : ["A sharp inner corner", "Round that corner with a fillet."];
    if (s < SURELY_BREAKS) {
      return {
        word: "Breaks",
        level: "bad",
        text: `${spot}, ${where}, holds only about ${s.toFixed(s < 0.1 ? 2 : 1)}× this load. The exact number at such a spot is uncertain, but this is far too little. The rest of the part holds ${times(rest)}. ${fix}`,
        noForecast: "the part does not hold the load in the first place.",
      };
    }
    const cool = summary.warm ? ` Both numbers are for room temperature: at ${summary.warm.temperature} °C the plastic is softer and weaker by an amount that is not known here.` : "";
    return {
      word: "Weak spot",
      level: "warn",
      text: `${spot}, ${where}, holds roughly ${s.toFixed(1)}× this load${s < 1 ? ", so it may crack there" : ""}. The exact number at such a spot is uncertain. The rest of the part holds ${times(rest)}${rest < 2 ? ", which is little margin for a printed part" : ""}.${cool} ${fix}`,
      ...(s < 1 && { noForecast: "the part may not hold the load in the first place." }),
    };
  }
  const first = `${summary.weakestIn === "layer bond" ? "the layers would come apart" : "the plastic would give"} first ${where}.`;
  if (s < 1) return { word: "Breaks", level: "bad", text: `The load is ${(1 / s).toFixed(1)}× what the part can take; ${first}`, noForecast: "the part does not hold the load in the first place." };
  if (s < 2) return { word: "Risky", level: "warn", text: `Holds only ${s.toFixed(1)}× this load, and printed parts vary more than that; ${first}` };
  if (summary.warm) {
    return { word: "Holds when cool", level: "warn", text: `Holds about ${times(s)} this load at room temperature, but less at ${summary.warm.temperature} °C, where the plastic is softer and weaker by an amount that is not known here; ${first}` };
  }
  if (s < 4) return { word: "Probably fine", level: "good", text: `Holds about ${s.toFixed(1)}× this load. Aim for 4× for something that carries weight for years or could hurt someone; ${first}` };
  return { word: "Strong enough", level: "good", text: `Holds about ${times(s)} this load; ${first}` };
}

export function describeResult(setup: StressSetup, summary: StressSummary, exaggeration: number, mesh?: Mesh): string {
  const { maxStress, maxDeflection, sag, grid } = summary;
  const material = resolveMaterial(setup.print);
  const { word, text, noForecast } = verdict(summary);
  const parts = [
    `${word}: ${text}`,
    [
      `Highest stress: ${maxStress.value.toPrecision(3)} MPa at ${list(maxStress.at)} (${material.name}: ${mpa(material.strength)} MPa along the layers, ${mpa(material.strengthAcross)} MPa across them)`,
      `Bends: ${movement(maxDeflection.value)} mm at ${list(maxDeflection.at)}`,
      noForecast
        ? `Sag over time: not given, because ${noForecast}`
        : `Sag if the load stays on: ${sag.filter((p) => p.hours > 0).map((p) => `${movement(p.deflection)} mm ${duration(p.hours)}`).join(", ")}`,
      `Printed weight: ${summary.weight.toFixed(1)} g`,
    ].join("\n"),
    describeSetup(setup, mesh),
  ];
  if (summary.warnings.length > 0) parts.push(`Keep in mind:\n${summary.warnings.map((w) => `- ${w}`).join("\n")}`);
  parts.push(
    `The picture shows the bending ${exaggeration === 1 ? "at its real size" : `exaggerated ${exaggeration}×`}. Computed on ${grid.cells.toLocaleString("en-US")} cells of about ${Math.max(...grid.cellSize).toFixed(2)} mm in ${(summary.timeMs / 1000).toFixed(1)} s.`,
    SMALL_PRINT,
  );
  return parts.join("\n\n");
}

export function materialTable(materials: Material[]): string {
  const row = (m: Material) =>
    `| ${m.id} | ${m.name} | ${m.density} | ${m.modulus} / ${m.modulusAcross} | ${m.strength} / ${m.strengthAcross} | ${m.glassTransition} | ${(1 + m.creep.a * 8760 ** m.creep.n).toFixed(1)}× |`;
  return [
    "| id | Plastic | g/cm³ | Stiffness along / across layers (MPa) | Strength along / across (MPa) | Softens at (°C) | Bend after a year of load |",
    "|---|---|---|---|---|---|---|",
    ...materials.map(row),
  ].join("\n");
}
