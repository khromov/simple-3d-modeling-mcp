/**
 * The ground: square tiles that turn over in a wave, from the middle outward,
 * and show the next world on their other side.
 */

import { BoxGeometry, Color, DynamicDrawUsage, InstancedBufferAttribute, InstancedMesh, Matrix4, MeshLambertMaterial, Vector2, type Texture, type WebGLRenderer } from "three";
import { Wood, WOOD_SIZE } from "../../viewer/src/table/wood.js";
import { inOut, lerp, seg } from "./ease.js";

export type Ground = "paper" | "wood" | "blueprint" | "yellow";
const ID: Record<Ground, number> = { paper: 0, wood: 1, blueprint: 2, yellow: 3 };
/** What the ground fades to far away. */
const FAR: Record<Ground, string> = { paper: "#f3efe6", wood: "#a2805c", blueprint: "#143560", yellow: "#f2b330" };

export interface Flip { at: number; to: Ground; center: [number, number] }

const TILE = 40, SPAN = 72, SPEED = 2300, TURN = 0.42;

export class Floor {
  readonly mesh: InstancedMesh<BoxGeometry, MeshLambertMaterial>;
  readonly background = new Color(FAR.paper);
  readonly #uniforms = { styleA: { value: 0 }, styleB: { value: 0 }, wood: { value: null as Texture | null }, middle: { value: new Vector2() } };
  readonly #centers: Float32Array;
  readonly #matrix = new Matrix4();
  #settled = -2;

  constructor(renderer: WebGLRenderer, readonly flips: Flip[]) {
    const wood = new Wood(renderer).material.map!;
    this.#uniforms.wood.value = wood;

    const geometry = new BoxGeometry(TILE, TILE, 5).translate(0, 0, -2.5);
    this.#centers = new Float32Array(SPAN * SPAN * 2);
    for (let i = 0; i < SPAN * SPAN; i++) {
      this.#centers[i * 2] = ((i % SPAN) - (SPAN - 1) / 2) * TILE;
      this.#centers[i * 2 + 1] = (Math.floor(i / SPAN) - (SPAN - 1) / 2) * TILE;
    }
    geometry.setAttribute("center", new InstancedBufferAttribute(this.#centers, 2));
    const material = new MeshLambertMaterial();
    material.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, this.#uniforms);
      shader.vertexShader = shader.vertexShader
        .replace("#include <common>", "#include <common>\nattribute vec2 center;\nvarying vec2 vGround;\nvarying float vSide;")
        .replace("#include <begin_vertex>", `#include <begin_vertex>
          vSide = normal.z;
          vGround = center + (normal.z < -0.5 ? vec2(-position.x, position.y) : position.xy);`);
      shader.fragmentShader = shader.fragmentShader
        .replace("#include <common>", `#include <common>
          varying vec2 vGround; varying float vSide;
          uniform int styleA, styleB; uniform sampler2D wood; uniform vec2 middle;
          vec3 srgb(float r, float g, float b) { return pow(vec3(r, g, b) / 255.0, vec3(2.2)); }
          float rule(vec2 p, float every, float width) {
            vec2 d = abs(fract(p / every - 0.5) - 0.5) * every, w = fwidth(p);
            vec2 a = clamp((width * 0.5 + w * 0.5 - d) / max(w, vec2(1e-4)), 0.0, 1.0) * min(vec2(1.0), width / w);
            return max(a.x, a.y);
          }
          vec3 ground(int style, vec2 p, float far) {
            vec3 base, line, thick;
            if (style == 1) {
              // Mirrored where the texture ends.
              vec2 at = p / vec2(${WOOD_SIZE[0].toFixed(1)}, ${WOOD_SIZE[1].toFixed(1)}) + 0.5;
              vec3 c = texture2D(wood, 1.0 - abs(mod(at, 2.0) - 1.0)).rgb;
              return mix(c * 1.16, srgb(162.0, 128.0, 92.0), far);
            }
            if (style == 2) { base = srgb(20.0, 53.0, 96.0); line = srgb(48.0, 78.0, 114.0); thick = srgb(84.0, 114.0, 150.0); }
            else if (style == 3) { base = srgb(242.0, 179.0, 48.0); line = srgb(224.0, 160.0, 34.0); thick = srgb(204.0, 140.0, 22.0); }
            else { base = srgb(243.0, 239.0, 230.0); line = srgb(222.0, 217.0, 206.0); thick = srgb(196.0, 191.0, 179.0); }
            vec3 c = mix(base, line, rule(p, 10.0, 0.45));
            c = mix(c, thick, rule(p, 50.0, 0.65));
            return mix(c, base, far);
          }`)
        .replace("#include <color_fragment>", `#include <color_fragment>
          float far = smoothstep(420.0, 980.0, length(vGround - middle));
          if (vSide > 0.5) diffuseColor.rgb = ground(styleA, vGround, far);
          else if (vSide < -0.5) diffuseColor.rgb = ground(styleB, vGround, far);
          else diffuseColor.rgb = srgb(22.0, 22.0, 22.0);`);
    };
    this.mesh = new InstancedMesh(geometry, material, SPAN * SPAN);
    this.mesh.instanceMatrix.setUsage(DynamicDrawUsage);
    this.mesh.receiveShadow = true;
    this.mesh.frustumCulled = false;
  }

  /** 0 on light ground, 1 on blueprint. */
  darkness = 0;

  update(t: number, middle: Vector2): void {
    this.#uniforms.middle.value.copy(middle);
    let index = -1;
    this.flips.forEach((f, i) => { if (t >= f.at) index = i; });
    const flip = this.flips[index];
    const before: Ground = index > 0 ? this.flips[index - 1].to : "paper", after: Ground = flip?.to ?? "paper";
    this.#uniforms.styleA.value = ID[before];
    this.#uniforms.styleB.value = ID[after];
    const k = flip ? inOut(seg(t, flip.at + 0.3, flip.at + 0.85)) : 1;
    this.background.set(FAR[before]).lerp(new Color(FAR[after]), k);
    this.darkness = lerp(before === "blueprint" ? 1 : 0, after === "blueprint" ? 1 : 0, k);

    const moving = flip && t < flip.at + TURN + 1450 / SPEED;
    const state = moving ? NaN : index;
    if (state === this.#settled) return;
    this.#settled = moving ? -2 : index;
    this.mesh.castShadow = !!moving;
    const m = this.#matrix;
    for (let i = 0; i < SPAN * SPAN; i++) {
      const x = this.#centers[i * 2], y = this.#centers[i * 2 + 1];
      if (!flip) { this.mesh.setMatrixAt(i, m.makeTranslation(x, y, 0)); continue; }
      const start = flip.at + Math.hypot(x - flip.center[0], y - flip.center[1]) / SPEED;
      const turn = inOut(seg(t, start, start + TURN)), angle = Math.PI * turn;
      // Turns around its own middle, so the other side ends up exactly at floor level.
      m.makeRotationY(angle).setPosition(x + 2.5 * Math.sin(angle), y, 2.5 * Math.cos(angle) - 2.5 + 34 * Math.sin(angle));
      this.mesh.setMatrixAt(i, m);
    }
    this.mesh.instanceMatrix.needsUpdate = true;
  }
}
