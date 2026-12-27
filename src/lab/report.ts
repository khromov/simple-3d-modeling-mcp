/** Text of the force test tools: what a setup says, and what came out. */

import { fmtMm } from "../geometry/stats.js";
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
  return `${material.name}${print.custom ? " with custom values" : ""}, ${print.walls} walls, ${print.topBottomLayers} top/bottom layers, ${print.infill}% infill, printed with ${print.up.toUpperCase()} up`;
}

export function describeSetup(setup: StressSetup): string {
  return [
    `Print: ${describePrint(setup.print)}`,
    `Held: ${setup.supports.map((s) => `${describeSelector(s.at)} (${s.kind})`).join("; ") || "nothing yet"}`,
    `Loads: ${setup.loads.map((l) => `${describeForce(l.force)} on ${describeSelector(l.at)}`).join("; ") || "none"}${setup.ownWeight ? ", plus the part's own weight" : ""}`,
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
function movement(mm: number): string {
  return mm >= 10 ? mm.toFixed(1) : mm >= 0.01 ? mm.toFixed(2) : mm.toPrecision(1);
}

function verdict(summary: StressSummary): string {
  const s = summary.safetyFactor.value;
  const where = `${summary.weakestIn === "layer bond" ? "the layers would come apart" : "the plastic would give"} first at ${list(summary.safetyFactor.at)}`;
  if (s < 1) return `Breaks: the load is ${(1 / s).toFixed(1)}× what the part can take; ${where}.`;
  if (s < 2) return `Risky: holds only ${s.toFixed(1)}× this load, and printed parts vary more than that; ${where}.`;
  if (s < 4) return `Probably fine: holds about ${s.toFixed(1)}× this load. Aim for 4× for something that carries weight for years or could hurt someone; ${where}.`;
  return `Strong enough: holds about ${s >= 100 ? "100× or more" : `${s.toFixed(s < 10 ? 1 : 0)}×`} this load; ${where}.`;
}

export function describeResult(setup: StressSetup, summary: StressSummary, exaggeration: number): string {
  const { maxStress, maxDeflection, sag, grid } = summary;
  const material = resolveMaterial(setup.print);
  const parts = [
    verdict(summary),
    [
      `Highest stress: ${maxStress.value.toPrecision(3)} MPa at ${list(maxStress.at)} (${material.name}: ${material.strength} MPa along the layers, ${material.strengthAcross} MPa across them)`,
      `Bends: ${movement(maxDeflection.value)} mm at ${list(maxDeflection.at)}`,
      // A part that breaks right away has no future to forecast.
      summary.safetyFactor.value < 1
        ? "Sag over time: not given, because the part does not hold the load in the first place."
        : `Sag if the load stays on: ${sag.filter((p) => p.hours > 0).map((p) => `${movement(p.deflection)} mm ${duration(p.hours)}`).join(", ")}`,
      `Printed weight: ${summary.weight.toFixed(1)} g`,
    ].join("\n"),
    describeSetup(setup),
  ];
  if (summary.warnings.length > 0) parts.push(`Keep in mind:\n${summary.warnings.map((w) => `- ${w}`).join("\n")}`);
  parts.push(
    `The picture shows the bending ${exaggeration === 1 ? "at its real size" : `exaggerated ${exaggeration}×`}. Computed on ${grid.cells.toLocaleString("en-US")} cells of about ${Math.max(...grid.cellSize).toFixed(2)} mm in ${(summary.timeMs / 1000).toFixed(1)} s.`,
    "This is an estimate from typical material data, not a certificate. Real prints vary with temperature, cooling, moisture and age. Test the real part before trusting it with anything valuable.",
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
