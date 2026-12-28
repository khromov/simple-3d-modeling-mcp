import { describe, expect, it } from "vitest";
import { DEFAULT_PRINT, INFILL_SOURCE, infillStiffness, MATERIALS, resolveMaterial } from "../../src/lab/materials.js";
import type { Creep, Material } from "../../src/lab/types.js";

const all = Object.values(MATERIALS);
const growth = ({ a, n }: Creep, hours: number) => 1 + a * hours ** n;
const YEAR = 8760;

const SOURCED = [
  "density", "modulus", "modulusAcross", "poisson", "strength", "strengthAcross", "glassTransition", "creep", "creep.linearLimit", "frictionOnWood",
];
const RANGES: Array<[keyof Material, number, number]> = [
  ["density", 1, 1.4],
  ["modulus", 500, 4000],
  ["modulusAcross", 500, 4000],
  ["poisson", 0.25, 0.45],
  ["strength", 20, 90],
  ["strengthAcross", 10, 70],
  ["glassTransition", 50, 160],
  ["frictionOnWood", 0.1, 0.7],
];

describe("MATERIALS", () => {
  it("keys each material by its id", () => {
    expect(Object.keys(MATERIALS)).toEqual(["pla", "petg", "abs", "asa", "pc", "pa"]);
    for (const [key, m] of Object.entries(MATERIALS)) expect(m.id).toBe(key);
  });

  it.each(all)("$name has a source for every number", (m) => {
    const backed = new Set(m.sources.flatMap((s) => s.fields));
    expect([...backed].sort()).toEqual([...SOURCED].sort());
    for (const s of m.sources) {
      expect(s.title).not.toBe("");
      expect(new URL(s.url).protocol).toBe("https:");
    }
  });

  it.each(all)("$name marks creep and friction as estimates", (m) => {
    for (const field of ["creep", "frictionOnWood"]) {
      expect(m.sources.find((s) => s.fields.includes(field))?.note).toMatch(/estimate/i);
    }
  });

  it.each(all)("$name is within physical ranges", (m) => {
    for (const [field, min, max] of RANGES) {
      expect(m[field], field).toBeGreaterThanOrEqual(min);
      expect(m[field], field).toBeLessThanOrEqual(max);
    }
  });

  it.each(all)("$name is not stronger or stiffer across the layers than along them", (m) => {
    expect(m.strengthAcross).toBeLessThanOrEqual(m.strength);
    expect(m.modulusAcross).toBeLessThanOrEqual(m.modulus);
  });

  it.each(all)("$name creeps more with time, ever more slowly", (m) => {
    const { creep } = m;
    expect(creep.n).toBeGreaterThan(0);
    expect(creep.n).toBeLessThan(1);
    expect(creep.linearLimit).toBeGreaterThan(0);
    expect(creep.linearLimit).toBeLessThanOrEqual(0.5);
    expect(creep.temperature).toBeLessThan(m.glassTransition);
    const curve = [0, 1, 24, 168, 720, YEAR, 5 * YEAR].map((h) => growth(creep, h));
    expect(curve[0]).toBe(1);
    for (let i = 1; i < curve.length; i++) expect(curve[i]).toBeGreaterThan(curve[i - 1]);
    expect(curve.at(-1)).toBeLessThan(10);
  });
});

describe("creep fits", () => {
  // Creep modulus from the cited datasheets: [tensile modulus, at 1 h, at 1000 h].
  it.each([
    ["abs", 2500, 2200, 1500],
    ["asa", 2600, undefined, 1400],
    ["pc", 2400, 2200, 1900],
    ["pa", 1100, 800, 600],
  ] as const)("%s reproduces its datasheet's creep modulus", (id, modulus, at1h, at1000h) => {
    const { creep } = MATERIALS[id];
    if (at1h) expect(modulus / growth(creep, 1) / at1h).toBeCloseTo(1, 2);
    expect(modulus / growth(creep, 1000) / at1000h).toBeCloseTo(1, 2);
  });

  // PLA and PETG come from papers that model creep with ageing: a print creeps ever more slowly as it gets older.
  // Of `seconds` under load, a part that was `age` old at the start feels this much (Struik's effective time).
  const effective = (seconds: number, age: number, rate: number) => (age ** rate * ((age + seconds) ** (1 - rate) - age ** (1 - rate))) / (1 - rate);
  const HOUR = 3600, FITTED = [24, 168, 720, YEAR, 5 * YEAR];

  it("pla follows its paper's model for a part loaded 9 days after printing", () => {
    // The numbers of the note: m, retardation time at 5 h of age, shift rate, and the factor of 1.62.
    const retardation = (age: number) => 2.38e5 * (age / (5 * HOUR)) ** 0.72;
    const model = (hours: number, age: number) => 1 + 1.62 * (Math.exp((effective(hours * HOUR, age, 0.72) / retardation(age)) ** 0.35) - 1);
    // The paper's one-week test, which the 2.85 of the note is about, was not on a part that old.
    expect(model(168, 5 * HOUR)).toBeCloseTo(2.85, 2);
    expect(model(168, 9 * 24 * HOUR)).toBeCloseTo(2.0, 1);
    for (const hours of FITTED) expect(Math.abs(growth(MATERIALS.pla.creep, hours) / model(hours, 9 * 24 * HOUR) - 1)).toBeLessThan(0.15);
  });

  it("petg follows its paper's curve from a day to five years", () => {
    // Compliance D0 + D1 · t^m of a print aged 221 h, as in the note; t in seconds.
    const curve = (hours: number) => (1.49e-7 * effective(hours * HOUR, 221 * HOUR, 0.958) ** 0.574) / 6.68e-4;
    // What the note says about 5 h and 20 h is about this curve. The fit starts at a day.
    expect(curve(5)).toBeCloseTo(0.06, 2);
    expect(curve(20)).toBeCloseTo(0.13, 2);
    // A power law cannot bend the way ageing does: above the curve at both ends, below it in between.
    for (const hours of FITTED) {
      const ratio = (growth(MATERIALS.petg.creep, hours) - 1) / curve(hours);
      expect(ratio).toBeGreaterThan(0.75);
      expect(ratio).toBeLessThan(1.4);
    }
  });

  it("puts PLA sag well above PETG, and PC lowest, after a year", () => {
    const year = (id: keyof typeof MATERIALS) => growth(MATERIALS[id].creep, YEAR);
    expect(year("pla")).toBeGreaterThan(1.5 * year("petg"));
    for (const id of ["pla", "petg", "abs", "asa", "pa"] as const) expect(year("pc")).toBeLessThan(year(id));
  });
});

describe("resolveMaterial", () => {
  it("returns the listed material when nothing is overridden", () => {
    expect(resolveMaterial(DEFAULT_PRINT)).toBe(MATERIALS.pla);
    expect(resolveMaterial({ material: "petg", custom: { density: undefined } })).toBe(MATERIALS.petg);
  });

  it("applies overrides without touching the table", () => {
    const before = structuredClone(MATERIALS.petg);
    const m = resolveMaterial({ material: "petg", custom: { density: 1.3, strengthAcross: 18 } });
    expect(m).toMatchObject({ id: "petg", density: 1.3, strengthAcross: 18, strength: before.strength, creep: before.creep });
    expect(m.name).not.toBe(before.name);
    expect(MATERIALS.petg).toEqual(before);
  });

  it("starts a custom material from PLA", () => {
    const m = resolveMaterial({ material: "custom", custom: { glassTransition: 90 } });
    expect(m).toMatchObject({ id: "custom", name: "Custom", glassTransition: 90, modulus: MATERIALS.pla.modulus });
  });

  it("keeps the layer weakness when only the along-layer value is given", () => {
    const m = resolveMaterial({ material: "pla", custom: { strength: 19.5, modulus: 5360 } });
    expect(m.strengthAcross).toBeCloseTo(8.5);
    expect(m.modulusAcross).toBeCloseTo(4320);
    expect(resolveMaterial({ material: "pla", custom: { strength: 19.5, strengthAcross: 5 } }).strengthAcross).toBe(5);
  });

  it("does not cite sources for overridden values", () => {
    const m = resolveMaterial({ material: "pla", custom: { strength: 30, poisson: 0.3 } });
    const backed = m.sources.flatMap((s) => s.fields);
    for (const field of ["strength", "strengthAcross", "poisson"]) expect(backed).not.toContain(field);
    expect(backed).toContain("modulus");
    expect(m.sources.every((s) => s.fields.length > 0)).toBe(true);
  });
});

describe("infillStiffness", () => {
  it("runs from nothing to solid, rising all the way", () => {
    expect(infillStiffness(0)).toBe(0);
    expect(infillStiffness(100)).toBe(1);
    for (let p = 1; p <= 100; p++) expect(infillStiffness(p)).toBeGreaterThan(infillStiffness(p - 1));
  });

  it("makes sparse infill much softer than its share of plastic", () => {
    expect(infillStiffness(15)).toBeCloseTo(0.059, 3);
    for (let p = 5; p < 100; p += 5) expect(infillStiffness(p)).toBeLessThan(p / 100);
  });

  it("clamps out-of-range input and has a source", () => {
    expect(infillStiffness(-5)).toBe(0);
    expect(infillStiffness(140)).toBe(1);
    expect(new URL(INFILL_SOURCE.url).protocol).toBe("https:");
  });
});

describe("layer bond", () => {
  // Data sheets promise up to twice as much. A safety factor must not rest on that.
  it.each([
    ["pla", 17],
    ["petg", 18],
    ["asa", 23.4],
    ["pc", 42],
  ] as const)("uses the lowest published strength across the layers for %s", (id, lowest) => {
    expect(MATERIALS[id].strengthAcross).toBe(lowest);
  });
});
