/** Placing things so that they show up at a certain spot of a certain shot. */

import { Group, MathUtils, Matrix4, Vector3, type Object3D, type PerspectiveCamera } from "three";
import { azimuthOf, onPlane } from "./camera.js";
import type { Word } from "./type.js";

/** Upright, with its front (+Z) toward an azimuth and its Y axis up, leaning back by `pitch`. */
export function face(object: Object3D, azimuth: number, pitch = 0): void {
  const a = MathUtils.degToRad(azimuth);
  const n = new Vector3(Math.cos(a), Math.sin(a), 0), up = new Vector3(0, 0, 1);
  object.quaternion.setFromRotationMatrix(new Matrix4().makeBasis(new Vector3().crossVectors(up, n), up, n));
  if (pitch) object.rotateX(-MathUtils.degToRad(pitch));
}

/** Stands a word on the floor, as large as fits: its lower left corner at x, y of the picture and its end at `right`. */
export function standWord(word: Word, camera: PerspectiveCamera, x: number, y: number, right: number, yaw = 0): void {
  const at = onPlane(camera, x, y);
  word.group.position.copy(at);
  face(word.group, azimuthOf(camera, at) + yaw);
  fitWord(word, camera, right);
}

/** Scales a word that is in place, so that it ends at `right` in the picture. */
export function fitWord(word: Word, camera: PerspectiveCamera, right: number): void {
  let low = 1, high = 200;
  for (let i = 0; i < 24; i++) {
    const size = (low + high) / 2;
    const end = new Vector3(word.width * size, 0, 0).applyQuaternion(word.group.quaternion).add(word.group.position).project(camera);
    if (end.x < right) low = size; else high = size;
  }
  word.group.scale.setScalar(low);
}

/** A stage for an object: the group stays in place while the object inside it moves. */
export function mount(object: Object3D, camera: PerspectiveCamera, x: number, y: number, z: number, yaw = 0, pitch = 0): Group {
  const place = new Group();
  place.position.copy(onPlane(camera, x, y, z));
  face(place, azimuthOf(camera, place.position) + yaw, pitch);
  place.add(object);
  return place;
}
