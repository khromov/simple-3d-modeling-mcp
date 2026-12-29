/**
 * A wooden table without a single image file: the grain is computed once on the
 * GPU into textures (colour, and height + roughness), plus a small repeating
 * texture of fine fibres so that the wood stays crisp up close.
 */

import {
  LinearMipmapLinearFilter,
  Mesh,
  MeshStandardMaterial,
  NoColorSpace,
  OrthographicCamera,
  PlaneGeometry,
  RepeatWrapping,
  Scene,
  ShaderMaterial,
  SRGBColorSpace,
  WebGLRenderTarget,
  type BufferGeometry,
  type WebGLRenderer,
} from "three";

/** mm of table the main texture covers, along and across the grain. */
export const WOOD_SIZE = [1200, 700] as const;
/** mm the fibre texture covers before it repeats. */
const FIBRE_SIZE = [150, 87.5] as const;

const VERTEX = /* glsl */ `
  varying vec2 vUv;
  void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }
`;

const NOISE = /* glsl */ `
  varying vec2 vUv;
  float hash(vec2 p) {
    vec3 q = fract(vec3(p.xyx) * 0.1031);
    q += dot(q, q.yzx + 33.33);
    return fract((q.x + q.y) * q.z);
  }
  /* Value noise that repeats every "period" cells. */
  float noise(vec2 p, vec2 period) {
    vec2 i = floor(p), f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    vec2 a = mod(i, period), b = mod(i + 1.0, period);
    return mix(mix(hash(a), hash(vec2(b.x, a.y)), f.x), mix(hash(vec2(a.x, b.y)), hash(b), f.x), f.y);
  }
  float noise(vec2 p) { return noise(p, vec2(4096.0)); }
  float fbm(vec2 p) { return 0.5 * noise(p) + 0.27 * noise(p * 2.03 + 17.0) + 0.15 * noise(p * 4.1 + 31.0) + 0.08 * noise(p * 8.3 + 47.0); }
`;

/**
 * Boards glued side by side. Each is a slice through its own tree trunk, whose
 * axis runs almost along the board: that is what draws both the long parallel
 * lines and the arched "cathedral" grain.
 */
const BOARDS = /* glsl */ `
  uniform bool surface;
  const float BOARD = 116.6667;
  void main() {
    vec2 p = vUv * vec2(${WOOD_SIZE[0].toFixed(1)}, ${WOOD_SIZE[1].toFixed(1)});
    float board = floor(p.y / BOARD);
    float across = p.y - (board + 0.5) * BOARD;
    float r1 = hash(vec2(board, 3.0)), r2 = hash(vec2(board, 7.0)), r3 = hash(vec2(board, 11.0)), r4 = hash(vec2(board, 19.0));
    vec2 q = vec2(p.x + 900.0 * r1, p.y + 311.0 * board);

    /* Distance to the middle of the trunk, bent by slow waves, gives the year rings. */
    float wave = 26.0 * (fbm(q * vec2(0.0028, 0.011)) - 0.5) + 5.0 * (fbm(q * vec2(0.012, 0.06)) - 0.5);
    float depth = 8.0 + 34.0 * r2 + (p.x - 1200.0 * r3) * (r4 > 0.5 ? 0.055 : -0.05);
    float trunk = length(vec2(across - 46.0 * (r1 - 0.5) + 0.6 * wave, depth)) + 0.5 * wave;
    float width = 3.4 + 2.2 * r4;
    float ring = trunk / width + 0.35 * noise(vec2(trunk / width * 0.7, board));
    float year = fract(ring);
    /* Pale spring wood darkens slowly toward autumn and ends in a sharp line. */
    float autumn = smoothstep(0.15, 0.92, year) * (1.0 - smoothstep(0.94, 1.0, year));
    autumn *= 0.55 + 0.45 * hash(vec2(floor(ring), board + 40.0));

    float fibre = noise(vec2(q.x * 0.035, q.y * 2.6)) * 0.6 + noise(vec2(q.x * 0.09, q.y * 5.5)) * 0.4;
    float pore = smoothstep(0.80, 0.95, noise(vec2(q.x * 0.075, q.y * 3.4) + 90.0)) * (0.35 + 0.65 * autumn);
    float cloud = fbm(q * vec2(0.004, 0.02) + 200.0);
    float seam = 1.0 - smoothstep(0.12, 0.7, BOARD * 0.5 - abs(across));

    if (surface) {
      float height = 0.62 + 0.10 * fibre - 0.12 * autumn - 0.35 * pore - 0.55 * seam;
      float rough = 0.50 + 0.16 * (cloud - 0.5) + 0.12 * autumn + 0.22 * pore + 0.10 * (fibre - 0.5) + 0.2 * seam;
      gl_FragColor = vec4(height, rough, 0.0, 1.0);
      return;
    }
    vec3 pale = vec3(0.735, 0.610, 0.465), dark = vec3(0.520, 0.395, 0.275);
    vec3 color = mix(pale, dark, 0.62 * autumn);
    color = mix(color, vec3(0.640, 0.490, 0.345), 0.6 * smoothstep(0.35, 0.75, cloud));
    color *= 0.93 + 0.14 * fibre;
    color *= 0.86 + 0.20 * r3;
    color = mix(color, color * vec3(1.04, 0.97, 0.90), r2);
    color = mix(color, vec3(0.300, 0.215, 0.145), 0.5 * pore);
    color = mix(color, vec3(0.160, 0.110, 0.075), 0.7 * seam);
    gl_FragColor = vec4(pow(color, vec3(2.2)), 1.0);
  }
`;

const FIBRES = /* glsl */ `
  void main() {
    float a = noise(vUv * vec2(18.0, 420.0), vec2(18.0, 420.0));
    float b = noise(vUv * vec2(46.0, 760.0) + 5.0, vec2(46.0, 760.0));
    float c = noise(vUv * vec2(90.0, 300.0) + 9.0, vec2(90.0, 300.0));
    float scratch = smoothstep(0.86, 0.98, noise(vUv * vec2(30.0, 520.0) + 13.0, vec2(30.0, 520.0)));
    gl_FragColor = vec4(0.5 + 0.5 * (0.5 * a + 0.35 * b + 0.15 * c - 0.5) - 0.28 * scratch, 0.5 * a + 0.5 * c, 0.0, 1.0);
  }
`;

export class Wood {
  readonly material: MeshStandardMaterial;
  readonly #layers: { target: WebGLRenderTarget; fragment: string; uniforms: Record<string, { value: unknown }> }[] = [];

  constructor(renderer: WebGLRenderer) {
    const layer = (fragment: string, width: number, height: number, uniforms: Record<string, { value: unknown }> = {}) => {
      const target = new WebGLRenderTarget(width, height, { generateMipmaps: true, minFilter: LinearMipmapLinearFilter, depthBuffer: false });
      target.texture.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
      target.texture.colorSpace = NoColorSpace;
      this.#layers.push({ target, fragment, uniforms });
      return target;
    };
    const color = layer(BOARDS, 3072, 1792, { surface: { value: false } });
    color.texture.colorSpace = SRGBColorSpace; // 8 bits are enough when stored as sRGB
    const surface = layer(BOARDS, 3072, 1792, { surface: { value: true } });
    const fibres = layer(FIBRES, 1024, 1024);
    fibres.texture.wrapS = fibres.texture.wrapT = RepeatWrapping;
    this.paint(renderer);

    this.material = new MeshStandardMaterial({
      map: color.texture,
      roughnessMap: surface.texture,
      bumpMap: surface.texture,
      bumpScale: 1.6,
      roughness: 1,
    });
    this.material.onBeforeCompile = (shader) => {
      shader.uniforms.fibres = { value: fibres.texture };
      const repeat = `vec2(${(WOOD_SIZE[0] / FIBRE_SIZE[0]).toFixed(4)}, ${(WOOD_SIZE[1] / FIBRE_SIZE[1]).toFixed(4)})`;
      shader.fragmentShader = shader.fragmentShader
        .replace("#include <common>", "#include <common>\nuniform sampler2D fibres;")
        .replace("#include <map_fragment>", `#include <map_fragment>\nvec2 fibre = texture2D(fibres, vMapUv * ${repeat}).rg;\ndiffuseColor.rgb *= 0.70 + 0.60 * fibre.r;`)
        .replace("#include <roughnessmap_fragment>", "#include <roughnessmap_fragment>\nroughnessFactor = clamp(roughnessFactor + 0.25 * (fibre.g - 0.5), 0.2, 1.0);");
    };
  }

  /** Paints the textures on the graphics card: at the start, and again when the browser had taken that away. */
  paint(renderer: WebGLRenderer): void {
    const quad = new Mesh(new PlaneGeometry(2, 2));
    quad.frustumCulled = false;
    const scene = new Scene();
    scene.add(quad);
    const camera = new OrthographicCamera();
    const before = renderer.getRenderTarget();
    for (const { target, fragment, uniforms } of this.#layers) {
      const material = new ShaderMaterial({ vertexShader: VERTEX, fragmentShader: NOISE + fragment, uniforms, depthTest: false, toneMapped: false });
      quad.material = material;
      renderer.setRenderTarget(target);
      renderer.render(scene, camera);
      material.dispose();
    }
    renderer.setRenderTarget(before);
    quad.geometry.dispose();
  }

  dispose(): void {
    for (const { target } of this.#layers) target.dispose();
    this.material.dispose();
  }
}

/**
 * Lays the wood onto a part of the table. `grain` is the axis the fibres run
 * along; `shift` picks another piece of wood, so that parts do not repeat.
 */
export function mapWood(geometry: BufferGeometry, grain: "x" | "y" | "z", shift: [number, number] = [0, 0]): BufferGeometry {
  const position = geometry.getAttribute("position"), normal = geometry.getAttribute("normal"), uv = geometry.getAttribute("uv");
  const read = { x: (a: typeof position, i: number) => a.getX(i), y: (a: typeof position, i: number) => a.getY(i), z: (a: typeof position, i: number) => a.getZ(i) };
  const others = (["x", "y", "z"] as const).filter((k) => k !== grain);
  for (let i = 0; i < position.count; i++) {
    // Across the grain, a side face mirrors the face beside it, so the grain runs on around the corner.
    const facing = others.map((k) => Math.abs(read[k](normal, i)));
    const [a, b] = others.map((k) => read[k](position, i));
    const across = facing[0] > facing[1] ? a - Math.sign(a) * Math.abs(b) : a;
    uv.setXY(i, 0.5 + (read[grain](position, i) + shift[0]) / WOOD_SIZE[0], 0.5 + (across + shift[1]) / WOOD_SIZE[1]);
  }
  uv.needsUpdate = true;
  return geometry;
}
