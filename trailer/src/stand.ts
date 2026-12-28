/** The phone stand: real OpenSCAD meshes, real bending, and the same part cut into printed layers. */

import {
  BufferAttribute, BufferGeometry, Color, DoubleSide, EdgesGeometry, Group, Mesh, MeshLambertMaterial, Plane, Vector3,
} from "three";
import { LineMaterial } from "three/addons/lines/LineMaterial.js";
import { LineSegments2 } from "three/addons/lines/LineSegments2.js";
import { LineSegmentsGeometry } from "three/addons/lines/LineSegmentsGeometry.js";
import { C } from "./theme.js";

export interface Packed { p: number[]; i: number[] }
export interface Models { v1: Packed; v2: Packed; v3: Packed; parts: Packed[]; thicker: Packed[]; slot: Packed[]; stats: { size: number[]; volume: number; triangles: number }[] }
export interface StressHead {
  at: number[]; press: number[]; scale: number; bend: number; vertices: number; triangles: number;
  loads: { newtons: number; factor: number; bends: number; word: string }[];
}

/** From the model's coordinates to the middle of its footprint. */
export const ORIGIN = new Vector3(-40, -42, 0);

export function geometryOf({ p, i }: Packed): BufferGeometry {
  const g = new BufferGeometry();
  g.setAttribute("position", new BufferAttribute(Float32Array.from(p), 3));
  g.setIndex(new BufferAttribute(Uint32Array.from(i), 1));
  const flat = g.toNonIndexed();
  flat.computeVertexNormals();
  return flat;
}

export const inkLines = (color: string = C.ink, width = 2.6, opacity = 1) =>
  new LineMaterial({ color, linewidth: width, transparent: opacity < 1, opacity });

export function edgesOf(geometry: BufferGeometry, material: LineMaterial): LineSegments2 {
  const edges = new EdgesGeometry(geometry, 35);
  const lines = new LineSegments2(new LineSegmentsGeometry().setPositions(edges.getAttribute("position").array as Float32Array), material);
  lines.frustumCulled = false;
  return lines;
}

/** Surface with its ink edges. */
export class Solid extends Group {
  readonly mesh: Mesh;
  readonly lines: LineSegments2;
  constructor(geometry: BufferGeometry, material: MeshLambertMaterial, ink: LineMaterial) {
    super();
    this.mesh = new Mesh(geometry, material);
    this.mesh.castShadow = this.mesh.receiveShadow = true;
    this.lines = edgesOf(geometry, ink);
    this.add(this.mesh, this.lines);
  }
}

export const plastic = (color: string) =>
  new MeshLambertMaterial({ color, emissive: color, emissiveIntensity: 0.12, side: DoubleSide, polygonOffset: true, polygonOffsetFactor: 2, polygonOffsetUnits: 4 });

// -- Printed layers -----------------------------------------------------------

/**
 * One layer of the part: the mesh between two heights. Its cut faces are not
 * geometry: where the inside of the part shows, the shader draws the infill
 * at the height of the cut.
 */
export class Layer extends Group {
  readonly #planes = [new Plane(new Vector3(0, 0, -1), 0), new Plane(new Vector3(0, 0, 1), 0), new Plane(new Vector3(-1, 0, 0), 1e5)];
  readonly #cut = { value: 0 };

  constructor(geometry: BufferGeometry, color: string, readonly z0: number, readonly z1: number) {
    super();
    const material = plastic(color);
    material.clippingPlanes = this.#planes;
    material.clipShadows = true;
    material.onBeforeCompile = (shader) => {
      shader.uniforms.cut = this.#cut;
      shader.vertexShader = shader.vertexShader
        .replace("#include <common>", "#include <common>\nvarying vec3 vWorld;")
        .replace("#include <project_vertex>", "#include <project_vertex>\nvWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;");
      shader.fragmentShader = shader.fragmentShader
        .replace("#include <common>", "#include <common>\nvarying vec3 vWorld;\nuniform float cut;")
        .replace("#include <color_fragment>", `#include <color_fragment>
          bool inside = !gl_FrontFacing;
          vec3 ray = vWorld - cameraPosition;
          vec2 on = cameraPosition.xy + ray.xy * (cut - cameraPosition.z) / ray.z;
          if (inside) {
            vec2 d = vec2(on.x + on.y, on.x - on.y) * 0.7071;
            vec2 w = abs(fract(d / 4.2) - 0.5) * 4.2;
            float fill = 1.0 - smoothstep(0.35, 0.75, min(w.x, w.y));
            diffuseColor.rgb = mix(diffuseColor.rgb * 0.42, min(diffuseColor.rgb * 1.5 + 0.06, 1.0), fill);
          } else {
            float bead = abs(fract(vWorld.z / 1.15) - 0.5) * 2.0;
            diffuseColor.rgb *= 0.86 + 0.18 * smoothstep(0.0, 0.6, bead);
          }`)
        // The cut is level, so it is lit like a floor.
        .replace("#include <normal_fragment_begin>", "#include <normal_fragment_begin>\nif (inside) normal = normalize((viewMatrix * vec4(0.0, 0.0, 1.0, 0.0)).xyz);");
    };
    const mesh = new Mesh(geometry, material);
    mesh.castShadow = mesh.receiveShadow = true;
    this.add(mesh);
  }

  /** `lift` moves the layer up; `x` is how far (world mm) it has been printed, from the left. */
  set(lift: number, x = 1e5, back = false): void {
    this.position.z = lift;
    this.#planes[0].constant = this.z1 + lift;
    this.#planes[1].constant = -(this.z0 + lift);
    this.#planes[2].normal.set(back ? 1 : -1, 0, 0);
    this.#planes[2].constant = back ? -x : x;
    this.#cut.value = this.z1 + lift;
  }
}

// -- Force test ---------------------------------------------------------------

export class BentStand extends Group {
  readonly uniforms = { load: { value: 0 }, bend: { value: 0 }, sweep: { value: 0 } };
  readonly #lines: LineSegments2;
  readonly #rest: Float32Array;
  readonly #move: Float32Array;
  readonly #now: Float32Array;
  readonly #pressed = new Vector3();

  constructor(readonly head: StressHead, buffer: ArrayBuffer, model: BufferGeometry, color: string) {
    super();
    const n = head.vertices;
    const positions = new Float32Array(buffer, 0, n * 3), displacement = new Float32Array(buffer, n * 12, n * 3);
    const usage = new Float32Array(buffer, n * 24, n), indices = new Uint32Array(buffer, n * 28, head.triangles * 3);
    const g = new BufferGeometry();
    g.setAttribute("position", new BufferAttribute(positions, 3));
    g.setAttribute("displacement", new BufferAttribute(displacement, 3));
    g.setAttribute("usage", new BufferAttribute(usage, 1));
    g.setIndex(new BufferAttribute(indices, 1));
    g.computeVertexNormals(); // for the shadow bias; the shading is flat

    const material = plastic("#ffffff");
    material.emissive.set("#000000");
    material.flatShading = true;
    material.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, this.uniforms, { scale: { value: head.scale }, plain: { value: new Color(color) } });
      shader.vertexShader = shader.vertexShader
        .replace("#include <common>", "#include <common>\nattribute vec3 displacement; attribute float usage; uniform float bend; varying float vUsage; varying float vZ;")
        .replace("#include <begin_vertex>", "vec3 transformed = position + displacement * bend; vUsage = usage; vZ = position.z;");
      // The same ramp as src/lab/colors.ts.
      shader.fragmentShader = shader.fragmentShader
        .replace("#include <common>", `#include <common>
          varying float vUsage; varying float vZ; uniform float load, scale, sweep; uniform vec3 plain;
          vec3 srgb(float r, float g, float b) { return pow(vec3(r, g, b) / 255.0, vec3(2.2)); }
          vec3 ramp(float u) {
            float x = clamp(u, 0.0, 1.0) * 4.0;
            vec3 c = mix(srgb(246.0, 234.0, 212.0), srgb(246.0, 196.0, 128.0), clamp(x, 0.0, 1.0));
            c = mix(c, srgb(235.0, 142.0, 62.0), clamp(x - 1.0, 0.0, 1.0));
            c = mix(c, srgb(209.0, 84.0, 34.0), clamp(x - 2.0, 0.0, 1.0));
            return mix(c, srgb(158.0, 38.0, 24.0), clamp(x - 3.0, 0.0, 1.0));
          }`)
        .replace("#include <color_fragment>", `#include <color_fragment>
          float tested = 1.0 - smoothstep(sweep - 1.5, sweep, vZ);
          diffuseColor.rgb = mix(plain, ramp(vUsage * load / scale), tested);
          float band = smoothstep(sweep - 5.0, sweep - 1.5, vZ) * tested;
          diffuseColor.rgb = mix(diffuseColor.rgb, vec3(1.0), band);`);
    };
    const mesh = new Mesh(g, material);
    mesh.castShadow = mesh.receiveShadow = true;

    // The edges bend along: cut into short pieces that take the movement of the nearest vertex.
    const edges = new EdgesGeometry(model, 35).getAttribute("position").array as Float32Array;
    const rest: number[] = [];
    for (let e = 0; e < edges.length; e += 6) {
      const a = edges.slice(e, e + 3), b = edges.slice(e + 3, e + 6);
      const parts = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]) / 7));
      for (let k = 0; k < parts; k++) for (const f of [k / parts, (k + 1) / parts]) for (let c = 0; c < 3; c++) rest.push(a[c] + (b[c] - a[c]) * f);
    }
    this.#rest = Float32Array.from(rest);
    this.#move = new Float32Array(rest.length);
    for (let i = 0; i < rest.length; i += 3) {
      let best = 0, near = Infinity;
      for (let v = 0; v < n; v += 1) {
        const d = (positions[v * 3] - rest[i]) ** 2 + (positions[v * 3 + 1] - rest[i + 1]) ** 2 + (positions[v * 3 + 2] - rest[i + 2]) ** 2;
        if (d < near) { near = d; best = v; if (d < 0.02) break; }
      }
      for (let c = 0; c < 3; c++) this.#move[i + c] = displacement[best * 3 + c];
    }
    let near = Infinity;
    for (let v = 0; v < n; v++) {
      const d = Math.hypot(positions[v * 3] - head.at[0], positions[v * 3 + 1] - head.at[1], positions[v * 3 + 2] - head.at[2]);
      if (d < near) { near = d; this.#pressed.fromArray(displacement, v * 3); }
    }
    this.#now = new Float32Array(rest.length);
    this.#lines = new LineSegments2(new LineSegmentsGeometry().setPositions(this.#rest.slice()), inkLines(C.ink, 2.4));
    this.#lines.frustumCulled = false;
    this.add(mesh, this.#lines);
  }

  /** `load` is a share of the largest load tested; `sweep` is the height up to which the colours show. */
  set(load: number, exaggeration: number, sweep: number): void {
    this.uniforms.load.value = Math.max(0, load);
    this.uniforms.bend.value = load * exaggeration;
    this.uniforms.sweep.value = sweep;
    for (let i = 0; i < this.#now.length; i++) this.#now[i] = this.#rest[i] + this.#move[i] * load * exaggeration;
    const start = this.#lines.geometry.getAttribute("instanceStart") as unknown as { data: { array: Float32Array; needsUpdate: boolean } };
    start.data.array.set(this.#now);
    start.data.needsUpdate = true;
  }

  /** Where the load presses, bent along. */
  point(load: number, exaggeration: number): Vector3 {
    return new Vector3(...(this.head.at as [number, number, number])).addScaledVector(this.#pressed, load * exaggeration);
  }
}
