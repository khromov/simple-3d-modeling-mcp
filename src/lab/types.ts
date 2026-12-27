/**
 * Shared vocabulary of the physics lab: the table (src/physics) and the force
 * simulator (src/fea). Types only, so the viewer page can import it too.
 *
 * Units everywhere: mm, kg, s, N, MPa (= N/mm²), °C, hours. Z is up.
 * Rapier runs in mm/kg/s, so its forces are in mN (kg·mm/s²): divide by 1000 for N.
 */

export type Vec3 = [number, number, number];
export type Axis = "x" | "y" | "z";

// ---------------------------------------------------------------------------
// Material and print settings
// ---------------------------------------------------------------------------

export type MaterialId = "pla" | "petg" | "abs" | "asa" | "pc" | "pa";

/** Where a number comes from. Estimates say so in `note`. */
export interface MaterialSource {
  /** Fields of {@link Material} this backs, e.g. ["modulus", "strength"]. */
  fields: string[];
  title: string;
  url: string;
  note?: string;
}

/** Findley power law, relative to the instant deflection: compliance(t) / compliance(0) = 1 + a · hours^n. */
export interface Creep {
  a: number;
  n: number;
  /** Test temperature the fit belongs to. */
  temperature: number;
  /** Share of `strength` up to which creep stays roughly proportional to stress. */
  linearLimit: number;
}

/** A printed, 100% dense plastic. "Along" = within a layer, "across" = pulling layers apart. */
export interface Material {
  id: MaterialId | "custom";
  name: string;
  /** g/cm³ */
  density: number;
  modulus: number;
  modulusAcross: number;
  poisson: number;
  /** Tensile strength (yield, or break when there is no yield). */
  strength: number;
  strengthAcross: number;
  glassTransition: number;
  /** Stays partly stiff above its glass transition (nylon), instead of turning soft there. */
  semicrystalline?: boolean;
  creep: Creep;
  /** Friction coefficient on a wooden table. */
  frictionOnWood: number;
  sources: MaterialSource[];
}

export interface PrintSettings {
  material: MaterialId | "custom";
  /** Overrides on top of `material` (for "custom": on top of PLA). */
  custom?: Partial<Pick<Material, "density" | "modulus" | "modulusAcross" | "poisson" | "strength" | "strengthAcross" | "glassTransition">>;
  /** Perimeters. */
  walls: number;
  /** Solid layers at the top and bottom. */
  topBottomLayers: number;
  /** Percent, 0 to 100. */
  infill: number;
  lineWidth: number;
  layerHeight: number;
  /** Model axis that points away from the print bed. */
  up: Axis;
}

// ---------------------------------------------------------------------------
// Voxel model (src/lab/voxelize.ts), used for mass properties and for the solver
// ---------------------------------------------------------------------------

/** Cells are indexed x + nx · (y + ny · z). The grid fits the model's bounding box exactly. */
export interface VoxelGrid {
  n: Vec3;
  /** Cell size per axis (cells are nearly, not exactly, cubic). */
  h: Vec3;
  origin: Vec3;
  /** Share of the cell inside the model, 0 to 1. */
  fill: Float32Array;
  /** Share of that inside part made of solid wall/top/bottom, 0 to 1; the rest is infill. */
  shell: Float32Array;
}

export interface MassProperties {
  /** kg */
  mass: number;
  /** Centre of mass, in model coordinates (mm). */
  center: Vec3;
  /** Inertia tensor about the centre of mass, kg·mm²: [xx, yy, zz, xy, xz, yz]. */
  inertia: [number, number, number, number, number, number];
}

// ---------------------------------------------------------------------------
// Force test setup: shared by the viewer and the AI
// ---------------------------------------------------------------------------

export type Side = "bottom" | "top" | "left" | "right" | "front" | "back";

/**
 * Picks part of the surface, in model coordinates.
 *  side  – the faces lying on that side of the bounding box (left = -X, front = -Y, as in the camera presets)
 *  point – the flat or smoothly curved face nearest to the point (what a click in the viewer sends);
 *          with a radius, only the round patch of that face around the point
 *  box   – all surface inside a box
 */
export type FaceSelector = { side: Side } | { point: Vec3; radius?: number } | { box: { min: Vec3; max: Vec3 } };

export interface Support {
  at: FaceSelector;
  /** fixed = glued or screwed down; resting = cannot move into the support but may turn and slide. */
  kind: "fixed" | "resting";
}

export interface Load {
  at: FaceSelector;
  /** Total force in N, spread evenly over the selected surface. */
  force: Vec3;
}

export interface StressSetup {
  print: PrintSettings;
  supports: Support[];
  loads: Load[];
  /** Include the part's own weight (acts along -Z). */
  ownWeight: boolean;
  /** Room temperature in °C. */
  temperature: number;
  quality: "fast" | "normal" | "fine";
}

/**
 * A selector resolved against a mesh. It carries its own triangles, cut to the
 * selection: a flat OpenSCAD face is often just two big triangles, so triangle
 * numbers could not describe "the last 10 mm of this shelf".
 */
export interface FaceRegion {
  /** 9 numbers per triangle, wound like the model's surface. */
  positions: number[];
  /** mm² */
  area: number;
  center: Vec3;
  /** Area-weighted mean normal, unit length (zero for closed regions). */
  normal: Vec3;
}

// ---------------------------------------------------------------------------
// Force test result
// ---------------------------------------------------------------------------

export interface Spot {
  value: number;
  at: Vec3;
}

export interface SagPoint {
  hours: number;
  /** Largest movement at that time, mm (includes the instant part). */
  deflection: number;
}

export interface StressSummary {
  /** Largest von Mises stress, MPa. */
  maxStress: Spot;
  /** Largest movement right after loading, mm. */
  maxDeflection: Spot;
  /** Smallest strength / stress over the part, counting the weaker bond between layers. At most 1000, so that it survives JSON. */
  safetyFactor: Spot;
  /** Where that spot is. At supports and sharp inner corners the calculated stress keeps rising with a finer grid. */
  peakAt: "support" | "inner corner" | "open surface";
  /** The same factor for the rest of the part, leaving out what is close to supports and sharp inner corners. */
  safetyElsewhere: Spot;
  /** What gives first at that spot. */
  weakestIn: "plastic" | "layer bond";
  /** Set when the room is clearly warmer than the 23 °C that stiffness and strength were measured at, but not `tooWarm`. */
  warm?: { temperature: number };
  /** Set when it is so warm that the material data, measured at about 23 °C, says little about the part. */
  tooWarm?: { temperature: number; softensAt: number; material: string; /** False for nylon, which only gets softer. */ losesShape: boolean };
  /** 0 h, 1 day, 1 week, 30 days, 1 year, 5 years. */
  sag: SagPoint[];
  /** g */
  weight: number;
  /** N, sum of applied loads and own weight; and what the supports push back. They should cancel. */
  applied: Vec3;
  reaction: Vec3;
  grid: { cells: number; cellSize: Vec3; iterations: number; residual: number };
  /** Plain sentences: small print about this result, e.g. too few cells across a wall. */
  warnings: string[];
  timeMs: number;
}

/** Surface mesh for display, finer than the model's own triangles so that bending shows. */
export interface StressField {
  /** Model coordinates, 3 per vertex. */
  positions: Float32Array;
  indices: Uint32Array;
  /** Instant movement in mm, 3 per vertex. */
  displacement: Float32Array;
  /** von Mises, MPa, per vertex. */
  stress: Float32Array;
  /** stress / strength per vertex (1 = fails), counting the layer bond. */
  usage: Float32Array;
}

export interface StressResult {
  summary: StressSummary;
  field: StressField;
}

export type StressStatus =
  | { state: "idle" }
  | { state: "running"; /** 0 to 1 */ progress: number }
  | { state: "done"; summary: StressSummary }
  | { state: "failed"; message: string };
