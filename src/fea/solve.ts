/** Runs a force test as the user or the AI described it (a StressSetup). */

import { facingOutward, type Mesh } from "../geometry/mesh.js";
import { resolveFaces } from "../lab/faces.js";
import { infillStiffness, resolveMaterial } from "../lab/materials.js";
import type { StressResult, StressSetup } from "../lab/types.js";
import { solveModel, type StressModel } from "./solver.js";

/**
 * Cells per quality level. For solid parts, bending is accurate with far fewer (a wall
 * needs one or two cells); more cells mainly sharpen the stress around holes and corners.
 * Large flat parts with sparse infill need more: their thin skins carry the bending.
 */
export const QUALITY_CELLS: Record<StressSetup["quality"], number> = { fast: 25_000, normal: 100_000, fine: 400_000 };

/** Looks up everything a setup refers to: the material's numbers and the selected faces. */
export function stressModel(mesh: Mesh, setup: StressSetup): StressModel {
  return {
    material: resolveMaterial(setup.print),
    print: setup.print,
    infillStiffness: infillStiffness(setup.print.infill),
    supports: setup.supports.map(({ at, kind }) => ({ region: resolveFaces(mesh, at), kind })),
    loads: setup.loads.map(({ at, force }) => ({ region: resolveFaces(mesh, at), force })),
    ownWeight: setup.ownWeight,
    temperature: setup.temperature,
    maxCells: QUALITY_CELLS[setup.quality],
  };
}

/** Blocks until done; servers use StressService instead. */
export function solveStress(mesh: Mesh, setup: StressSetup, opts: { onProgress?: (progress: number) => void } = {}): StressResult {
  const outward = facingOutward(mesh);
  return solveModel(outward, stressModel(outward, setup), opts);
}
