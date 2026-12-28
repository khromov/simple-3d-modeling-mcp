/**
 * Panels of the viewer, simplified, as slabs with a printed front. Thick ink
 * sides stand in for the hard shadows of the real page.
 */

import { BoxGeometry, CanvasTexture, Group, Mesh, MeshLambertMaterial, SRGBColorSpace, type Material } from "three";
import { C, MONO, SANS } from "./theme.js";

export type Ctx = CanvasRenderingContext2D;
export type Face = (c: Ctx, w: number, h: number, state: string) => void;

const PX = 9; // canvas pixels per mm

function print(w: number, h: number, scale = PX) {
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(w * scale);
  canvas.height = Math.round(h * scale);
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  texture.anisotropy = 16;
  return { canvas, c: canvas.getContext("2d")!, texture, scale };
}

export class Card {
  readonly group = new Group();
  readonly mesh: Mesh;
  readonly #sheet;
  #state: string | null = null;

  /** Its middle is the group's origin; the front faces +Z. */
  constructor(readonly w: number, readonly h: number, depth: number, readonly draw: Face, opts: { side?: string; back?: Face; glow?: number } = {}) {
    this.#sheet = print(w, h);
    const glow = opts.glow ?? 0.74;
    const printed = (map: CanvasTexture) => new MeshLambertMaterial({ map, emissive: 0xffffff, emissiveMap: map, emissiveIntensity: glow, color: 0xffffff * 1 }) as MeshLambertMaterial;
    const side = new MeshLambertMaterial({ color: opts.side ?? C.ink });
    const front = printed(this.#sheet.texture);
    front.color.setScalar(1 - glow * 0.8);
    let back: Material = side;
    if (opts.back) {
      const sheet = print(w, h);
      sheet.c.scale(sheet.scale, sheet.scale);
      opts.back(sheet.c, w, h, "");
      back = printed(sheet.texture);
      (back as MeshLambertMaterial).color.setScalar(1 - glow * 0.8);
    }
    this.mesh = new Mesh(new BoxGeometry(w, h, depth), [side, side, side, side, front, back]);
    this.mesh.castShadow = this.mesh.receiveShadow = true;
    this.group.add(this.mesh);
    this.set("");
  }

  /** Redraws the front, only when something on it changed. */
  set(state: string): void {
    if (state === this.#state) return;
    this.#state = state;
    const { c, scale, texture } = this.#sheet;
    c.setTransform(scale, 0, 0, scale, 0, 0);
    c.clearRect(0, 0, this.w, this.h);
    this.draw(c, this.w, this.h, state);
    texture.needsUpdate = true;
  }
}

// -- Drawing ------------------------------------------------------------------

export function sheet(c: Ctx, w: number, h: number, fill: string = C.raised, ink: string = C.ink, line = 1.1): void {
  c.fillStyle = fill;
  c.fillRect(0, 0, w, h);
  c.strokeStyle = ink;
  c.lineWidth = line * 2;
  c.strokeRect(0, 0, w, h);
}

export function text(c: Ctx, s: string, x: number, y: number, size: number, opts: { weight?: number; mono?: boolean; color?: string; align?: CanvasTextAlign; spacing?: number } = {}): number {
  c.font = `${opts.weight ?? (opts.mono ? 500 : 600)} ${size}px ${opts.mono ? MONO : SANS}`;
  c.letterSpacing = `${opts.spacing ?? 0}px`;
  c.fillStyle = opts.color ?? C.ink;
  c.textAlign = opts.align ?? "left";
  c.textBaseline = "alphabetic";
  c.fillText(s, x, y);
  const width = c.measureText(s).width;
  c.letterSpacing = "0px";
  return width;
}

/** The numbered heading of a sidebar section. */
export function heading(c: Ctx, w: number, number: string, title: string, aside = "", ink: string = C.ink, paper: string = C.raised): void {
  c.fillStyle = ink;
  c.fillRect(6, 5.6, 9.5, 6.6);
  text(c, number, 10.75, 10.6, 4.7, { mono: true, color: paper, align: "center" });
  text(c, title.toUpperCase(), 19, 11, 6, { weight: 650, spacing: 0.55, color: ink });
  if (aside) text(c, aside, w - 6, 10.8, 4.8, { mono: true, align: "right", color: ink });
}

/** Lucide icons (ISC licence), as used in the viewer. */
const ICONS: Record<string, string[]> = {
  box: ["M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z", "m3.3 7 8.7 5 8.7-5", "M12 22V12"],
  hand: ["M18 11V6a2 2 0 0 0-2-2a2 2 0 0 0-2 2", "M14 10V4a2 2 0 0 0-2-2a2 2 0 0 0-2 2v2", "M10 10.5V6a2 2 0 0 0-2-2a2 2 0 0 0-2 2v8", "M18 8a2 2 0 1 1 4 0v6a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.86-5.99-2.34l-3.6-3.6a2 2 0 0 1 2.83-2.82L7 15"],
  weight: ["M15 5a3 3 0 1 1-6 0a3 3 0 1 1 6 0", "M6.5 8a2 2 0 0 0-1.905 1.46L2.1 18.5A2 2 0 0 0 4 21h16a2 2 0 0 0 1.925-2.54L19.4 9.5A2 2 0 0 0 17.48 8Z"],
  download: ["M12 15V3", "M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4", "m7 10 5 5 5-5"],
  external: ["M15 3h6v6", "M10 14 21 3", "M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"],
  check: ["M20 6 9 17l-5-5"],
  circleCheck: ["M22 12a10 10 0 1 1-20 0a10 10 0 1 1 20 0", "m16 9-5.5 5.5L8 12"],
  arrowUp: ["m5 12 7-7 7 7", "M12 19V5"],
};

/** `x`, `y` is the top left corner. */
export function icon(c: Ctx, name: string, x: number, y: number, size: number, color: string = C.ink, width = 2.25): void {
  c.save();
  c.translate(x, y);
  c.scale(size / 24, size / 24);
  c.strokeStyle = color;
  c.lineWidth = width;
  c.lineCap = c.lineJoin = "round";
  for (const d of ICONS[name]) c.stroke(new Path2D(d));
  c.restore();
}
