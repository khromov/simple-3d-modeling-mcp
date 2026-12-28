/**
 * Printed plastics: stiffness, strength, creep and friction, with a source for
 * every number. Units as in types.ts (g/cm³, MPa, °C, hours).
 *
 * Stiffness and strength are ISO 527 tests on printed specimens, pulled along
 * the layers (X-Y) and across them (Z). The strength across the layers is the
 * lowest value found per plastic: data sheets come from ideal prints, and other
 * labs measured layer bonds down to less than half of theirs (see the notes).
 *
 * Creep is fitted to 1 + a · hours^n over months to years, from tests that
 * lasted hours to weeks, so every creep curve is an estimate. Friction on wood
 * is an estimate too: nobody seems to have published it for printed plastics.
 */

import type { Material, MaterialId, MaterialSource, PrintSettings } from "./types.js";

const POLYMAKER = "https://wiki.polymaker.com/polymaker-products/more-about-our-products/documents/technical-data-sheets";

/** The fields a manufacturer's data sheet covers. */
const SHEET_FIELDS = ["density", "modulus", "modulusAcross", "strength", "strengthAcross", "glassTransition"];
/** The same for plastics whose layer bond someone else measured lower. */
const SHEET_FIELDS_BUT_BOND = SHEET_FIELDS.filter((f) => f !== "strengthAcross");

const FRICTION_ON_WOOD = 0.3;
const FRICTION_SOURCE: MaterialSource = {
  fields: ["frictionOnWood"],
  title: "Minimal tools for accurately measuring the coefficient of kinetic friction (arXiv:1902.03573)",
  url: "https://arxiv.org/pdf/1902.03573",
  note:
    "Estimate. Measured for smooth PVC on dry wood (about 0.3 in three studies), used for every plastic here because no value for printed plastic on wood was found. Print texture and table finish can move it either way.",
};

/** Printed ABS, PLA, PC and nylon at 10 and 20 MPa: shows where creep stops being proportional to stress. */
const DOGAN = {
  title: "Dogan 2022, Short-term creep behaviour of different polymers used in additive manufacturing",
  url: "https://ojs30.sv-jme.eu/index.php/sv-jme/article/download/191/118/2454",
};

export const MATERIALS: Record<MaterialId, Material> = {
  pla: {
    id: "pla",
    name: "PLA",
    density: 1.24,
    modulus: 2680,
    modulusAcross: 2160,
    poisson: 0.33,
    strength: 39,
    strengthAcross: 17,
    glassTransition: 60,
    creep: { a: 0.21, n: 0.31, temperature: 20, linearLimit: 0.25 },
    frictionOnWood: FRICTION_ON_WOOD,
    sources: [
      {
        fields: SHEET_FIELDS_BUT_BOND,
        title: "Bambu PLA Basic technical data sheet V2.0",
        url: "https://cdn.shopify.com/s/files/1/0380/5149/files/Bambu_PLA_Basic_Technical_Data_Sheet.pdf",
        note: "Measured on printed specimens, X-Y and Z. Other brands reach 51 to 52 MPa along the layers.",
      },
      {
        fields: ["strengthAcross"],
        title: "Prusament PLA technical datasheet 1.1",
        url: "https://www.matterhackers.com/r/xFvGl8",
        note: "Prusa's interlayer adhesion test: 17 ± 3 MPa. Used instead of the data sheet's 35 MPa, because a safety factor should not count on a perfect layer bond.",
      },
      {
        fields: ["poisson"],
        title: "Bean et al. 2022, Numerical modeling and experimental investigation of effective elastic properties of the 3D printed gyroid infill",
        url: "https://www.mdpi.com/2076-3417/12/4/2180/htm",
        note: "Middle of the 0.30 to 0.35 range the paper gives for solid PLA.",
      },
      {
        fields: ["creep"],
        title: "Fischbach & Weinberg 2023, Effect of physical aging on the flexural creep in 3D printed thermoplastic (arXiv:2302.11240)",
        url: "https://arxiv.org/pdf/2302.11240",
        note:
          "Estimate from printed PLA at 20 °C. The paper's creep and ageing parameters (m 0.35, retardation time 2.38e5 s at 5 h of age, shift rate 0.72), put through effective-time theory for a part loaded 9 days after printing, then raised by 1.62 so the same model at 5 h of age matches the paper's one-week test (2.85 times the instant deflection, read from its Fig. 11). Fitted from 1 day to 5 years for the part that is 9 days old, which creeps less: 2.0 times after a week.",
      },
      {
        fields: ["creep.linearLimit"],
        ...DOGAN,
        note: "Estimate. Doubling the stress from 10 to 20 MPa made creep about four times larger, so proportional creep ends near 10 MPa.",
      },
      FRICTION_SOURCE,
    ],
  },

  petg: {
    id: "petg",
    name: "PETG",
    density: 1.25,
    modulus: 2117,
    modulusAcross: 1899,
    poisson: 0.4,
    strength: 50.8,
    strengthAcross: 18,
    glassTransition: 81,
    creep: { a: 0.078, n: 0.3, temperature: 23, linearLimit: 0.5 },
    frictionOnWood: FRICTION_ON_WOOD,
    sources: [
      {
        fields: SHEET_FIELDS_BUT_BOND,
        title: "Polymaker PolyLite PETG technical data sheet",
        url: `${POLYMAKER}/petg-pet/polylite-tm-petg`,
        note: "Measured on printed specimens, X-Y and Z.",
      },
      {
        fields: ["strengthAcross"],
        title: "Prusament PETG technical datasheet 1.1",
        url: "https://www.3dprintergear.com.au/assets/files/technical-data-sheet%20(1).pdf",
        note: "Prusa's interlayer adhesion test: 18 ± 4 MPa. Used instead of the data sheet's 42.8 MPa, because a safety factor should not count on a perfect layer bond.",
      },
      {
        fields: ["poisson", "creep"],
        title: "Romeijn et al. 2022, Instantaneous and long-term mechanical properties of PETG additively manufactured by pellet-based material extrusion",
        url: "https://opus.lib.uts.edu.au/bitstream/10453/166023/2/Binder1.pdf",
        note:
          "Poisson's ratio measured in plane (0.401). Creep is an estimate: the paper's 23 °C master curve for printed PETG aged 221 h (D0 6.68e-4, D1 1.49e-7, m 0.574, ageing shift rate 0.958), refitted from 1 day to 5 years. The prints were pellet-extruded, with thicker lines than filament prints. The authors trust it to 3.9 years. Their curve gives 6% and 13% creep at 5 h and 20 h, before the fit starts; the study below measured about 5% and 10%.",
      },
      {
        fields: ["creep.linearLimit"],
        title: "Stankevics & Aniskevich 2025, Viscoelastic creep of 3D-printed polyethylene terephthalate glycol samples",
        url: "https://www.mdpi.com/2073-4360/17/15/2075",
        note: "Measured: creep stays proportional to stress up to about 50% of the strength.",
      },
      FRICTION_SOURCE,
    ],
  },

  abs: {
    id: "abs",
    name: "ABS",
    density: 1.12,
    modulus: 2247,
    modulusAcross: 2081,
    poisson: 0.36,
    strength: 33.4,
    strengthAcross: 29.7,
    glassTransition: 101,
    creep: { a: 0.136, n: 0.23, temperature: 23, linearLimit: 0.3 },
    frictionOnWood: FRICTION_ON_WOOD,
    sources: [
      {
        fields: SHEET_FIELDS,
        title: "Polymaker PolyLite ABS technical data sheet",
        url: `${POLYMAKER}/abs-asa/polylite-tm-abs`,
        note: "Measured on printed specimens, X-Y and Z.",
      },
      {
        fields: ["poisson", "strengthAcross"],
        title: "Cantrell et al., Experimental characterization of the mechanical properties of 3D-printed ABS and polycarbonate parts",
        url: "https://web.mae.ufl.edu/rapidpro/pages/3D%20Printing%20Paper%20Final%20Manuscript.pdf",
        note: "Measured on printed specimens. Upright ones broke at 30 to 31 MPa, which agrees with the data sheet.",
      },
      {
        fields: ["creep"],
        title: "Novodur P2H-AT ABS, ISO datasheet",
        url: "https://www.electronicaembajadores.com/datos/pdf2/cj/materiales/P2H-AT_8020.pdf",
        note: "Estimate from moulded, not printed, ABS: tensile modulus 2500 MPa, creep modulus 2200 MPa at 1 h and 1500 MPa at 1000 h (ISO 899-1).",
      },
      {
        fields: ["creep.linearLimit"],
        ...DOGAN,
        note: "Estimate. Doubling the stress from 10 to 20 MPa made creep about four times larger, so proportional creep ends near 10 MPa.",
      },
      FRICTION_SOURCE,
    ],
  },

  asa: {
    id: "asa",
    name: "ASA",
    density: 1.13,
    modulus: 2379,
    modulusAcross: 1965,
    poisson: 0.37,
    strength: 43.8,
    strengthAcross: 23.4,
    glassTransition: 98,
    creep: { a: 0.175, n: 0.23, temperature: 23, linearLimit: 0.3 },
    frictionOnWood: FRICTION_ON_WOOD,
    sources: [
      {
        fields: SHEET_FIELDS_BUT_BOND,
        title: "Polymaker PolyLite ASA technical data sheet",
        url: `${POLYMAKER}/abs-asa/polylite-tm-asa`,
        note: "Measured on printed specimens, X-Y and Z.",
      },
      {
        fields: ["poisson", "strengthAcross"],
        title: "Yap et al., Finite element analysis of 3D-printed acrylonitrile styrene acrylate (ASA) with ultrasonic material characterization",
        url: "https://dr.ntu.edu.sg/server/api/core/bitstreams/4f758a95-e70a-4056-8d0e-f72ba5f80ffa/content",
        note: "Poisson's ratio: mean of the measured directions. Their upright specimens broke at 23.4 MPa, which is used instead of the data sheet's 32 MPa, because a safety factor should not count on a perfect layer bond.",
      },
      {
        fields: ["creep"],
        title: "Luran S 757R ASA datasheet",
        url: "https://plasticker.de/docs/recybase/35956_1735808178.pdf",
        note:
          "Estimate from moulded, not printed, ASA: tensile modulus 2600 MPa, creep modulus 1400 MPa at 1000 h. It lists no other time, so the exponent is the one of ABS, a close relative.",
      },
      {
        fields: ["creep.linearLimit"],
        ...DOGAN,
        note: "Estimate: the value of ABS. The study did not test ASA.",
      },
      FRICTION_SOURCE,
    ],
  },

  pc: {
    id: "pc",
    name: "PC",
    density: 1.19,
    modulus: 2497,
    modulusAcross: 2371,
    poisson: 0.36,
    strength: 69.1,
    strengthAcross: 42,
    glassTransition: 113,
    creep: { a: 0.091, n: 0.154, temperature: 23, linearLimit: 0.3 },
    frictionOnWood: FRICTION_ON_WOOD,
    sources: [
      {
        fields: SHEET_FIELDS_BUT_BOND,
        title: "Polymaker PolyLite PC technical data sheet",
        url: `${POLYMAKER}/polycarbonate/polylite-tm-pc`,
        note: "Measured on printed specimens, X-Y and Z. PolyLite PC is a printing blend: pure PC softens at a higher temperature.",
      },
      {
        fields: ["poisson", "strengthAcross"],
        title: "Cantrell et al., Experimental characterization of the mechanical properties of 3D-printed ABS and polycarbonate parts",
        url: "https://web.mae.ufl.edu/rapidpro/pages/3D%20Printing%20Paper%20Final%20Manuscript.pdf",
        note: "Poisson's ratio: middle of the measured directions (0.29 to 0.39). Their upright specimens broke at 42 to 44 MPa; the lower end is used instead of the data sheet's 52.8 MPa, because a safety factor should not count on a perfect layer bond.",
      },
      {
        fields: ["creep"],
        title: "Makrolon 2407 polycarbonate, ISO datasheet",
        url: "https://www.uqgoptics.com/wp-content/uploads/2019/11/Makrolon_2407.pdf",
        note: "Estimate from moulded, not printed, PC: tensile modulus 2400 MPa, creep modulus 2200 MPa at 1 h and 1900 MPa at 1000 h (ISO 899-1).",
      },
      {
        fields: ["creep.linearLimit"],
        ...DOGAN,
        note: "Estimate: 20 MPa, the highest stress tested. PC crept too little at 25 °C to see where proportional creep ends.",
      },
      FRICTION_SOURCE,
    ],
  },

  pa: {
    id: "pa",
    name: "Nylon (moist)",
    semicrystalline: true,
    density: 1.12,
    modulus: 724,
    modulusAcross: 660,
    poisson: 0.34,
    strength: 34.3,
    strengthAcross: 13.7,
    glassTransition: 66,
    creep: { a: 0.375, n: 0.116, temperature: 23, linearLimit: 0.3 },
    frictionOnWood: FRICTION_ON_WOOD,
    sources: [
      {
        fields: SHEET_FIELDS,
        title: "Polymaker PolyMide CoPA technical data sheet",
        url: `${POLYMAKER}/nylon/polymide-tm-copa`,
        note:
          "Measured on printed specimens in the wet state (6.2% water). Nylon takes up water from room air, so dry values (2703 MPa stiff, 78 MPa strong) do not last. A part in a normal room ends up between the two; the wet values are the safe side. The glass transition was measured dry, and moisture lowers it.",
      },
      {
        fields: ["poisson"],
        title: "Fisher et al. 2023, Tension and compression properties of 3D-printed composites",
        url: "https://pmc.ncbi.nlm.nih.gov/articles/PMC10096896",
        note: "Measured on printed, unfilled Markforged nylon: typical of the 0.28 to 0.39 found over directions and speeds.",
      },
      {
        fields: ["creep"],
        title: "Durethan B30S PA6 datasheet",
        url: "https://sushengpolymer.com/media/pdf/4fqpKh_DurethanB30S000000.pdf",
        note: "Estimate from moulded, not printed, PA6 in the conditioned state: tensile modulus 1100 MPa, creep modulus 800 MPa at 1 h and 600 MPa at 1000 h (ISO 899-1).",
      },
      {
        fields: ["creep.linearLimit"],
        ...DOGAN,
        note: "Estimate: 10 MPa, the lowest stress tested. Doubling it made creep 2.7 times larger. Their printed nylon crept more than the moulded PA6 used for the creep curve.",
      },
      FRICTION_SOURCE,
    ],
  },
};

export const DEFAULT_PRINT: PrintSettings = {
  material: "pla",
  walls: 3,
  topBottomLayers: 4,
  infill: 15,
  lineWidth: 0.42,
  layerHeight: 0.2,
  up: "z",
};

/**
 * The material of a print, with `custom` values on top ("custom" starts from
 * PLA). A new `modulus` or `strength` alone scales its across-layer partner by
 * the same factor, so the part keeps the plastic's layer weakness. Sources that
 * no longer back a value are dropped.
 */
export function resolveMaterial(print: Pick<PrintSettings, "material" | "custom">): Material {
  const base = MATERIALS[print.material === "custom" ? "pla" : print.material];
  const given = Object.fromEntries(Object.entries(print.custom ?? {}).filter(([, v]) => v !== undefined)) as NonNullable<PrintSettings["custom"]>;
  const changed = new Set(Object.keys(given));
  if (print.material !== "custom" && changed.size === 0) return base;

  const material: Material = {
    ...base,
    ...given,
    id: print.material,
    name: print.material === "custom" ? "Custom" : `${base.name} (adjusted)`,
  };
  for (const [along, across] of [["modulus", "modulusAcross"], ["strength", "strengthAcross"]] as const) {
    if (!changed.has(along) || changed.has(across)) continue;
    material[across] = base[across] * (material[along] / base[along]);
    changed.add(across);
  }
  material.sources = base.sources
    .map((s) => ({ ...s, fields: s.fields.filter((f) => !changed.has(f)) }))
    .filter((s) => s.fields.length > 0);
  return material;
}

/** Where {@link infillStiffness} comes from. */
export const INFILL_SOURCE: MaterialSource = {
  fields: ["infillStiffness"],
  title: "Bean et al. 2022, Numerical modeling and experimental investigation of effective elastic properties of the 3D printed gyroid infill",
  url: "https://www.mdpi.com/2076-3417/12/4/2180/htm",
  note: "Finite element fit for gyroid, checked against compression tests on printed PLA. Gyroid is almost equally stiff in all directions; grid or line infill is stiffer one way and softer another.",
};

/** Stiffness of infill relative to solid plastic, 0 to 1: D - (1 - D)^0.77 · D^1.2 for density D. */
export function infillStiffness(infillPercent: number): number {
  const d = Math.min(1, Math.max(0, infillPercent / 100));
  return d - (1 - d) ** 0.77 * d ** 1.2;
}
