/** Materials, faces and meshes with known answers. The numbers are fixed on purpose: they must not follow the material table. */

import type { Mesh } from "../../src/geometry/mesh.js";
import type { FaceRegion, Material, PrintSettings, Vec3 } from "../../src/lab/types.js";
import type { StressModel } from "../../src/fea/solver.js";

export const E = 3000;
export const NU = 0.35;
export const G = E / (2 * (1 + NU));

/** Equally stiff and strong in every direction, as the textbook formulas assume. */
export const ISOTROPIC: Material = {
  id: "custom", name: "Test plastic", density: 1.2,
  modulus: E, modulusAcross: E, poisson: NU, strength: 50, strengthAcross: 50,
  glassTransition: 80, creep: { a: 0.1, n: 0.3, temperature: 23, linearLimit: 0.5 }, frictionOnWood: 0.4, sources: [],
};

export const SOLID: PrintSettings = { material: "custom", walls: 3, topBottomLayers: 4, infill: 100, lineWidth: 0.45, layerHeight: 0.2, up: "z" };

export function model(parts: Partial<StressModel>): StressModel {
  return { material: ISOTROPIC, print: SOLID, infillStiffness: 1, supports: [], loads: [], ownWeight: false, temperature: 23, maxCells: 6000, ...parts };
}

/** Flat patch origin + a·u + b·v (a, b from 0 to 1), facing u × v. */
export function patch(origin: Vec3, u: Vec3, v: Vec3): FaceRegion {
  const p = (a: number, b: number) => [0, 1, 2].map((k) => origin[k] + a * u[k] + b * v[k]);
  const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
  const area = Math.hypot(...n);
  return {
    positions: [...p(0, 0), ...p(1, 0), ...p(1, 1), ...p(0, 0), ...p(1, 1), ...p(0, 1)],
    area,
    center: p(0.5, 0.5) as Vec3,
    normal: n.map((x) => x / area) as Vec3,
  };
}

/** Rotates about the Y axis (degrees), positive turning +X towards -Z. */
export function turnY(degrees: number): (p: Vec3) => Vec3 {
  const c = Math.cos((degrees * Math.PI) / 180), s = Math.sin((degrees * Math.PI) / 180);
  return ([x, y, z]) => [c * x + s * z, y, -s * x + c * z];
}

export function mapMesh(mesh: Mesh, fn: (p: Vec3) => Vec3): Mesh {
  const positions = new Float32Array(mesh.positions.length);
  for (let i = 0; i < positions.length; i += 3) positions.set(fn([mesh.positions[i], mesh.positions[i + 1], mesh.positions[i + 2]]), i);
  return { ...mesh, positions };
}

/** Plate length × width × thickness (X, Y, Z) with a round hole through its middle. */
export function plateWithHole(length: number, width: number, thickness: number, radius: number, segments = 96): Mesh {
  // One ring of points on the hole and one on the outline, at the same angles; the corners are among them.
  const corner = Math.atan2(width, length);
  const angles = Array.from({ length: segments }, (_, i) => (i / segments) * 2 * Math.PI);
  for (const a of [corner, Math.PI - corner, Math.PI + corner, 2 * Math.PI - corner]) angles.push(a);
  const sorted = [...new Set(angles)].sort((a, b) => a - b);
  const n = sorted.length;
  const positions: number[] = [];
  for (const z of [0, thickness]) {
    for (const a of sorted) positions.push(length / 2 + radius * Math.cos(a), width / 2 + radius * Math.sin(a), z);
    for (const a of sorted) {
      const reach = Math.min(length / 2 / Math.max(1e-12, Math.abs(Math.cos(a))), width / 2 / Math.max(1e-12, Math.abs(Math.sin(a))));
      positions.push(length / 2 + reach * Math.cos(a), width / 2 + reach * Math.sin(a), z);
    }
  }
  const indices: number[] = [];
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const [h0, h1, o0, o1] = [i, j, n + i, n + j];
    const t = 2 * n;
    indices.push(h0, h1, o1, h0, o1, o0); // bottom, facing -Z
    indices.push(h0 + t, o1 + t, h1 + t, h0 + t, o0 + t, o1 + t); // top
    indices.push(o0, o1, o1 + t, o0, o1 + t, o0 + t); // outline
    indices.push(h0, h1 + t, h1, h0, h0 + t, h1 + t); // hole
  }
  return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
}

/** Value of a per-vertex field at the surface vertex nearest to a point. */
export function valueAt(field: { positions: Float32Array }, values: Float32Array, at: Vec3): number {
  let best = 0, distance = Infinity;
  for (let i = 0; i < field.positions.length / 3; i++) {
    const d = Math.hypot(field.positions[i * 3] - at[0], field.positions[i * 3 + 1] - at[1], field.positions[i * 3 + 2] - at[2]);
    if (d < distance) {
      distance = d;
      best = i;
    }
  }
  return values[best];
}
