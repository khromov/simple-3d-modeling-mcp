/**
 * The picture that links to the website show in chats and on social media (og:image): the name, the prompt and
 * what comes of it. One still in the film's world, made by scripts/og.mjs.
 */

import { Group, Quaternion, Scene, Vector2, Vector3 } from "three";
import { azimuthOf, CameraPath, onPlane } from "./camera.js";
import { Card, icon, sheet, text } from "./cards.js";
import type { FilmData } from "./film.js";
import { Floor } from "./floor.js";
import { face, standWord } from "./layout.js";
import { buildPhone } from "./phone.js";
import type { FilmRenderer } from "./render.js";
import { geometryOf, inkLines, plastic, Solid } from "./stand.js";
import { C } from "./theme.js";
import { Word } from "./type.js";

/** A time in the simulated table at which the phone rests in the stand and nothing has pushed it yet. */
const RESTING = 1.8;
/** Degrees the words are turned away from the camera. */
const YAW = 8;

export function createStill(film: FilmRenderer, scene: Scene, data: FilmData) {
  const path = new CameraPath([{ from: -1, to: 0, az: -64, el: 19, dist: 520, target: [-102, -55, 60] }]);
  const { camera } = path;
  const view = path.still(0);
  const floor = new Floor(film.renderer, []);
  scene.add(floor.mesh);
  scene.background = floor.background;

  const pose = (object: Group, frames: (number[] | null)[]) => {
    const [x, y, z, ...q] = frames[Math.round(RESTING / data.table.dt)]!;
    object.position.set(x, y, z);
    object.quaternion.copy(new Quaternion(...(q as [number, number, number, number])));
    scene.add(object);
  };
  pose(new Solid(geometryOf(data.models.v3), plastic(C.yellow), inkLines()), data.table.stand);
  pose(buildPhone(), data.table.phone);

  const onPaper = { front: C.ink, side: C.red };
  const say = (label: string, x: number, y: number, right: number) => {
    const word = new Word(data.letters, label, onPaper);
    standWord(word, view, x, y, right, YAW);
    word.rise(100, 0, 1000);
    scene.add(word.group);
  };
  say("Sketchpad", -0.88, 0.2, 0.22);
  say("3D MCP", -0.88, -0.27, 0.05);

  // The prompt box of the film's first scene, standing in line with the words.
  const W = 282, H = 58;
  const prompt = new Card(W, H, 9, (c, w, h) => {
    sheet(c, w, h, C.raised, C.ink, 1.3);
    text(c, "Make me a phone stand", 16, h / 2 + 6.4, 19, { weight: 560 });
  }, { glow: 0.85 });
  const send = new Card(36, 36, 9, (c, w, h) => { sheet(c, w, h, C.red, C.ink, 1.3); icon(c, "arrowUp", 8, 8, 20, "#ffffff", 2.8); }, { glow: 0.85 });
  prompt.group.position.set(W / 2, H / 2, 0);
  send.group.position.set(W - 28, H / 2, 6);
  const board = new Group();
  board.add(prompt.group, send.group);
  board.position.copy(onPlane(view, -0.88, -0.8));
  face(board, azimuthOf(view, board.position) + YAW);
  board.scale.setScalar(0.64);
  scene.add(board);

  return {
    camera,
    update(t: number): { dark: number } {
      const { target } = path.update(t, new Vector3());
      film.focus.center.set(target.x, target.y, 20);
      film.focus.radius = 430;
      floor.update(t, new Vector2(target.x, target.y));
      return { dark: 0 };
    },
  };
}
