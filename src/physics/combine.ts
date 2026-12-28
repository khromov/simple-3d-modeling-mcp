/** Rigidly joins parts, such as a phone and the case it sits in. Runs on the server and in the page. */

import type { MassProperties, Vec3 } from "../lab/types.js";
import type { CollisionShape } from "./shape.js";

/** Mass, centre and inertia of several parts that move as one. All in the same coordinates. */
export function combineMass(parts: MassProperties[]): MassProperties {
  const mass = parts.reduce((sum, p) => sum + p.mass, 0);
  if (parts.length === 1 || mass === 0) return parts[0] ?? { mass: 0, center: [0, 0, 0], inertia: [0, 0, 0, 0, 0, 0] };
  const center = [0, 1, 2].map((k) => parts.reduce((sum, p) => sum + p.mass * p.center[k], 0) / mass) as Vec3;
  const inertia: MassProperties["inertia"] = [0, 0, 0, 0, 0, 0];
  for (const p of parts) {
    // Parallel axis theorem: from each part's own centre to the common one.
    const [x, y, z] = [0, 1, 2].map((k) => p.center[k] - center[k]);
    const moved = [y * y + z * z, x * x + z * z, x * x + y * y, -x * y, -x * z, -y * z];
    for (let k = 0; k < 6; k++) inertia[k] += p.inertia[k] + p.mass * moved[k];
  }
  return { mass, center, inertia };
}

/** Contacts of several parts that move as one. The volume ratio stays that of the first: it warns about the model itself. */
export function combineShapes(shapes: CollisionShape[]): CollisionShape {
  if (shapes.length === 1) return shapes[0];
  const edge = (end: "min" | "max", pick: (...v: number[]) => number) => [0, 1, 2].map((k) => pick(...shapes.map((s) => s[end][k]))) as Vec3;
  return { hulls: shapes.flatMap((s) => s.hulls), min: edge("min", Math.min), max: edge("max", Math.max), volumeRatio: shapes[0].volumeRatio };
}
