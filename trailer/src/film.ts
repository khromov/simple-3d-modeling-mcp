/**
 * The film: 40 seconds, cut to the beat (120 BPM: a beat is 0.5 s, a bar 2 s).
 *
 *   0  a prompt is typed            18  on the table       (Verify.)
 *   4  code becomes a part  (Ask.)  22  under load         (Test.)
 *   8  views and sizes    (Check.)  28  printed in layers  (Print.)
 *  12  versions          (Change.)  32  falling cards      (Zero setup. Open source.)
 *                                   36  Sketchpad 3D MCP
 *
 * The phone stand stays in the middle while the ground turns over from one
 * world to the next. `update(t)` puts everything in its state at a time and
 * keeps no history, so frames can be rendered in any order.
 */

import {
  BoxGeometry, Color, ConeGeometry, CylinderGeometry, DoubleSide, ExtrudeGeometry, Group, Mesh, MeshBasicMaterial, MeshLambertMaterial,
  PlaneGeometry, Quaternion, Scene, Shape, SphereGeometry, Vector2, Vector3, type BufferGeometry,
} from "three";
import type { LineMaterial } from "three/addons/lines/LineMaterial.js";
import { LineSegments2 } from "three/addons/lines/LineSegments2.js";
import { CameraPath, onPlane, sizeAt, type Shot } from "./camera.js";
import { Card, heading, icon, sheet, text, type Ctx } from "./cards.js";
import { clamp, hash, inCubic, inOut, inQuad, lerp, outBack, outCubic, outQuint, seg, spring, thump } from "./ease.js";
import { Floor } from "./floor.js";
import { face, fitWord, mount, standWord } from "./layout.js";
import type { FilmRenderer } from "./render.js";
import { BentStand, edgesOf, geometryOf, inkLines, Layer, ORIGIN, plastic, Solid, type Models, type StressHead } from "./stand.js";
import { C } from "./theme.js";
import { Word, type LetterData } from "./type.js";

export const DURATION = 40;

export interface FilmData {
  models: Models;
  letters: LetterData;
  stress: StressHead;
  stressField: ArrayBuffer;
  table: { dt: number; stand: number[][]; phone: (number[] | null)[]; events: Record<string, number> };
  cards: { size: [number, number, number]; gap: number; count: number; ball: number; dt: number; ballPath: number[][]; cards: number[][][]; hit: number };
}

type Update = (t: number) => void;

/** A shot whose subject (at the middle of the world) stands `side` mm right of the picture's middle. */
function shot(from: number, to: number, az: number, el: number, dist: number, side: number, up: number, drift: Shot["drift"] = {}): Shot {
  const a = (az * Math.PI) / 180;
  return { from, to, az, el, dist, target: [Math.sin(a) * side, -Math.cos(a) * side, up], drift };
}

const SHOTS: Shot[] = [
  { from: -2, to: 0, az: -90, el: 72, dist: 640, target: [0, 6, 0], drift: { el: -1.1, dist: -0.018 } },
  shot(3.0, 4.1, -58, 22, 470, 78, 44, { az: -2.2, dist: -0.008 }),
  shot(7.45, 8.4, -103, 10, 590, 0, 118, { az: 1.6, dist: -0.006 }),
  shot(11.45, 12.35, -56, 23, 500, 42, 44, { az: -1.6, dist: -0.01 }),
  shot(17.35, 18.15, -112, 17, 580, 96, 62, { az: 3.0, dist: -0.012 }),
  shot(21.35, 22.15, -22, 19, 490, 72, 48, { az: -2.4, dist: -0.01 }),
  shot(27.35, 28.15, -66, 24, 520, 82, 38, { az: 3.2, dist: -0.012 }),
  shot(30.85, 31.7, -40, 23, 690, -8, 28, { az: -3.4, dist: -0.02 }),
  { from: 34.42, to: 35.42, az: -90, el: 70, dist: 760, target: [0, -4, 0], drift: { el: 0.7, dist: -0.006 } },
];
// The panels of the views are right of the word.
SHOTS[2].target = [-50, -64, 125];

/** When something lands hard enough to shake the camera, and how much. */
const KNOCKS: [number, number][] = [[4, 2.4], [4.5, 1.2], [5, 1], [5.5, 1.2], [18, 2], [19.1, 0.8], [22, 1.8], [28, 1.4], [32, 0.8], [35.485, 2.4], [36, 4.5]];

export function createFilm(film: FilmRenderer, scene: Scene, data: FilmData) {
  const path = new CameraPath(SHOTS);
  const { camera } = path;
  scene.add(camera);
  const updates: Update[] = [];

  const floor = new Floor(film.renderer, [
    { at: 17.5, to: "wood", center: [0, 0] },
    { at: 21.5, to: "blueprint", center: [0, 0] },
    { at: 27.5, to: "yellow", center: [0, 0] },
    { at: 31, to: "paper", center: [0, 0] },
  ]);
  scene.add(floor.mesh);
  scene.background = floor.background;

  // -- Words ------------------------------------------------------------------

  const onPaper = { front: C.ink, side: C.red };
  const say = (label: string, style: { front: string; side: string; dot?: string }, index: number, from: number, to: number, x: number, y: number, right: number, yaw: number) => {
    const word = new Word(data.letters, label, style);
    standWord(word, path.still(index, (Math.max(from, SHOTS[index].to) + to) / 2), x, y, right, yaw);
    scene.add(word.group);
    updates.push((t) => word.rise(t, from, to));
    return word;
  };
  say("Ask.", onPaper, 1, 4, 7.45, -0.88, -0.6, 0.02, 12);
  say("Check.", onPaper, 2, 8, 11.5, -0.94, -0.74, -0.09, 8);
  say("Change.", onPaper, 3, 12, 17.15, -0.94, -0.66, -0.1, 12);
  say("Verify.", { front: C.raised, side: C.ink, dot: C.red }, 4, 18, 21.2, -0.89, -0.66, -0.12, 10);
  say("Test.", { front: C.blueInk, side: C.blueAccent }, 5, 22, 27.15, -0.88, -0.68, -0.13, 12);
  say("Print.", { front: C.ink, side: C.red }, 6, 28, 30.7, -0.9, -0.6, -0.04, 12);

  // -- The stand --------------------------------------------------------------

  const hero = new Group();
  scene.add(hero);
  const yellow = plastic(C.yellow), red = plastic(C.red), ink = inkLines();
  const morph = plastic(C.yellow);
  const V = data.models;
  const parts = V.parts.map((p) => new Solid(geometryOf(p), yellow, ink));
  const v1 = new Solid(geometryOf(V.v1), morph, ink), v3 = new Solid(geometryOf(V.v3), red, ink);
  const thicker = V.thicker.map((p) => new Solid(geometryOf(p), morph, ink));
  const slot = V.slot.map((p) => new Solid(geometryOf(p), morph, ink));
  const finished = geometryOf(V.v3);
  const bent = new BentStand(data.stress, data.stressField, finished, C.red);
  hero.add(...parts, v1, v3, ...thicker, ...slot, bent);
  updates.push(heroUpdate());

  /** Pose of the simulated table at a time of the film: slowed down, and without the waiting in between. */
  const tableTime = (t: number) => {
    if (t < 18.95) return clamp(0.1208 + (t - 18) * 0.3, 0, 0.74);
    if (t < 19.75) return Math.min(0.75 + (t - 19) * 0.36, 1.2);
    if (t < 20) return lerp(1.2, 2.25, seg(t, 19.75, 20));
    return Math.min(2.25 + (t - 20) * 0.42, 3.4);
  };
  const simulated = (frames: (number[] | null)[], dt: number, time: number, target: { position: Vector3; quaternion: Quaternion }) => {
    const i = clamp(time / dt - 1, 0, frames.length - 1), a = frames[Math.floor(i)], b = frames[Math.min(frames.length - 1, Math.floor(i) + 1)];
    if (!a || !b) return false;
    const k = i % 1;
    target.position.set(lerp(a[0], b[0], k), lerp(a[1], b[1], k), lerp(a[2], b[2], k));
    target.quaternion.set(a[3], a[4], a[5], a[6]).slerp(new Quaternion(b[3], b[4], b[5], b[6]), k);
    return true;
  };

  function heroUpdate(): Update {
    const back = { position: new Vector3(), quaternion: new Quaternion() }, upright = new Quaternion();
    // The back plate swings up around its lower edge.
    const hinge = new Vector3(0, 22, 0);
    const show = (one: Group | null) => { for (const o of [...parts, v1, v3, ...thicker, ...slot, bent]) o.visible = o === one; };
    return (t) => {
      hero.position.copy(ORIGIN);
      hero.quaternion.identity();
      hero.visible = t > 3.9 && t < 27.32;

      if (t < 6) {
        show(null);
        const [base, plate, lip, ribs] = parts;
        base.visible = t >= 3.95;
        base.scale.set(1, 1, Math.max(0.02, spring(t - 4, 3, 9)));
        base.position.z = 0;
        plate.visible = t > 4.4;
        const swing = (-Math.PI / 3) * (1 - spring(t - 4.42, 2.2, 6.5));
        plate.rotation.x = swing;
        plate.position.copy(hinge).sub(hinge.clone().applyAxisAngle(new Vector3(1, 0, 0), swing));
        lip.visible = t > 4.85;
        const far = 1 - outBack(seg(t, 4.86, 5.1), 1.2);
        lip.position.set(0, -Math.sin(Math.PI / 3) * 130 * far, Math.cos(Math.PI / 3) * 130 * far);
        ribs.visible = t > 5.35;
        const push = 1 - outBack(seg(t, 5.36, 5.6), 1.2);
        ribs.position.set(0, 150 * push, 0);
      } else if (t < 12.95) {
        show(v1);
      } else if (t < 14.45) {
        show(thicker[Math.round(30 * clamp(spring(t - 13, 1.7, 5.5), 0, 1))]);
      } else if (t < 21.99) {
        show(t < 17.6 ? slot[Math.round(30 * inOut(seg(t, 14.5, 15.35)))] : v3);
      } else {
        show(bent);
      }

      // Paint runs over the part from the left.
      morph.color.set(C.yellow);
      paint.value = lerp(-60, 60, inOut(seg(t, 15.95, 16.5)));

      // A jump of joy when it is complete; it hovers while the views are taken.
      hero.position.z += 9 * Math.max(0, 1 - ((t - 6.12) / 0.2) ** 2) + 26 * (inOut(seg(t, 7.6, 8.1)) - inOut(seg(t, 11.55, 12)));

      if (t > 17.2 && t < 22) {
        simulated(data.table.stand, data.table.dt, tableTime(t), back);
        const jump = outCubic(seg(t, 17.2, 17.6));
        hero.position.lerp(back.position, jump);
        hero.quaternion.copy(upright).slerp(back.quaternion, jump);
        const home = seg(t, 21.3, 22);
        if (home > 0) {
          hero.position.lerp(ORIGIN, inOut(home));
          hero.position.z += 4 * 74 * home * (1 - home);
          hero.quaternion.slerp(upright, inOut(home));
        }
      }
    };
  }
  /** World x up to which the last version's colour has got. */
  const paint = { value: -60 };
  morph.onBeforeCompile = (shader) => {
    shader.uniforms.paint = paint;
    shader.uniforms.next = { value: new Color(C.red) };
    shader.vertexShader = shader.vertexShader.replace("#include <common>", "#include <common>\nvarying vec3 vWorld;")
      .replace("#include <project_vertex>", "#include <project_vertex>\nvWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;");
    shader.fragmentShader = shader.fragmentShader.replace("#include <common>", "#include <common>\nvarying vec3 vWorld; uniform float paint; uniform vec3 next;")
      .replace("#include <emissivemap_fragment>", `#include <emissivemap_fragment>
        float wet = 1.0 - smoothstep(paint - 0.4, paint + 0.4, vWorld.x + 3.0 * sin(vWorld.z * 0.16) + 2.0 * sin(vWorld.y * 0.21));
        diffuseColor.rgb = mix(diffuseColor.rgb, next, wet);
        totalEmissiveRadiance = mix(totalEmissiveRadiance, next * 0.12, wet);`);
  };

  promptScene();
  checkScene();
  changeScene();
  tableScene();
  stressScene();
  printScene();
  setupScene();
  modeSwitch();

  // -- 0: the prompt, and the code on its back --------------------------------

  function promptScene(): void {
    const PROMPT = "Make me a phone stand";
    const CODE: [string, string][][] = [
      [["// Phone stand", C.codeComment]],
      [["width = ", C.ink], ["80", C.codeNumber], [";", C.ink]],
      [["angle = ", C.ink], ["60", C.codeNumber], [";", C.ink]],
      [["base", C.codeBuiltin], ["();", C.ink]],
      [["back", C.codeBuiltin], ["(angle);", C.ink]],
      [["lip", C.codeBuiltin], ["();", C.ink]],
      [["ribs", C.codeBuiltin], ["();", C.ink]],
    ];
    const W = 250, H = 58;
    const prompt = new Card(W, H, 7, (c, w, h, state) => {
      const [typed, cursor] = state.split("|");
      sheet(c, w, h, C.raised, C.ink, 1.3);
      const x = 15 + text(c, typed ?? "", 15, h / 2 + 5.8, 17.5, { weight: 520 });
      if (cursor === "1") { c.fillStyle = C.red; c.fillRect(x + 1.2, h / 2 - 9.5, 1.7, 19); }
    });
    const key = new Card(34, 34, 9, (c, w, h) => { sheet(c, w, h, C.red, C.ink, 1.3); icon(c, "arrowUp", 7, 7, 20, "#ffffff", 2.6); }, { glow: 0.55 });
    const board = new Group();
    board.add(prompt.group, key.group);
    scene.add(board);

    const code = new Card(104, 74, 4, (c, w, h, state) => {
      const [shown, active] = state.split("|").map(Number);
      sheet(c, w, h);
      heading(c, w, "05", "Code", "v1");
      CODE.slice(0, shown).forEach((line, i) => {
        const y = 23.5 + i * 7.6;
        if (i === active) { c.fillStyle = "rgba(242,179,48,.55)"; c.fillRect(1.1, y - 5.7, w - 2.2, 7.6); }
        text(c, String(i + 1), 11, y, 5, { mono: true, color: C.inkFaint, align: "right" });
        let x = 16;
        for (const [s, color] of line) x += text(c, s, x, y, 5.6, { mono: true, color });
      });
    });
    const place = mount(code.group, path.still(1, 5.5), -0.44, 0.44, 78, 16, 4);
    scene.add(place);

    updates.push((t) => {
      board.visible = t < 4.3;
      if (board.visible) {
        const n = Math.round(PROMPT.length * seg(t, 0.55, 2.35));
        prompt.set(`${PROMPT.slice(0, n)}|${t < 2.9 && (t < 0.55 || (t > 0.55 && t < 2.45) || Math.floor(t * 2) % 2 === 0) ? 1 : 0}`);
        const rise = outQuint(seg(t, -0.6, 0.5));
        const away = inCubic(seg(t, 3.12, 3.72));
        board.position.set(0, 6 - 40 * away, lerp(-6, 9, rise) + 330 * away);
        board.rotation.set(-1.9 * away, 0.35 * away, 0.05 * (1 - rise));
        const press = seg(t, 2.86, 2.98) - outCubic(seg(t, 3.02, 3.2));
        key.group.position.set(W / 2 - 26, 0, 5.4 - 5.2 * press);
        prompt.group.position.z = -1.5 * press;
        board.visible = away < 1;
      }

      // The code flies in, over the camera, and lands beside the part.
      code.group.visible = t > 3.3 && t < 8;
      if (code.group.visible) {
        const k = outQuint(seg(t, 3.35, 4.15)), out = inCubic(seg(t, 7.4, 7.85));
        code.group.position.set(-150 * (1 - k), 190 * (1 - k) - 190 * out, 90 * (1 - k));
        code.group.rotation.set(-2.4 * (1 - k), 0.5 * (1 - k), 0.3 * (1 - k));
        const line = t < 4 ? -1 : t < 6 ? 3 + Math.floor((t - 4) / 0.5) : -1;
        code.set(`${Math.min(7, Math.max(Math.floor(seg(t, 3.5, 4) * 3), t >= 4 ? 4 + Math.floor((t - 4) / 0.5) : 0))}|${line}`);
      }
    });
  }

  // -- 8: three views on glass ------------------------------------------------

  function checkScene(): void {
    const LIFT = 26, Y = -64, X = 54, Z = 122;
    const [w, d, h] = V.stats[0].size;
    const drawing = geometryOf(V.v1).translate(ORIGIN.x, ORIGIN.y, LIFT);
    const lineInk = inkLines(C.ink, 3);
    interface View { hinge: Group; board: Mesh; lines: LineSegments2; axis: "x" | "y" | "z"; at: number; plane: number; marks: Card; tick: Group; fold: (k: number) => void }
    const views: View[] = [];

    const add = (name: string, axis: View["axis"], plane: number, pw: number, ph: number, hingeAt: Vector3, at: number, turn: "none" | "z" | "x", dims?: (c: Ctx, k: number) => void) => {
      const hinge = new Group();
      hinge.position.copy(hingeAt);
      const inner = new Group();
      inner.position.copy(hingeAt).negate();
      hinge.add(inner);
      const middle = new Vector3(0, 0, LIFT + h / 2);
      middle[axis] = plane;
      if (axis !== "z") middle.z = (10 + Z - 8) / 2;

      const glass = new Card(pw, ph, 1.2, (c, cw, ch, state) => {
        c.fillStyle = C.raised; c.fillRect(0, 0, cw, ch);
        c.strokeStyle = C.ink; c.lineWidth = 1.8; c.strokeRect(0, 0, cw, ch);
        text(c, name, 4.5, 9, 6, { mono: true, weight: 500 });
        dims?.(c, Number(state || 0));
      }, { glow: 0.5 });
      const materials = glass.mesh.material as MeshLambertMaterial[];
      for (const m of materials) { m.transparent = true; m.depthWrite = false; }
      glass.mesh.castShadow = false;
      glass.mesh.receiveShadow = false;
      glass.group.position.copy(middle);
      if (axis === "y") face(glass.group, -90);
      else if (axis === "x") face(glass.group, 0);
      else glass.group.rotation.set(0, 0, 0);

      const lines = edgesOf(drawing, lineInk);
      const tick = token();
      tick.position.copy(glass.group.position);
      tick.quaternion.copy(glass.group.quaternion);
      tick.translateX(pw / 2 - 11).translateY(ph / 2 - 11).translateZ(3);
      inner.add(glass.group, lines, tick);
      scene.add(hinge);
      views.push({
        hinge, board: glass.mesh, lines, axis, at, plane: plane + (axis === "y" ? -1.4 : 1.4), marks: glass, tick,
        fold: (k) => { if (turn === "z") hinge.rotation.z = (-Math.PI / 2) * k; if (turn === "x") hinge.rotation.x = (Math.PI / 2) * k; },
      });
    };
    const fmt = (v: number) => String(Math.round(v * 10) / 10);
    /** A dimension line with arrows that grows from its middle. */
    const dim = (c: Ctx, x0: number, y0: number, x1: number, y1: number, label: string, color: string, k: number) => {
      if (k <= 0) return;
      const mx = (x0 + x1) / 2, my = (y0 + y1) / 2, upright = x0 === x1;
      const [ax, ay, bx, by] = [lerp(mx, x0, k), lerp(my, y0, k), lerp(mx, x1, k), lerp(my, y1, k)];
      c.strokeStyle = c.fillStyle = color;
      c.lineWidth = 0.9;
      c.beginPath(); c.moveTo(ax, ay); c.lineTo(bx, by); c.stroke();
      for (const [px, py, s] of [[ax, ay, 1], [bx, by, -1]]) {
        c.beginPath(); c.moveTo(px, py);
        if (upright) { c.lineTo(px - 1.7, py + 4.5 * s); c.lineTo(px + 1.7, py + 4.5 * s); } else { c.lineTo(px + 4.5 * s, py - 1.7); c.lineTo(px + 4.5 * s, py + 1.7); }
        c.fill();
      }
      const size = 7.4, box = label.length * 4.5 + 5;
      c.save();
      c.translate(mx, my);
      if (upright) c.rotate(-Math.PI / 2);
      c.fillStyle = color; c.fillRect(-box / 2, -5, box, 10);
      text(c, label, 0, 2.7, size, { mono: true, color: "#ffffff", align: "center" });
      c.restore();
    };
    const ph = Z - 8 - 10, base = ph - (LIFT - 10);
    add("FRONT", "y", Y, 108, ph, new Vector3(0, Y, 0), 8, "none");
    add("RIGHT", "x", X, 112, ph, new Vector3(X, Y, 0), 8.5, "z", (c, k) => { dim(c, 56 - d / 2, base + 8.5, 56 + d / 2, base + 8.5, fmt(d), C.green, k); });
    add("TOP", "z", Z, 108, 112, new Vector3(0, Y, Z), 9.0, "x");
    // The front view's sizes sit on a clear sheet of their own, so that they stay sharp while the glass is see-through.
    const sizes = new Card(108, ph, 0.1, (c, _w, _h, state) => {
      const k = Number(state || 0);
      dim(c, 54 - w / 2, base + 8.5, 54 + w / 2, base + 8.5, fmt(w), C.red, k);
      dim(c, 7.5, base - h, 7.5, base, fmt(h), C.blue, k);
    });
    (sizes.mesh.material as MeshLambertMaterial[]).forEach((m, i) => { m.visible = i === 4; m.transparent = true; m.depthWrite = false; });
    sizes.mesh.castShadow = false;
    sizes.group.position.z = 1.3;
    views[0].board.parent!.add(sizes.group);

    updates.push((t) => {
      const on = t > 7.95 && t < 12.02;
      for (const v of views) v.hinge.visible = on;
      if (!on) return;
      const close = inOut(seg(t, 11.35, 11.8));
      const open = inOut(seg(t, 9.45, 10.2)) * (1 - close);
      const k0 = Math.round(outCubic(seg(t, 10.4, 10.75)) * (1 - close) * 24) / 24;
      sizes.set(String(k0));
      for (const [i, v] of views.entries()) {
        const k = outQuint(seg(t, v.at, v.at + 0.5)) * (1 - inOut(seg(t, 11.5, 11.95)));
        v.lines.scale.set(1, 1, 1);
        v.lines.position.set(0, 0, 0);
        v.lines.scale[v.axis] = Math.max(0.0001, 1 - k);
        v.lines.position[v.axis] = v.plane * k;
        v.fold(open);
        const materials = v.board.material as MeshLambertMaterial[];
        const seen = k * lerp(0.42, 0.93, open);
        for (const m of materials) m.opacity = seen;
        v.board.visible = k > 0.01;
        v.lines.visible = k > 0.005;
        v.marks.set(String(k0));
        const s = outBack(seg(t, 10.5 + i * 0.25, 10.72 + i * 0.25), 2.2) * (1 - seg(t, 11.3, 11.42));
        v.tick.scale.setScalar(Math.max(0.0001, s));
        v.tick.visible = s > 0.01;
      }
    });
  }

  /** A green disc with a tick. */
  function token(): Group {
    const g = new Group();
    const disc = new Mesh(new CylinderGeometry(7.5, 7.5, 2.4, 48).rotateX(Math.PI / 2), new MeshLambertMaterial({ color: C.green, emissive: C.green, emissiveIntensity: 0.4 }));
    const mark = new Card(11, 11, 0.1, (c) => icon(c, "check", 0.6, 0.6, 9.8, "#ffffff", 3.4), { glow: 1 });
    (mark.mesh.material as MeshLambertMaterial[]).forEach((m, i) => { m.visible = i === 4; m.transparent = true; });
    mark.mesh.castShadow = false;
    mark.group.position.z = 1.4;
    g.add(disc, mark.group);
    return g;
  }

  // -- 12: from version to version --------------------------------------------

  function changeScene(): void {
    const ASKS = ["Make it thicker", "Add a cable slot", "Now in red"];
    const AT = [13, 14.5, 16];
    const view = path.still(3, 14.8);

    // What was there before stays as thin blue lines for a moment.
    const ghosts = [V.v1, V.v2].map((p, i) => {
      const material: LineMaterial = inkLines(C.blue, 3.8, 0.99);
      material.depthTest = false;
      const lines = edgesOf(geometryOf(p), material);
      lines.position.copy(ORIGIN);
      lines.renderOrder = 5;
      scene.add(lines);
      return { lines, material, at: AT[i] };
    });

    // The tool that cuts the slot, on its way up the back plate.
    const cutter = new Mesh(new CylinderGeometry(8, 8, 78, 48), new MeshLambertMaterial({ color: C.blue, emissive: C.blue, emissiveIntensity: 0.25 }));
    cutter.castShadow = true;
    const a = Math.PI / 3, along = new Vector3(0, Math.cos(a), Math.sin(a)), out = new Vector3(0, -Math.sin(a), Math.cos(a));
    cutter.quaternion.setFromUnitVectors(new Vector3(0, 1, 0), out);
    scene.add(cutter);

    const bubbles = ASKS.map((ask, i) => {
      const w = [84, 91, 66][i];
      const card = new Card(w, 21, 4, (c, cw, ch) => { sheet(c, cw, ch, C.raised, C.ink, 1.1); text(c, ask, cw / 2, ch / 2 + 3.6, 10.5, { weight: 560, align: "center" }); });
      const place = mount(card.group, view, -0.5, 0.42, 88, 12, 0);
      scene.add(place);
      return { card, at: AT[i] };
    });

    const NAMES = ["Phone stand", "Thicker", "Cable slot", "Red"];
    const DOTS = [C.yellow, C.yellow, C.yellow, C.red];
    const history = new Card(80, 62, 4, (c, w, h, state) => {
      const [n, slide] = state.split("|").map(Number);
      sheet(c, w, h);
      heading(c, w, "04", "History", `${n}`);
      const row = 10.6;
      c.save();
      c.beginPath(); c.rect(1.1, 16, w - 2.2, h - 17.1); c.clip();
      for (let i = 0; i < n; i++) {
        const y = 16.5 + (n - 1 - i) * row - (1 - slide) * row, newest = i === n - 1;
        if (newest) { c.fillStyle = C.ink; c.fillRect(5, y, w - 10, row - 0.8); }
        const color = newest ? C.paper : C.ink;
        if (i > 0) { c.fillStyle = color; c.fillRect(11.6, y + 8, 0.9, 5); }
        c.fillStyle = DOTS[i]; c.fillRect(9.4, y + 2.2, 5.3, 5.3);
        c.strokeStyle = color; c.lineWidth = 0.9; c.strokeRect(9.4, y + 2.2, 5.3, 5.3);
        text(c, `v${i + 1}`, 19, y + 6.8, 5.2, { mono: true, color });
        text(c, NAMES[i], 28, y + 7, 6.2, { weight: 600, color });
      }
      c.restore();
    });
    const shelf = mount(history.group, view, 0.72, -0.02, 34, -16, 3);
    scene.add(shelf);

    updates.push((t) => {
      const on = t > 11.9 && t < 17.7;
      for (const g of ghosts) {
        const k = seg(t, g.at, g.at + 0.08) * (1 - inQuad(seg(t, g.at + 0.75, g.at + 1.2)));
        g.lines.visible = k > 0.01;
        g.material.opacity = 0.9 * k;
      }
      const cut = inOut(seg(t, 14.5, 15.35)), come = outCubic(seg(t, 14.05, 14.5)), leave = inCubic(seg(t, 15.38, 15.75));
      cutter.visible = t > 14.05 && t < 15.75;
      const s = 6 + 44 * cut, far = 16 + 150 * (1 - come) + 190 * leave;
      cutter.position.copy(ORIGIN).add(new Vector3(40, 22, 0)).addScaledVector(along, s).addScaledVector(out, far);

      bubbles.forEach(({ card, at }, i) => {
        const end = AT[i + 1] ? AT[i + 1] - 0.62 : 17.1;
        const k = spring(t - (at - 0.36), 2, 8), gone = inCubic(seg(t, end, end + 0.22));
        card.group.visible = t > at - 0.38 && gone < 1;
        card.group.rotation.x = -Math.PI * 0.5 * (1 - k) + Math.PI * 0.5 * gone;
        card.group.position.set(0, 26 * gone, 0);
        card.group.scale.setScalar(clamp(0.4 + 0.6 * k, 0, 1.1));
      });
      history.group.visible = on;
      if (on) {
        const n = 1 + AT.filter((x) => t >= x).length, since = n > 1 ? t - AT[n - 2] : 1;
        history.set(`${n}|${Math.round(outCubic(clamp(since / 0.3)) * 20) / 20}`);
        history.group.position.y = -95 * (1 - spring(t - 12.15, 1.9, 8)) - 110 * inCubic(seg(t, 17.1, 17.4));
        history.group.position.z = 1.6 * Math.max(0, thump(since * 1, 4, 10));
      }
    });
  }

  // -- 18: on the table -------------------------------------------------------

  function tableScene(): void {
    const phone = buildPhone();
    scene.add(phone);
    const { group: arrow, set } = buildArrow(C.yellow, 14);
    scene.add(arrow);
    const pose = { position: new Vector3(), quaternion: new Quaternion() };
    updates.push((t) => {
      phone.visible = t > 18.45 && t < 21.9;
      if (phone.visible) {
        simulated(data.table.phone, data.table.dt, Math.max(0.756, tableTime(t)), pose);
        const fall = 1 - inQuad(seg(t, 18.5, 19)), off = inCubic(seg(t, 21.2, 21.75));
        const slide = new Vector3(0, Math.cos(Math.PI / 3), Math.sin(Math.PI / 3));
        phone.position.copy(pose.position).addScaledVector(slide, 230 * fall + 330 * off);
        phone.quaternion.copy(pose.quaternion);
      }
      // The arrow touches the side of the base and pushes it along.
      arrow.visible = t > 19.45 && t < 21.1;
      if (arrow.visible) {
        simulated(data.table.stand, data.table.dt, Math.min(tableTime(t), data.table.events.release), pose);
        const come = outCubic(seg(t, 19.45, 19.95)), leave = inCubic(seg(t, 20.75, 21.05));
        const tip = new Vector3(80, 42, 14).applyQuaternion(pose.quaternion).add(pose.position);
        set(tip.add(new Vector3(1.5 + 90 * (1 - come) + 200 * leave, 0, 0)), new Vector3(-1, 0, 0), 74);
      }
    });
  }

  function buildPhone(): Group {
    const g = new Group();
    const r = 9, w = 72, h = 148;
    const outline = new Shape();
    outline.moveTo(-w / 2 + r, -h / 2).lineTo(w / 2 - r, -h / 2).absarc(w / 2 - r, -h / 2 + r, r, -Math.PI / 2, 0, false)
      .lineTo(w / 2, h / 2 - r).absarc(w / 2 - r, h / 2 - r, r, 0, Math.PI / 2, false)
      .lineTo(-w / 2 + r, h / 2).absarc(-w / 2 + r, h / 2 - r, r, Math.PI / 2, Math.PI, false)
      .lineTo(-w / 2, -h / 2 + r).absarc(-w / 2 + r, -h / 2 + r, r, Math.PI, Math.PI * 1.5, false);
    const body = new Mesh(new ExtrudeGeometry(outline, { depth: 8, bevelEnabled: false, curveSegments: 16 }), new MeshLambertMaterial({ color: "#2b2d31" }));
    const screen = new Card(66, 142, 0.1, (c, cw, ch) => {
      c.beginPath(); c.roundRect(0, 0, cw, ch, 6.5); c.clip();
      c.fillStyle = C.blue; c.fillRect(0, 0, cw, ch);
      c.fillStyle = C.yellow; c.beginPath(); c.arc(cw * 0.72, ch * 0.66, 30, 0, 7); c.fill();
      c.fillStyle = C.red; c.fillRect(0, ch * 0.7, cw * 0.55, ch);
      c.fillStyle = C.paper; c.beginPath(); c.moveTo(cw * 0.3, ch); c.lineTo(cw, ch * 0.76); c.lineTo(cw, ch); c.fill();
      text(c, "10:10", cw / 2, 37, 21, { weight: 560, color: "#ffffff", align: "center" });
      c.fillStyle = "#101216"; c.beginPath(); c.roundRect(cw / 2 - 9, 4, 18, 5, 2.5); c.fill();
    }, { glow: 0.6 });
    (screen.mesh.material as MeshLambertMaterial[]).forEach((m, i) => { m.visible = i === 4; m.transparent = true; });
    screen.mesh.castShadow = false;
    screen.group.position.z = 8.25;
    body.castShadow = body.receiveShadow = true;
    const edge = edgesOf(body.geometry, inkLines("#0c0d0f", 2));
    g.add(body, screen.group, edge);
    return g;
  }

  /** A chunky arrow like the ones of the viewer; `set` puts its tip somewhere. */
  function buildArrow(color: string, radius: number) {
    const material = new MeshLambertMaterial({ color, emissive: color, emissiveIntensity: 0.3 });
    const group = new Group();
    const head = new Mesh(new ConeGeometry(radius, radius * 2, 48).translate(0, -radius, 0), material);
    const shaft = new Mesh(new CylinderGeometry(radius * 0.42, radius * 0.42, 1, 32).translate(0, -0.5, 0), material);
    shaft.position.y = -radius * 1.9;
    head.castShadow = shaft.castShadow = head.receiveShadow = shaft.receiveShadow = true;
    group.add(head, shaft);
    return {
      group,
      set(tip: Vector3, direction: Vector3, length: number) {
        group.position.copy(tip);
        group.quaternion.setFromUnitVectors(new Vector3(0, 1, 0), direction.clone().normalize());
        shaft.scale.y = Math.max(1, length - radius * 1.9);
      },
    };
  }

  // -- 22: the force test -----------------------------------------------------

  function stressScene(): void {
    const { loads, press, bend } = data.stress;
    const EXAGGERATION = bend * 2;
    const AT = [23, 24, 25];
    const { group: arrow, set } = buildArrow(C.blueAccent, 9);
    scene.add(arrow);
    const direction = new Vector3(...(press as [number, number, number]));

    const newtons = new Card(33, 15, 3, (c, w, h, state) => { sheet(c, w, h, C.blueAccent, C.bluePaper, 1); text(c, `${state} N`, w / 2, h / 2 + 3.6, 10, { mono: true, weight: 500, color: "#10284a", align: "center" }); }, { glow: 0.6, side: C.blueShadow });
    scene.add(newtons.group);

    const report = new Card(92, 66, 4, (c, w, h, state) => {
      const [factor, bends, done] = state.split("|");
      sheet(c, w, h, C.blueRaised, C.blueInk);
      heading(c, w, "01", "Force test", "", C.blueInk, C.blueRaised);
      text(c, "Holds", 8, 27, 6.4, { color: C.blueInkSoft, weight: 500 });
      if (factor) text(c, `${factor}×`, 8, 41, 14, { mono: true, weight: 500, color: C.blueInk });
      text(c, "Bends", 56, 27, 6.4, { color: C.blueInkSoft, weight: 500 });
      if (bends) text(c, `${bends} mm`, 56, 40, 7, { mono: true, color: C.blueInk });
      const k = Number(done);
      if (k > 0) {
        c.fillStyle = C.blueOk; c.fillRect(1.1, 49, (w - 2.2) * k, h - 50.1);
        c.save(); c.beginPath(); c.rect(1.1, 49, (w - 2.2) * k, h); c.clip();
        icon(c, "circleCheck", 8, 52.6, 9, "#10284a", 2.6);
        text(c, loads.at(-1)!.word, 20.5, 59.6, 7.6, { weight: 650, color: "#10284a" });
        c.restore();
      }
    }, { glow: 0.6, side: C.blueShadow });
    const place = mount(report.group, path.still(5, 24.5), -0.55, 0.45, 84, 12, 3);
    scene.add(place);

    updates.push((t) => {
      const on = t > 21.95 && t < 27.4;
      // Each step swings into place, and letting go swings back.
      let load = 0;
      AT.forEach((at) => { load += spring(t - at, 2.4, 5) / 3; });
      load *= 1 - spring(t - 26.55, 5, 6);
      bent.set(clamp(load, -0.3, 1.4), EXAGGERATION, 100 * inOut(seg(t, 22.25, 22.8)) * (1 - inOut(seg(t, 26.75, 27.15))) - 2);

      arrow.visible = on && t > 22.5 && t < 26.9;
      newtons.group.visible = on && t >= 23 && t < 26.9;
      if (arrow.visible) {
        const come = outCubic(seg(t, 22.5, 23)), leave = inCubic(seg(t, 26.5, 26.85));
        const step = AT.reduce((n, at) => n + outBack(seg(t, at, at + 0.2)), 0);
        const tip = bent.point(load, EXAGGERATION).add(ORIGIN).addScaledVector(direction, -1 - 120 * (1 - come) - 190 * leave);
        const length = 30 + 13 * step;
        set(tip, direction, length);
        const tail = tip.clone().addScaledVector(direction, -length - 11);
        newtons.group.position.copy(tail).add(new Vector3(0, 0, 7));
        face(newtons.group, -24);
        newtons.mesh.castShadow = false;
        newtons.set(String(loads[Math.min(2, AT.filter((at) => t >= at).length - 1)]?.newtons ?? 0));
      }

      report.group.visible = on;
      if (on) {
        report.group.position.y = -150 * (1 - spring(t - 22.35, 1.8, 7.5)) - 190 * inCubic(seg(t, 26.95, 27.3));
        // Numbers of the tests that were run; in between they count.
        const n = AT.filter((at) => t >= at).length;
        let factor = "", bends = "";
        if (n > 0) {
          const k = Math.round(outCubic(seg(t, AT[n - 1], AT[n - 1] + 0.35)) * 12) / 12, before = loads[n - 2], now = loads[n - 1];
          factor = lerp(before?.factor ?? now.factor * 1.6, now.factor, k).toFixed(1);
          bends = lerp(before?.bends ?? 0, now.bends, k).toFixed(2);
        }
        report.set(`${factor}|${bends}|${Math.round(outCubic(seg(t, 25.5, 25.8)) * 20) / 20}`);
      }
    });
  }

  // -- 28: printed in layers --------------------------------------------------

  function printScene(): void {
    const N = 15, TOP = 74.2, BED = 4, START = 28.4, END = 30.55;
    const layers = Array.from({ length: N }, (_, i) => new Layer(finished, C.red, (i * TOP) / N, ((i + 1) * TOP) / N + (i === N - 1 ? 1 : 0)));
    const part = new Group();
    part.position.set(ORIGIN.x, ORIGIN.y, 0);
    part.add(...layers);
    const outline = edgesOf(finished, ink);
    part.add(outline);
    scene.add(part);

    const bed = new Card(150, 150, BED, (c, w, h) => {
      c.fillStyle = C.blue; c.fillRect(0, 0, w, h);
      c.strokeStyle = "rgba(255,255,255,.22)"; c.lineWidth = 0.4;
      for (let i = 10; i < w; i += 10) { c.beginPath(); c.moveTo(i, 0); c.lineTo(i, h); c.moveTo(0, i); c.lineTo(w, i); c.stroke(); }
      c.strokeStyle = C.ink; c.lineWidth = 2; c.strokeRect(0, 0, w, h);
    }, { glow: 0.2 });
    scene.add(bed.group);

    const head = new Group();
    const solid = (g: BufferGeometry, color: string) => new Solid(g, plastic(color), ink);
    const nozzle = solid(new CylinderGeometry(5, 1, 9, 6).rotateX(Math.PI / 2).translate(0, 0, 4.5), "#c9a24a");
    const block = solid(new BoxGeometry(20, 16, 10).translate(0, 0, 14), "#c8c4b8");
    const body = solid(new BoxGeometry(34, 26, 30).translate(0, -2, 34), C.raised);
    const fan = new Mesh(new CylinderGeometry(9.5, 9.5, 2, 48).translate(0, -16, 34), new MeshLambertMaterial({ color: C.red, emissive: C.red, emissiveIntensity: 0.2 }));
    const rail = solid(new BoxGeometry(420, 9, 9).translate(0, 16, 38), "#2b2d31");
    head.add(nozzle, block, body, fan);
    scene.add(head, rail);

    const panel = new Card(96, 58, 4, (c, w, h, state) => {
      const pressed = state === "1";
      sheet(c, w, h);
      heading(c, w, "07", "Export", "v4");
      for (const [i, label] of ["STL", "3MF"].entries()) {
        const x = 6 + i * 43.5;
        c.fillStyle = C.ink; c.fillRect(x + 1.4, 17.4, 40, 15);
        c.fillStyle = C.raised; c.fillRect(x, 16, 40, 15);
        c.strokeStyle = C.ink; c.lineWidth = 1; c.strokeRect(x, 16, 40, 15);
        icon(c, "download", x + 5, 19.3, 8.4);
        text(c, label, x + 17, 26.4, 8.4, { weight: 650 });
      }
      const o = pressed ? 1.2 : 0;
      c.fillStyle = C.ink; c.fillRect(7.4, 38.4, 83.5, 14.5);
      c.fillStyle = pressed ? "#b32f1c" : C.red; c.fillRect(6 + o, 37 + o, 83.5, 14.5);
      c.strokeStyle = C.ink; c.strokeRect(6 + o, 37 + o, 83.5, 14.5);
      icon(c, "external", 17 + o, 40.3 + o, 8, "#ffffff");
      text(c, "Open in slicer", 29 + o, 47 + o, 7.8, { weight: 600, color: "#ffffff" });
    });
    const place = mount(panel.group, path.still(6, 29.5), -0.48, 0.46, 84, 14, 3);
    scene.add(place);

    updates.push((t) => {
      part.visible = t > 27.3 && t < 31.45;
      bed.group.visible = t > 27.9 && t < 31.25;
      const plate = outBack(seg(t, 27.92, 28.2), 1.4) * (1 - inCubic(seg(t, 30.85, 31.1)));
      bed.group.position.z = -BED / 2 - 1 + (BED + 1) * plate;
      bed.group.scale.setScalar(clamp(plate, 0.01, 1.1));

      const z = BED;
      const busy = t > 28.05 && t < 31.1;
      head.visible = rail.visible = busy;
      if (t < 28.2) {
        // Cut into layers, which leave from the top.
        outline.visible = false;
        layers.forEach((layer, i) => {
          const apart = outCubic(seg(t, 27.3, 27.5)) * i * 3.2;
          const go = inCubic(seg(t, 27.4 + (N - 1 - i) * 0.012, 27.88 + (N - 1 - i) * 0.012));
          layer.visible = go < 1;
          layer.set(apart + 420 * go);
        });
      } else {
        const progress = seg(t, START, END) * N, current = Math.min(N - 1, Math.floor(progress)), share = progress - current;
        const lift = 520 * inCubic(seg(t, 30.8, 31.25)) + 5 * Math.sin(Math.PI * seg(t, 30.62, 30.8));
        const back = current % 2 === 1;
        const x = back ? lerp(46, -46, share) : lerp(-46, 46, share);
        layers.forEach((layer, i) => {
          layer.visible = progress > 0 && i <= current;
          layer.set(z + lift, i < current || t >= END ? 1e5 : x, i === current && back && t < END);
        });
        outline.visible = t >= END;
        outline.position.z = z + lift;
        const done = inCubic(seg(t, 30.55, 30.92)), come = outCubic(seg(t, 28.05, 28.4));
        const height = z + ((Math.min(current, N - 1) + 1) * TOP) / N;
        // Within a layer the nozzle also runs back and forth over the depth of the part.
        const y = 13 * Math.sin(t * 8.2) * (1 - done);
        head.position.set(t < START ? -46 : x, y, height + 0.4 + 170 * (1 - come) + 260 * done);
        rail.position.set(0, y, head.position.z);
      }

      panel.group.visible = t > 27.8 && t < 31.2;
      if (panel.group.visible) {
        panel.group.position.y = -150 * (1 - spring(t - 27.85, 1.9, 9)) - 190 * inCubic(seg(t, 30.6, 30.95));
        panel.set(t > 28.3 && t < 28.55 ? "1" : "0");
      }
    });
  }

  // -- 32: nothing to set up, and the logo ------------------------------------

  function setupScene(): void {
    const { size, gap, count, ball: R, dt, hit } = data.cards;
    const CHORES = ["Install OpenSCAD", "Set the PATH", "Find libraries", "Add fonts", "Create account"];
    const offset = new Vector3((-gap * (count - 1)) / 2, -34, 0);
    const [thick, wide, high] = size;
    const cards = CHORES.map((chore, i) => {
      const draw = (c: Ctx, w: number, h: number) => {
        sheet(c, w, h, [C.raised, C.yellow, C.raised, C.blue, C.raised][i], C.ink, 1.3);
        const color = i === 3 ? "#ffffff" : C.ink;
        c.strokeStyle = color; c.lineWidth = 1.5; c.strokeRect(8, 9, 12, 12);
        chore.split(" ").forEach((word, k) => text(c, word, 8, 44 + k * 14, word.length > 8 ? 12 : 13.5, { weight: 620, color }));
      };
      const card = new Card(wide, high, thick, draw, { back: draw });
      // Its front looks along +X.
      face(card.group, 0);
      const holder = new Group();
      holder.add(card.group);
      scene.add(holder);
      return holder;
    });

    const word = new Word(data.letters, "Zero setup", onPaper);
    const wordView = path.still(7, 33.8);
    standWord(word, wordView, -0.7, 0.12, 0.62, 4);
    // The second line comes up where the cards have been.
    const second = new Word(data.letters, "Open source.", onPaper);
    standWord(second, wordView, -0.7, -0.62, 0.72, 4);
    scene.add(word.group, second.group);
    updates.push((t) => { word.rise(t, 32.5, 34.55); second.rise(t, 33.2, 34.55); });

    // The logo: ball, cube, prism and quarter disc, lying on the paper.
    const end = path.still(8, 37.5);
    const middle = onPlane(end, -0.625, 0.33), cell = sizeAt(end, middle, 0.28) / 30, H = 5.5 * cell;
    const at = (x: number, y: number) => middle.clone().add(new Vector3((x - 16) * cell, (16 - y) * cell, 0));
    const block = (color: string) => new MeshLambertMaterial({ color, emissive: color, emissiveIntensity: 0.22 });
    const ball = new Mesh(new SphereGeometry(1, 64, 40), block(C.red));
    const square = new Mesh(new BoxGeometry(14 * cell, 14 * cell, H).translate(0, 0, H / 2), block(C.blue));
    const triangle = new Mesh(new ExtrudeGeometry(new Shape([new Vector2(0, 7), new Vector2(-7, -7), new Vector2(7, -7)].map((p) => p.multiplyScalar(cell))), { depth: H, bevelEnabled: false }), block(C.yellow));
    const quarter = new Mesh(new ExtrudeGeometry(quarterDisc(14 * cell), { depth: H, bevelEnabled: false, curveSegments: 40 }).translate(-7 * cell, -7 * cell, 0), block(C.ink));
    for (const m of [ball, square, triangle, quarter]) { m.castShadow = m.receiveShadow = true; scene.add(m); }
    // Their places are drawn first, like on a drawing board.
    const marks = new Card(34 * cell, 34 * cell, 0.1, (c, w, _h, state) => {
      const k = Number(state || 0), u = w / 34;
      if (k <= 0) return;
      c.strokeStyle = C.inkFaint; c.lineWidth = 0.9;
      const trace = (length: number, draw: () => void) => { c.setLineDash([length * u * k, 9999]); c.beginPath(); draw(); c.stroke(); };
      const X = (v: number) => (v + 1) * u;
      trace(44, () => c.arc(X(8), X(8), 7 * u, 0, 7));
      trace(56, () => c.rect(X(17), X(1), 14 * u, 14 * u));
      trace(46, () => { c.moveTo(X(8), X(17)); c.lineTo(X(15), X(31)); c.lineTo(X(1), X(31)); c.closePath(); });
      trace(51, () => { c.moveTo(X(17), X(31)); c.lineTo(X(17), X(17 + 14)); c.arc(X(31), X(31), 14 * u, Math.PI, Math.PI * 1.5); c.lineTo(X(31), X(31)); c.closePath(); });
      c.setLineDash([]);
      c.lineWidth = 0.5;
      for (const v of [0, 16, 32]) for (const [a, b] of [[-1, -1 + 34 * k]]) { c.beginPath(); c.moveTo(X(a), X(v)); c.lineTo(X(b), X(v)); c.moveTo(X(v), X(a)); c.lineTo(X(v), X(b)); c.stroke(); }
    }, { glow: 0.3 });
    (marks.mesh.material as MeshLambertMaterial[]).forEach((m, i) => { m.visible = i === 4; m.transparent = true; m.depthWrite = false; });
    marks.mesh.castShadow = false;
    marks.group.position.copy(middle).setZ(0.25);
    scene.add(marks.group);
    updates.push((t) => {
      marks.group.visible = t > 34.4 && t < 36.6;
      marks.set(String(Math.round(inOut(seg(t, 34.5, 35.2)) * 60) / 60));
      for (const m of marks.mesh.material as MeshLambertMaterial[]) m.opacity = 1 - seg(t, 36, 36.5);
    });
    const homes = { ball: at(8, 8), square: at(24, 8), triangle: at(8, 24), quarter: at(24, 24) };

    const NAME = "Sketchpad 3D MCP";
    const name = new Word(data.letters, NAME, onPaper, 0.2, { from: NAME.indexOf("MCP"), style: { front: C.red, side: C.ink } });
    name.group.position.copy(onPlane(end, -0.41, 0.25));
    fitWord(name, end, 0.79);
    name.group.position.z = 0.2 * name.group.scale.x;
    scene.add(name.group);
    updates.push((t) => name.slam(t, 35.92, 7));

    const COMMAND = "npx sketchpad-3d-model-mcp";
    const across = (y: number) => { const a = onPlane(end, -0.785, y), b = onPlane(end, 0.785, y); return { width: b.x - a.x, middle: a.lerp(b, 0.5) }; };
    const command = new Card(across(-0.2).width, 46, 9, (c, w, h, state) => {
      const [n, cursor] = state.split("|").map(Number);
      sheet(c, w, h, C.ink, C.ink, 1);
      text(c, "$", 20, h / 2 + 7, 19.5, { mono: true, color: C.yellow });
      const x = 42 + text(c, COMMAND.slice(0, n), 42, h / 2 + 7, 19.5, { mono: true, color: C.paper });
      if (cursor) { c.fillStyle = C.red; c.fillRect(x + 2, h / 2 - 11, 10.5, 22); }
    }, { side: C.red, glow: 0.5 });
    const site = new Card(across(-0.2).width, 36, 9, (c, w, h) => {
      sheet(c, w, h, C.raised, C.ink, 1.3);
      icon(c, "external", 18.5, h / 2 - 7, 14, C.red, 2.6);
      text(c, "khromov.github.io/sketchpad-3d-model-mcp", 42, h / 2 + 5, 14.4, { mono: true });
    });
    scene.add(command.group, site.group);

    const p = { position: new Vector3(), quaternion: new Quaternion() };
    const rest = new Vector3();
    /** An arc from a to b that is `up` mm high in the middle. */
    const leap = (out: Vector3, a: Vector3, b: Vector3, k: number, up: number) => { out.lerpVectors(a, b, k); out.z += 4 * up * k * (1 - k); };

    updates.push((t) => {
      const time = hit + (t < 32 ? t - 32 : (t - 32) * 0.82);
      cards.forEach((card, i) => {
        card.visible = t > 31.38 && t < 33.5;
        if (!card.visible) return;
        simulated(data.cards.cards[i], dt, Math.max(0, time) + dt, p);
        const up = spring(t - 31.38 - i * 0.04, 2, 9), down = inCubic(seg(t, 32.98 + i * 0.03, 33.3 + i * 0.03));
        card.position.copy(p.position).add(offset);
        card.position.z -= 110 * (1 - up) + 40 * down;
        card.quaternion.copy(p.quaternion);
      });

      // The ball knocks them over, becomes the full stop, and then the logo's circle.
      ball.visible = t > 31.4;
      if (ball.visible) {
        simulated(data.cards.ballPath, dt, Math.max(0, time) + dt, p);
        ball.position.copy(p.position).add(offset);
        ball.quaternion.copy(p.quaternion);
        let r = R;
        const s = word.group.scale.x;
        const stop = new Vector3(word.width + 0.17, 0.43, -0.1).multiplyScalar(s).applyQuaternion(word.group.quaternion).add(word.group.position);
        const one = seg(t, 32.85, 33.3);
        if (one > 0) { rest.copy(ball.position); leap(ball.position, rest, stop, inOut(one), 90); r = lerp(R, 0.13 * s, inOut(one)); }
        const two = seg(t, 34.45, 35);
        if (two > 0) {
          rest.copy(ball.position);
          const big = 7 * cell;
          leap(ball.position, rest, homes.ball.clone().setZ(big), inOut(two), 120);
          r = lerp(0.13 * s, big, inOut(two));
        }
        const squash = t > 35 ? 0.16 * Math.exp(-9 * (t - 35)) * Math.cos(24 * (t - 35)) : 0;
        ball.scale.set(r * (1 + squash * 0.5), r * (1 + squash * 0.5), r * (1 - squash));
        if (two >= 1) { ball.quaternion.identity(); ball.position.z = r * (1 - squash); }
      }

      const fall = (m: Mesh, home: Vector3, lands: number, spin: number) => {
        m.visible = t > lands - 0.42;
        const k = seg(t, lands - 0.42, lands);
        m.position.copy(home).setZ(360 * (1 - inQuad(k)) + 6 * Math.abs(thump(t - lands, 4, 12)));
        m.rotation.set(spin * 0.5 * (1 - k), spin * 0.4 * (1 - k), spin * (1 - k));
      };
      fall(square, homes.square, 35.485, 1.6);
      fall(triangle, homes.triangle, 35.485, -1.4);
      fall(quarter, homes.quarter, 36, 1.8);

      for (const { card, y, at } of [{ card: command, y: -0.2, at: 36.25 }, { card: site, y: -0.555, at: 36.75 }]) {
        card.group.visible = t > at;
        const k = spring(t - at, 2, 8);
        card.group.position.copy(across(y).middle).setZ(4.5 + 10 * Math.max(0, 1 - k));
        card.group.rotation.x = -Math.PI * 0.55 * (1 - k);
        card.group.scale.setScalar(clamp(0.3 + 0.7 * k, 0, 1.1));
      }
      command.set(`${Math.round(COMMAND.length * seg(t, 36.5, 37.4))}|${t < 37.5 || Math.floor(t * 2) % 2 === 0 ? 1 : 0}`);
    });
  }

  /** The quarter of a disc whose centre is its lower right corner, as in the logo. */
  function quarterDisc(r: number): Shape {
    const s = new Shape();
    s.moveTo(0, 0).lineTo(r, 0).lineTo(r, r).absarc(r, 0, r, Math.PI / 2, Math.PI, false);
    return s;
  }

  // -- The viewer's mode switch, in front of the camera -----------------------

  function modeSwitch(): void {
    const MODES = [["box", "Model"], ["hand", "Try it"], ["weight", "Stress"]] as const;
    const W = [38, 37, 40], H = 13, DEPTH = 420;
    const bar = new Group();
    let x = -W.reduce((a, b) => a + b) / 2;
    const keys = MODES.map(([symbol, label], i) => {
      const make = (on: boolean, dark: boolean) => (c: Ctx, w: number, h: number) => {
        const paper = dark ? C.blueRaised : C.raised, inkColor = dark ? C.blueInk : C.ink;
        sheet(c, w, h, on ? inkColor : paper, inkColor, 0.45);
        const color = on ? paper : inkColor;
        icon(c, symbol, 5, 3.5, 6, color, 2.3);
        text(c, label.toUpperCase(), 13.6, 8.45, 5.1, { weight: 640, spacing: 0.35, color });
      };
      const card = new Card(W[i], H, 1.6, (c, w, h, state) => make(state[0] === "1", state[1] === "1")(c, w, h), { glow: 1 });
      card.mesh.castShadow = card.mesh.receiveShadow = false;
      for (const m of card.mesh.material as MeshLambertMaterial[]) { m.depthTest = true; m.color.multiplyScalar(0); }
      card.group.position.x = x + W[i] / 2;
      x += W[i];
      bar.add(card.group);
      return card;
    });
    const shadow = new Mesh(new PlaneGeometry(W.reduce((a, b) => a + b), H), new MeshBasicMaterial({ color: C.ink, side: DoubleSide }));
    shadow.position.set(1.3, -1.3, -1.5);
    bar.add(shadow);
    camera.add(bar);
    const PRESS: [number, number][] = [[17.2, 1], [21.25, 2]];
    updates.push((t) => {
      bar.visible = t > 11.9 && t < 27.6;
      if (!bar.visible) return;
      const top = DEPTH * Math.tan((camera.fov * Math.PI) / 360);
      const come = spring(t - 12, 1.7, 7), go = inCubic(seg(t, 27.1, 27.45));
      bar.position.set(0, top - 15 + 34 * (1 - come) + 34 * go, -DEPTH);
      bar.rotation.x = 0.9 * (1 - come);
      const mode = PRESS.reduce((m, [at, i]) => (t >= at ? i : m), 0);
      const dark = floor.darkness > 0.5;
      (shadow.material as MeshBasicMaterial).color.set(dark ? C.blueShadow : C.ink);
      keys.forEach((key, i) => {
        const at = PRESS.find(([, k]) => k === i)?.[0] ?? -9;
        // A key that is pressed turns over once.
        const turn = inOut(seg(t, at, at + 0.3));
        key.group.rotation.x = -Math.PI * 2 * turn * (turn < 1 ? 1 : 0);
        key.group.position.z = 5 * Math.sin(Math.PI * turn);
        key.set(`${mode === i ? 1 : 0}${dark ? 1 : 0}`);
      });
    });
  }

  // ---------------------------------------------------------------------------

  const shake = new Vector3(), middle = new Vector2();
  return {
    camera,
    update(t: number): { dark: number } {
      shake.set(0, 0, 0);
      for (const [at, size] of KNOCKS) {
        const k = size * thump(t - at, 6, 11);
        shake.x += k * 0.25 * (hash(at) - 0.5);
        shake.z -= k * 0.9;
      }
      const pose = path.update(t, shake);
      middle.set(pose.target.x, pose.target.y);
      film.focus.center.set(pose.target.x, pose.target.y, 20);
      film.focus.radius = 430;
      floor.update(t, middle);
      for (const update of updates) update(t);
      return { dark: floor.darkness };
    },
  };
}
