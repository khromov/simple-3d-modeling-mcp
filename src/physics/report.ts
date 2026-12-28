/** Text of the physics_test tool. */

import { fmtMm } from "../geometry/stats.js";
import { directionName, MAX_SLOPE, type DropResult, type PushTestResult, type StandResult, type TipResult } from "./tests.js";

const degrees = (v: number) => `${v < 10 ? v.toFixed(1) : Math.round(v)}°`;

function force(newtons: number): string {
  const grams = (newtons / 9.81) * 1000;
  // Light parts give way at well under a gram: rounded to whole grams that would read "0 g".
  const weight = grams >= 1000 ? `${(grams / 1000).toFixed(1)} kg` : `${grams >= 10 ? Math.round(grams) : grams.toPrecision(2)} g`;
  return `${newtons.toPrecision(2)} N (like the weight of ${weight})`;
}

/** For a tip or push test of a part that went over before anything was done to it. Worded so that it cannot pass for a result. */
function wentOver(lean: number): string {
  return `the part does not stay as placed. On a level table it ${lean > 15 ? "falls over" : "tilts"} by itself and comes to rest leaning ${degrees(lean)} from how it was put down. The stand test tells which way it goes.`;
}

export function describeStand(r: StandResult): string {
  const lines: string[] = [];
  if (r.outcome === "stands") lines.push(`Stands on its own, also when the table is nudged. It leans ${degrees(r.lean)}.`);
  else if (r.outcome === "shifts") lines.push(`Stays upright, but moves ${fmtMm(r.moved)} mm before it comes to rest. It leans ${degrees(r.lean)}.`);
  // Without a direction it never leaned far: an overhang or another edge caught it.
  else if (r.fallsToward === undefined) lines.push(`Does not stay as placed: it tilts by ${degrees(r.lean)} until another part of it touches the table.`);
  else lines.push(`Falls over toward the ${directionName(r.fallsToward)} and ends up leaning ${degrees(r.lean)}.`);
  if (!r.settled) lines.push("It was still moving after 10 seconds (round parts roll on).");
  if (!r.onTable) lines.push("It ended up off the table.");
  return lines.join(" ");
}

export function describeTip(results: TipResult[]): string {
  const fell = results.find((r) => r.fell !== undefined)?.fell;
  if (fell !== undefined) return `Not measured, because ${wentOver(fell)} It has to stand before a slope can tip it.`;
  const lines = results.map((r) => {
    const name = directionName(r.direction);
    if (!r.first) return `- Toward the ${name}: holds at every slope up to ${MAX_SLOPE}°.`;
    if (r.first.motion === "tips") return `- Toward the ${name}: tips over at ${degrees(r.first.angle)}.`;
    return `- Toward the ${name}: starts to slide at ${degrees(r.first.angle)}. ${r.tipsAt === undefined ? `It would not tip up to ${MAX_SLOPE}°, even with a grip.` : `With a grip it would tip at ${degrees(r.tipsAt)}.`}`;
  });
  const weakest = weakestDirection(results);
  if (weakest?.tipsAt !== undefined) {
    const verdict = weakest.tipsAt < 10 ? "Easily knocked over: a wider base or a lower centre of mass would help." : weakest.tipsAt < 20 ? "Somewhat tippy." : "Stable.";
    lines.push("", `${verdict} It tips most easily toward the ${directionName(weakest.direction)}, at ${degrees(weakest.tipsAt)}.`);
  }
  return `Slope of the table at which it gives way:\n${lines.join("\n")}`;
}

/** The direction it tips toward first, whether or not it would slide before that. */
export function weakestDirection(results: TipResult[]): TipResult | undefined {
  return results.reduce<TipResult | undefined>((a, b) => ((b.tipsAt ?? Infinity) < (a?.tipsAt ?? Infinity) ? b : a), undefined) ?? results[0];
}

export function describePush(r: PushTestResult): string {
  if (r.fell !== undefined) return `Not pushed, because ${wentOver(r.fell)} It has to stand before a push can be measured.`;
  const how = `Pushed toward the ${directionName(r.direction)}, ${fmtMm(r.height)} mm above the table`;
  if (!r.motion) return `${how}: did not move with ${force(r.newtons)}, the most that was tried.`;
  return `${how}: ${r.motion === "tips" ? "tips over" : "slides"} at ${force(r.newtons)}.`;
}

export function describeDrop(r: DropResult): string {
  const lines = [
    `Dropped from ${fmtMm(r.height)} mm: hits the table at ${(r.impactSpeed / 1000).toFixed(1)} m/s with ${r.impactEnergy.toPrecision(2)} J.`,
    r.onTable
      ? `It comes to rest ${r.rests}${r.rests === "tilted" ? ` (${degrees(r.lean)} from upright)` : ""}${r.settledAfter === undefined ? ", or rather: it still moved after 15 seconds" : ` after ${r.settledAfter.toFixed(1)} s`}.`
      : "It falls off the table.",
    "Whether it survives the hit is not simulated, and how much it bounces is a guess.",
  ];
  return lines.join(" ");
}
