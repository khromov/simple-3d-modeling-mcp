/**
 * Everyday things to put next to a model. Sizes and masses are typical values
 * for the kind of object, not measurements of a particular product; friction
 * coefficients are ballpark figures for dry contact with wood.
 *
 * Every object stands on z = 0, centred on x = y = 0, in the pose people put it down.
 */

import type { Vec3 } from "../lab/types.js";

export type ObjectKind = "phone" | "mug" | "book" | "weight";

/** A simple shape to draw and collide. Cylinders and tubes stand upright; `at` is always the centre. */
export type ObjectPart = {
  at: Vec3;
  color: string;
  /** Drawn, but too thin to matter for collisions. */
  decoration?: boolean;
} & (
  | { shape: "box"; size: Vec3 }
  | { shape: "cylinder"; radius: number; height: number }
  /** Open at both ends. */
  | { shape: "tube"; outer: number; inner: number; height: number }
  /** Half a ring in the XZ plane, bulging toward +X from `at` (the middle of its straight side). */
  | { shape: "handle"; radius: number; thickness: number }
);

export interface EverydayObject {
  kind: ObjectKind;
  name: string;
  /** kg */
  mass: number;
  frictionOnWood: number;
  restitution: number;
  size: Vec3;
  parts: ObjectPart[];
}

export const EVERYDAY_OBJECTS: Record<ObjectKind, EverydayObject> = {
  phone: {
    kind: "phone",
    name: "Phone",
    mass: 0.185,
    frictionOnWood: 0.3,
    restitution: 0.2,
    size: [72, 148, 8],
    parts: [
      { shape: "box", size: [72, 148, 8], at: [0, 0, 4], color: "#2b2d31" },
      { shape: "box", size: [67, 143, 0.3], at: [0, 0, 8.1], color: "#0d1117", decoration: true },
    ],
  },
  mug: {
    kind: "mug",
    name: "Mug",
    mass: 0.34,
    frictionOnWood: 0.4,
    restitution: 0.15,
    size: [110, 82, 96],
    parts: [
      { shape: "cylinder", radius: 41, height: 6, at: [0, 0, 3], color: "#e9e4d8" },
      { shape: "tube", outer: 41, inner: 36.5, height: 90, at: [0, 0, 51], color: "#e9e4d8" },
      { shape: "handle", radius: 24, thickness: 9, at: [40.5, 0, 50], color: "#e9e4d8" },
    ],
  },
  book: {
    kind: "book",
    name: "Book",
    mass: 0.48,
    frictionOnWood: 0.35,
    restitution: 0.05,
    size: [140, 210, 28],
    parts: [
      { shape: "box", size: [140, 210, 3], at: [0, 0, 1.5], color: "#8c2f22" },
      { shape: "box", size: [135, 204, 22], at: [1, 0, 14], color: "#f1ead8" },
      { shape: "box", size: [3, 210, 22], at: [-68.5, 0, 14], color: "#8c2f22" },
      { shape: "box", size: [140, 210, 3], at: [0, 0, 26.5], color: "#8c2f22" },
    ],
  },
  // 139 cm³ of cast iron.
  weight: {
    kind: "weight",
    name: "1 kg weight",
    mass: 1,
    frictionOnWood: 0.35,
    restitution: 0.1,
    size: [49, 49, 85],
    parts: [
      { shape: "cylinder", radius: 24.5, height: 70, at: [0, 0, 35], color: "#4a4d52" },
      { shape: "cylinder", radius: 12, height: 15, at: [0, 0, 77.5], color: "#4a4d52" },
    ],
  },
};
