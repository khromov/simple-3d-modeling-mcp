import type { Camera, Vector3 } from "three";
import type { OrbitControls } from "three/addons/controls/OrbitControls.js";

/**
 * Puts the camera somewhere and keeps it there. With damping on, the controls
 * coast on for a while after a drag, and would carry the camera away again.
 */
export function jumpTo(controls: OrbitControls, camera: Camera, home: { position: Vector3; target: Vector3 }): void {
  const damping = controls.enableDamping;
  controls.enableDamping = false;
  controls.update(); // without damping, this uses up what is left of the last drag
  camera.position.copy(home.position);
  controls.target.copy(home.target);
  controls.update();
  controls.enableDamping = damping;
}
