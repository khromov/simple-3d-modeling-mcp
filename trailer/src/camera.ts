import { MathUtils, PerspectiveCamera, Vector3 } from "three";
import { inOut, lerp, seg } from "./ease.js";

export interface Shot {
  /** When the camera starts and finishes moving here from the shot before. */
  from: number;
  to: number;
  target: [number, number, number];
  /** Degrees: from +X seen from above, and above the floor. */
  az: number;
  el: number;
  dist: number;
  fov?: number;
  /** Slow movement while the shot lasts, per second, so that nothing ever stands still. */
  drift?: { az?: number; el?: number; dist?: number };
}

interface Pose { target: Vector3; az: number; el: number; dist: number; fov: number }

const poseOf = (s: Shot, t: number): Pose => {
  const dt = t - s.to;
  return {
    target: new Vector3(...s.target),
    az: s.az + (s.drift?.az ?? 0) * dt,
    el: s.el + (s.drift?.el ?? 0) * dt,
    dist: s.dist * Math.exp((s.drift?.dist ?? 0) * dt),
    fov: s.fov ?? 26,
  };
};

function apply(camera: PerspectiveCamera, p: Pose, shake = new Vector3()): void {
  const az = MathUtils.degToRad(p.az), el = MathUtils.degToRad(p.el);
  camera.position.set(Math.cos(az) * Math.cos(el), Math.sin(az) * Math.cos(el), Math.sin(el)).multiplyScalar(p.dist).add(p.target);
  camera.up.set(0, 0, 1);
  camera.lookAt(p.target);
  camera.position.add(shake);
  if (camera.fov !== p.fov) camera.fov = p.fov;
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld(true);
}

export class CameraPath {
  readonly camera = new PerspectiveCamera(26, 16 / 9, 20, 6000);
  constructor(readonly shots: Shot[]) {}

  update(t: number, shake: Vector3): Pose {
    let pose = poseOf(this.shots[0], t);
    for (const shot of this.shots.slice(1)) {
      if (t <= shot.from) break;
      const next = poseOf(shot, t), k = inOut(seg(t, shot.from, shot.to));
      pose = {
        target: pose.target.clone().lerp(next.target, k),
        az: lerp(pose.az, next.az, k), el: lerp(pose.el, next.el, k), dist: lerp(pose.dist, next.dist, k), fov: lerp(pose.fov, next.fov, k),
      };
    }
    apply(this.camera, pose, shake);
    return pose;
  }

  /** The camera as it is in one shot, for placing things in the picture. */
  still(index: number, at = this.shots[index].to): PerspectiveCamera {
    const camera = new PerspectiveCamera(26, 16 / 9, 20, 6000);
    apply(camera, poseOf(this.shots[index], at));
    return camera;
  }
}

/** The point at a height above the floor that shows up at x, y (-1 to 1) in the picture. */
export function onPlane(camera: PerspectiveCamera, x: number, y: number, z = 0): Vector3 {
  const p = new Vector3(x, y, 0.5).unproject(camera).sub(camera.position);
  return camera.position.clone().addScaledVector(p, (z - camera.position.z) / p.z);
}

/** mm at a point of the scene for a share of the picture's height. */
export function sizeAt(camera: PerspectiveCamera, at: Vector3, share: number): number {
  const depth = at.clone().sub(camera.position).dot(camera.getWorldDirection(new Vector3()));
  return share * 2 * depth * Math.tan(MathUtils.degToRad(camera.fov / 2));
}

/** Degrees from +X toward the camera, seen from above. */
export const azimuthOf = (camera: PerspectiveCamera, at: Vector3) =>
  MathUtils.radToDeg(Math.atan2(camera.position.y - at.y, camera.position.x - at.x));
