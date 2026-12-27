/** Draws the everyday objects from the simple shapes in src/physics/objects.ts, with rounded edges and fitting materials. */

import {
  CanvasTexture,
  CylinderGeometry,
  Group,
  LatheGeometry,
  Mesh,
  MeshPhysicalMaterial,
  MeshStandardMaterial,
  SRGBColorSpace,
  TorusGeometry,
  Vector2,
  type BufferGeometry,
  type Material,
} from "three";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import { EVERYDAY_OBJECTS, type ObjectKind, type ObjectPart } from "../../../src/physics/objects.js";

const SEGMENTS = 64;

/** Outline of a turned shape with small rounded edges, from the inner bottom to the inner top, around Z. */
function turned(inner: number, outer: number, height: number): BufferGeometry {
  const r = Math.min(1.4, height / 4, (outer - inner) / 2.01);
  const corner = (x: number, y: number, from: number): Vector2[] =>
    [0, 1, 2, 3, 4].map((i) => {
      const a = from + (i / 4) * (Math.PI / 2);
      return new Vector2(x + r * Math.cos(a), y + r * Math.sin(a));
    });
  const h = height / 2;
  const outside = [...corner(outer - r, -h + r, -Math.PI / 2), ...corner(outer - r, h - r, 0)];
  const points =
    inner > 0
      ? [...outside, ...corner(inner + r, h - r, Math.PI / 2), ...corner(inner + r, -h + r, Math.PI), outside[0].clone()]
      : [new Vector2(0, -h), ...outside, new Vector2(0, h)];
  return new LatheGeometry(points, SEGMENTS).rotateX(Math.PI / 2);
}

function partGeometry(part: ObjectPart): BufferGeometry {
  switch (part.shape) {
    case "box": {
      const [w, d, h] = part.size;
      return new RoundedBoxGeometry(w, d, h, 3, Math.min(w, d, h) * (h > 6 && h < 12 ? 0.42 : 0.3));
    }
    case "cylinder":
      return turned(0, part.radius, part.height);
    case "tube":
      return turned(part.inner, part.outer, part.height);
    case "handle":
      // A half ring from -90° to 90° in the XY plane, stood up into XZ.
      return new TorusGeometry(part.radius, part.thickness / 2, 16, 32, Math.PI).rotateZ(-Math.PI / 2).rotateX(Math.PI / 2);
  }
}

function partMaterial(kind: ObjectKind, part: ObjectPart): Material {
  const color = part.color;
  switch (kind) {
    case "phone":
      return part.decoration
        ? new MeshPhysicalMaterial({ color, roughness: 0.12, clearcoat: 1, clearcoatRoughness: 0.03 })
        : new MeshStandardMaterial({ color, roughness: 0.35, metalness: 0.7 });
    case "mug":
      return new MeshPhysicalMaterial({ color, roughness: 0.35, clearcoat: 0.8, clearcoatRoughness: 0.12 });
    case "book":
      return new MeshStandardMaterial({ color, roughness: 0.85 });
    case "weight":
      return new MeshStandardMaterial({ color, roughness: 0.5, metalness: 0.3 });
  }
}

/** "1 KG" cast into the side of the weight. */
function weightLabel(radius: number): Mesh {
  const canvas = document.createElement("canvas");
  canvas.width = 512;
  canvas.height = 256;
  const c = canvas.getContext("2d");
  if (c) {
    c.fillStyle = "#d9d4c6";
    c.font = '700 150px "Jost Variable", Futura, sans-serif';
    c.textAlign = "center";
    c.textBaseline = "middle";
    c.fillText("1 KG", 256, 136);
  }
  const map = new CanvasTexture(canvas);
  map.colorSpace = SRGBColorSpace;
  map.anisotropy = 4;
  const arc = 1.7;
  // Centred on -Y, the side that faces the viewer.
  const geometry = new CylinderGeometry(radius + 0.15, radius + 0.15, (radius * arc) / 2, 32, 1, true, -arc / 2, arc).rotateX(Math.PI / 2);
  const mesh = new Mesh(geometry, new MeshStandardMaterial({ map, transparent: true, roughness: 0.6, metalness: 0.2, polygonOffset: true, polygonOffsetFactor: -1 }));
  mesh.position.z = 35;
  return mesh;
}

/** One prototype per kind; copies share its geometry and materials. */
export class ObjectMeshes {
  readonly #prototypes = new Map<ObjectKind, Group>();

  create(kind: ObjectKind): Group {
    let prototype = this.#prototypes.get(kind);
    if (!prototype) {
      prototype = new Group();
      for (const part of EVERYDAY_OBJECTS[kind].parts) {
        const mesh = new Mesh(partGeometry(part), partMaterial(kind, part));
        mesh.position.set(...part.at);
        mesh.castShadow = mesh.receiveShadow = true;
        prototype.add(mesh);
      }
      if (kind === "weight") prototype.add(weightLabel(24.5));
      this.#prototypes.set(kind, prototype);
    }
    return prototype.clone();
  }

  dispose(): void {
    for (const prototype of this.#prototypes.values()) {
      prototype.traverse((o) => {
        if (!(o instanceof Mesh)) return;
        o.geometry.dispose();
        const material = o.material as MeshStandardMaterial;
        material.map?.dispose();
        material.dispose();
      });
    }
    this.#prototypes.clear();
  }
}
