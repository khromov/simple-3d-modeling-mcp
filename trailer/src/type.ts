/** Words as solid 3D letters, from the outlines of Jost (public/data/letters.json). */

import { ExtrudeGeometry, Group, MathUtils, Mesh, MeshLambertMaterial, ShapePath, SphereGeometry, type BufferGeometry } from "three";
import { bounce, hash, inCubic, seg, spring } from "./ease.js";

export interface LetterData {
  capHeight: number;
  glyphs: Record<string, { advance: number; commands: [string, ...number[]][] }>;
  kern: Record<string, number>;
}

const cache = new Map<string, BufferGeometry>();

/** One letter, 1 unit of cap height tall and `depth` thick, front at z = 0. */
function letter(data: LetterData, ch: string, depth: number): BufferGeometry {
  const key = `${ch}${depth}`;
  let geometry = cache.get(key);
  if (!geometry) {
    const path = new ShapePath(), s = 1 / data.capHeight;
    for (const [command, ...a] of data.glyphs[ch].commands) {
      const v = a.map((x) => x * s);
      if (command === "moveTo") path.moveTo(v[0], v[1]);
      else if (command === "lineTo") path.lineTo(v[0], v[1]);
      else if (command === "quadraticCurveTo") path.quadraticCurveTo(v[0], v[1], v[2], v[3]);
      else if (command === "bezierCurveTo") path.bezierCurveTo(v[0], v[1], v[2], v[3], v[4], v[5]);
    }
    geometry = new ExtrudeGeometry(path.toShapes(), { depth, bevelEnabled: false, curveSegments: 14 }).translate(0, 0, -depth);
    cache.set(key, geometry);
  }
  return geometry;
}

export interface WordStyle { front: string; side: string; dot?: string }

export class Word {
  readonly group = new Group();
  /** In units of the cap height. */
  readonly width: number;
  dotX = 0;
  readonly dotRadius = 0.115;
  dot?: Mesh;
  readonly letters: Mesh[] = [];
  readonly #x: number[] = [];
  /** Words with a g or p stand on its tail; without this it would be in the floor. */
  readonly #tail: number;

  /** A full stop at the end becomes a ball. `accent` colours the letters from an index on. */
  constructor(data: LetterData, readonly text: string, style: WordStyle, depth = 0.2, accent?: { from: number; style: WordStyle }) {
    // Some of the light is built in, so that the letters stay readable in any direction.
    const paint = (s: WordStyle) => {
      const front = new MeshLambertMaterial({ color: s.front, emissive: s.front, emissiveIntensity: 0.72 });
      front.color.multiplyScalar(0.42);
      return [front, new MeshLambertMaterial({ color: s.side, emissive: s.side, emissiveIntensity: 0.25 })];
    };
    const plain = paint(style), accented = accent && paint(accent.style);
    this.#tail = /[gjpqy]/.test(text) ? 0.3 : 0;
    let x = 0;
    [...text].forEach((ch, i) => {
      if (ch === "." && i === text.length - 1) {
        this.dotX = x + this.dotRadius + 0.05;
        this.dot = new Mesh(new SphereGeometry(this.dotRadius, 40, 24), new MeshLambertMaterial({ color: style.dot ?? style.side, emissive: style.dot ?? style.side, emissiveIntensity: 0.2 }));
        this.dot.castShadow = this.dot.receiveShadow = true;
        this.group.add(this.dot);
        x = this.dotX + this.dotRadius;
        return;
      }
      if (ch !== " ") {
        const mesh = new Mesh(letter(data, ch, depth), accented && i >= accent.from ? accented : plain);
        mesh.castShadow = mesh.receiveShadow = true;
        this.letters.push(mesh);
        this.#x.push(x);
        this.group.add(mesh);
      }
      x += (data.glyphs[ch].advance + (data.kern[text.slice(i, i + 2)] ?? 0)) / data.capHeight;
    });
    this.width = x;
    this.dot?.position.set(this.dotX, this.dotRadius, -depth / 2);
  }

  /** Letters stand up out of the floor at `start`, one after the other, and sink back into it at `end`. */
  rise(t: number, start: number, end: number): void {
    this.group.visible = t > start - 0.05 && t < end + 0.6;
    if (!this.group.visible) return;
    this.letters.forEach((mesh, i) => {
      const up = spring(t - start - i * 0.035, 2.1, 8.5);
      const down = inCubic(seg(t, end + i * 0.02, end + 0.26 + i * 0.02));
      const y = -1.45 * (1 - up) - (1.5 + this.#tail) * down;
      mesh.position.set(this.#x[i], y + this.#tail * Math.min(1, up), 0);
      mesh.rotation.x = MathUtils.degToRad(-18 * (1 - Math.min(1, up)));
      mesh.visible = y + this.#tail > -1.4;
    });
    if (this.dot) {
      const h = bounce(seg(t, start + 0.1, start + 0.1 + 0.4) + Math.max(0, t - start - 0.5) / 0.4);
      const down = inCubic(seg(t, end, end + 0.25));
      this.dot.position.y = this.dotRadius + this.#tail + 3.4 * h - (0.6 + this.#tail) * down;
      this.dot.visible = t > start + 0.1 && down < 1;
    }
  }

  /** Letters fall from above and hit the floor at `start` (for words lying on it: along z). */
  slam(t: number, start: number, height: number): void {
    this.group.visible = t > start - 0.3;
    this.letters.forEach((mesh, i) => {
      const at = start + i * 0.018;
      const k = seg(t, at - 0.22, at);
      const over = t > at ? Math.abs(Math.exp(-13 * (t - at)) * Math.sin(20 * (t - at))) * 0.05 : 0;
      mesh.position.set(this.#x[i], 0, height * (1 - k * k) + over);
      mesh.rotation.set((1 - k) * 0.7 * (hash(i) - 0.5), (1 - k) * 0.9 * (hash(i + 40) - 0.5), 0);
      mesh.visible = k > 0;
    });
  }
}
