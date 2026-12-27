import type { Mesh } from "../../src/geometry/mesh.js";
import type { MassProperties, Vec3 } from "../../src/lab/types.js";

/** Closed solid of revolution about Z. The profile is a loop of [radius, z], counter-clockwise with r to the right. */
export function revolve(profile: Array<[number, number]>, segments = 48): Mesh {
  const positions: number[] = [], indices: number[] = [];
  const m = profile.length;
  for (let i = 0; i < segments; i++) {
    const a = (i / segments) * 2 * Math.PI;
    for (const [r, z] of profile) positions.push(r * Math.cos(a), r * Math.sin(a), z);
  }
  for (let i = 0; i < segments; i++) {
    for (let j = 0; j < m; j++) {
      const a = i * m + j, b = i * m + ((j + 1) % m), c = ((i + 1) % segments) * m + j, d = ((i + 1) % segments) * m + ((j + 1) % m);
      if (profile[j][0] > 0) indices.push(a, c, b);
      if (profile[(j + 1) % m][0] > 0) indices.push(b, c, d);
    }
  }
  return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
}

/** Straight prism over a simple polygon given counter-clockwise, cut into triangles by ear clipping. */
export function extrude(polygon: Array<[number, number]>, height: number): Mesh {
  const n = polygon.length;
  const positions = [0, height].flatMap((z) => polygon.flatMap(([x, y]) => [x, y, z]));
  const indices: number[] = [];
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    indices.push(i, j, j + n, i, j + n, i + n);
  }
  const area = (a: number, b: number, c: number) =>
    (polygon[b][0] - polygon[a][0]) * (polygon[c][1] - polygon[a][1]) - (polygon[b][1] - polygon[a][1]) * (polygon[c][0] - polygon[a][0]);
  const left = polygon.map((_, i) => i);
  while (left.length > 2) {
    const at = left.findIndex((b, i) => {
      const a = left[(i + left.length - 1) % left.length], c = left[(i + 1) % left.length];
      return area(a, b, c) > 0 && !left.some((p) => p !== a && p !== b && p !== c && area(a, b, p) >= 0 && area(b, c, p) >= 0 && area(c, a, p) >= 0);
    });
    const a = left[(at + left.length - 1) % left.length], b = left[at], c = left[(at + 1) % left.length];
    indices.push(a, c, b, a + n, b + n, c + n);
    left.splice(at, 1);
  }
  return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
}

/** A cup without a handle: 80 mm wide, 95 mm tall, 4 mm walls. */
export const cup = () => revolve([[0, 0], [40, 0], [40, 95], [36, 95], [36, 4], [0, 4]]);

/** A tray with 1.2 mm walls. */
export function tray(w = 150, d = 100, h = 12, t = 1.2): Mesh {
  const positions: number[] = [];
  for (const [x0, y0, z] of [[0, 0, 0], [0, 0, h], [t, t, h], [t, t, t]]) positions.push(x0, y0, z, w - x0, y0, z, w - x0, d - y0, z, x0, d - y0, z);
  const indices: number[] = [0, 2, 1, 0, 3, 2, 12, 13, 14, 12, 14, 15];
  for (let ring = 0; ring < 3; ring++) {
    for (let i = 0; i < 4; i++) {
      const a = ring * 4 + i, b = ring * 4 + ((i + 1) % 4);
      indices.push(a, b, b + 4, a, b + 4, a + 4);
    }
  }
  return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
}

/** A phone stand, 70 mm wide: a lip in front (y = 0 to 4), a base and a rest leaning back at 70°. Stands on z = 0. */
export function phoneStand(): Mesh {
  const side = extrude([[0, 0], [80, 0], [80, 4], [37, 4], [62, 73.5], [57.5, 75], [32, 4], [4, 4], [4, 14], [0, 14]], 70);
  // The side view was drawn in X-Y: stand it up (Y becomes Z, X becomes Y, the extrusion becomes X).
  const p = side.positions;
  for (let i = 0; i < p.length; i += 3) [p[i], p[i + 1], p[i + 2]] = [p[i + 2], p[i], p[i + 1]];
  return side;
}

/** A J-shaped hook lying on its side, 10 mm thick. */
export const hook = () => extrude([[0, 0], [40, 0], [50, 10], [50, 30], [42, 30], [42, 14], [36, 8], [8, 8], [8, 80], [0, 80]], 10);

/** Exact mass, centre and inertia of an evenly dense closed mesh (sum over tetrahedra from the origin). */
export function solidMass(mesh: Mesh, density = 1.24): MassProperties {
  const { positions: p, indices } = mesh;
  let volume = 0;
  const first = [0, 0, 0];
  const second = [0, 0, 0, 0, 0, 0]; // xx yy zz xy xz yz
  for (let i = 0; i < indices.length; i += 3) {
    const [a, b, c] = [0, 1, 2].map((k) => Array.from(p.subarray(indices[i + k] * 3, indices[i + k] * 3 + 3)));
    const v = (a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6;
    volume += v;
    for (let k = 0; k < 3; k++) first[k] += (v * (a[k] + b[k] + c[k])) / 4;
    [[0, 0], [1, 1], [2, 2], [0, 1], [0, 2], [1, 2]].forEach(([j, k], n) => {
      const s = [a, b, c].reduce((sum, q) => sum + q[j] * q[k], 0) + (a[j] + b[j] + c[j]) * (a[k] + b[k] + c[k]);
      second[n] += (v * s) / 20;
    });
  }
  const rho = density * 1e-6; // g/cm³ → kg/mm³
  const mass = volume * rho;
  const center = first.map((f) => f / volume) as Vec3;
  const [xx, yy, zz, xy, xz, yz] = second.map((s) => s * rho);
  const [x, y, z] = center;
  return {
    mass,
    center,
    inertia: [
      yy + zz - mass * (y * y + z * z),
      xx + zz - mass * (x * x + z * z),
      xx + yy - mass * (x * x + y * y),
      -(xy - mass * x * y),
      -(xz - mass * x * z),
      -(yz - mass * y * z),
    ],
  };
}
