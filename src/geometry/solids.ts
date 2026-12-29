import { weldVertices, type Mesh } from "./mesh.js";

/** mm³. Slivers that are left over from cutting are no parts of their own. */
const CRUMB = 1e-3;

/**
 * How many pieces a model falls apart into: solids that OpenSCAD did not join and that have no corner in common. They
 * can still touch: along an edge, or where rounding (0.1 + 0.2 is not 0.3) left faces apart. A cavity inside a solid is
 * no piece of its own, but something loose in that cavity is.
 */
export function countSolids(mesh: Mesh): number {
  const count = countShells(mesh);
  // The same corner can be listed more than once, as in an STL: then only its place tells what hangs together.
  return count > 1 ? countShells(weldVertices(mesh)) : 1;
}

/** Counts connected surfaces around material. Those around a cavity face the other way, so their volume is negative. */
function countShells({ positions: p, indices: x }: Mesh): number {
  const parent = Uint32Array.from({ length: p.length / 3 }, (_, i) => i);
  const root = (v: number): number => {
    while (parent[v] !== v) v = parent[v] = parent[parent[v]];
    return v;
  };
  for (let t = 0; t < x.length; t += 3) {
    const a = root(x[t]);
    parent[root(x[t + 1])] = a;
    parent[root(x[t + 2])] = a;
  }
  const volumes = new Map<number, number>();
  let total = 0;
  for (let t = 0; t < x.length; t += 3) {
    const a = x[t] * 3, b = x[t + 1] * 3, c = x[t + 2] * 3;
    const v = (p[a] * (p[b + 1] * p[c + 2] - p[b + 2] * p[c + 1]) - p[a + 1] * (p[b] * p[c + 2] - p[b + 2] * p[c]) + p[a + 2] * (p[b] * p[c + 1] - p[b + 1] * p[c])) / 6;
    const shell = root(x[t]);
    volumes.set(shell, (volumes.get(shell) ?? 0) + v);
    total += v;
  }
  const outward = total < 0 ? -1 : 1; // a polyhedron() or an imported STL can be inside out
  return [...volumes.values()].filter((v) => v * outward > CRUMB).length;
}
