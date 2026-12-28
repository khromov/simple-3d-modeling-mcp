/**
 * Renders the film's frames. Each frame is the average of many cheap renders
 * that differ slightly in time, pixel position and light direction. That gives
 * motion blur, clean edges and soft shadows from plain rasterising.
 */

import {
  AddEquation, BasicShadowMap, Color, CustomBlending, DirectionalLight, FloatType, HalfFloatType, HemisphereLight,
  LinearFilter, Mesh, NoBlending, NoToneMapping, OneFactor, OrthographicCamera, PlaneGeometry, Scene, ShaderMaterial,
  Vector3, WebGLRenderTarget, WebGLRenderer, type PerspectiveCamera,
} from "three";

export const WIDTH = 1920, HEIGHT = 1080, FPS = 30;
/** Share of a frame's time the shutter is open. */
const SHUTTER = 0.5;

/** Shares of the light on the floor; together 1, so paper comes out in exactly its own colour. */
const KEY = 0.5, SKY = 0.34, FILL = 0.16;

const VERTEX = "varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }";

export class FilmRenderer {
  readonly renderer: WebGLRenderer;
  readonly lights = { key: new DirectionalLight(0xffffff, 1), sky: new DirectionalLight(0xffffff, 1), fill: new HemisphereLight(0xffffff, 0xd8d0c0, Math.PI * FILL) };
  /** Middle and radius of the part of the scene that gets shadows. */
  readonly focus = { center: new Vector3(), radius: 420 };
  readonly keyDirection = new Vector3(-0.5, -0.62, 1.05).normalize();

  readonly #one = new WebGLRenderTarget(WIDTH, HEIGHT, { type: HalfFloatType, samples: 4 });
  readonly #sum = new WebGLRenderTarget(WIDTH, HEIGHT, { type: FloatType, depthBuffer: false, minFilter: LinearFilter });
  readonly #flat = new Scene();
  readonly #quad = new Mesh(new PlaneGeometry(2, 2));
  readonly #flatCamera = new OrthographicCamera();
  readonly #add = new ShaderMaterial({
    vertexShader: VERTEX,
    fragmentShader: "varying vec2 vUv; uniform sampler2D map; uniform float weight; void main() { gl_FragColor = vec4(texture2D(map, vUv).rgb * weight, 1.0); }",
    uniforms: { map: { value: this.#one.texture }, weight: { value: 1 } },
    blending: CustomBlending, blendEquation: AddEquation, blendSrc: OneFactor, blendDst: OneFactor, depthTest: false, depthWrite: false,
  });
  /** Print: vignette and the viewer's paper grain, then sRGB. */
  readonly #print = new ShaderMaterial({
    vertexShader: VERTEX,
    fragmentShader: /* glsl */ `
      varying vec2 vUv;
      uniform sampler2D map;
      uniform float dark;
      float hash(vec2 p) { vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
      float noise(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
        return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y); }
      void main() {
        vec3 c = clamp(texture2D(map, vUv).rgb * 1.035, 0.0, 1.0);
        c = mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
        vec2 d = (vUv - 0.5) * vec2(1.0, 0.8);
        c *= 1.0 - mix(0.17, 0.42, dark) * smoothstep(0.28, 0.78, length(d) * 1.15);
        vec2 px = vUv * vec2(${WIDTH}.0, ${HEIGHT}.0);
        float grain = 0.55 * hash(floor(px)) + 0.45 * noise(px * 0.55) - 0.5;
        c += grain * 0.034;
        gl_FragColor = vec4(c, 1.0);
      }`,
    uniforms: { map: { value: this.#sum.texture }, dark: { value: 0 } },
    blending: NoBlending, depthTest: false, depthWrite: false,
  });

  readonly #printed = new WebGLRenderTarget(WIDTH, HEIGHT, { type: HalfFloatType, depthBuffer: false, minFilter: LinearFilter, magFilter: LinearFilter });
  readonly #packed = new WebGLRenderTarget(WIDTH / 4, HEIGHT * 1.5, { depthBuffer: false });
  /** The frame as I420 video (BT.709, limited range), top row first: 4 bytes per pixel of the target. A third of the size of RGBA. */
  readonly #pack = new ShaderMaterial({
    vertexShader: VERTEX,
    fragmentShader: /* glsl */ `
      uniform sampler2D map;
      const vec2 SIZE = vec2(${WIDTH}.0, ${HEIGHT}.0);
      const vec3 LUMA = vec3(0.2126, 0.7152, 0.0722);
      vec3 at(vec2 p) { return clamp(texture2D(map, vec2(p.x, SIZE.y - p.y) / SIZE).rgb, 0.0, 1.0); }
      float value(float column, float row) {
        if (row < SIZE.y) return (16.0 + 219.0 * dot(at(vec2(column, row) + 0.5), LUMA)) / 255.0;
        float plane = step(SIZE.y * 1.25, row), half_ = SIZE.x * 0.5;
        vec2 p = 2.0 * vec2(mod(column, half_), (row - SIZE.y * (1.0 + 0.25 * plane)) * 2.0 + floor(column / half_));
        // Colour sits on the left one of two pixels, halfway between two rows.
        vec3 c = 0.5 * (at(p + vec2(0.0, 1.0)) + at(p + vec2(1.0, 1.0)));
        float y = dot(c, LUMA);
        return (128.0 + 224.0 * mix((c.b - y) / 1.8556, (c.r - y) / 1.5748, plane)) / 255.0;
      }
      void main() {
        vec2 p = floor(gl_FragCoord.xy);
        gl_FragColor = vec4(value(p.x * 4.0, p.y), value(p.x * 4.0 + 1.0, p.y), value(p.x * 4.0 + 2.0, p.y), value(p.x * 4.0 + 3.0, p.y));
      }`,
    uniforms: { map: { value: this.#printed.texture } },
    blending: NoBlending, depthTest: false, depthWrite: false,
  });
  readonly #bytes = new Uint8Array(WIDTH * HEIGHT * 1.5);

  constructor(canvas: HTMLCanvasElement, scene: Scene) {
    this.renderer = new WebGLRenderer({ canvas, antialias: false, preserveDrawingBuffer: true, powerPreference: "high-performance" });
    this.renderer.setPixelRatio(1);
    this.renderer.setSize(WIDTH, HEIGHT, false);
    this.renderer.toneMapping = NoToneMapping;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = BasicShadowMap;
    this.renderer.localClippingEnabled = true;
    this.renderer.autoClear = true;
    for (const light of [this.lights.key, this.lights.sky]) {
      light.castShadow = true;
      light.shadow.mapSize.set(2048, 2048);
      light.shadow.bias = -0.0006;
      light.shadow.normalBias = 0.5;
      scene.add(light, light.target);
    }
    this.lights.fill.position.set(0, 0, 1);
    scene.add(this.lights.fill);
    this.#quad.frustumCulled = false;
    this.#flat.add(this.#quad);
  }

  /**
   * `update` puts the scene in its state at a time; `dark` is 0 on paper and 1 on blueprint.
   * With `video`, the frame is returned as I420 instead of shown.
   */
  frame(scene: Scene, camera: PerspectiveCamera, time: number, samples: number, update: (t: number) => { dark: number }, video = false): Uint8Array {
    const { renderer } = this;
    renderer.setRenderTarget(this.#sum);
    renderer.setClearColor(new Color(0), 1);
    renderer.clear();
    this.#add.uniforms.weight.value = 1 / samples;
    let dark = 0;
    for (let s = 0; s < samples; s++) {
      const [a, b, c, d, e, f] = SEQUENCE(s, samples);
      ({ dark } = update(time + (((s + 0.5) / samples - 0.5) * SHUTTER) / FPS));
      this.#aim(a, b, c, d);
      if (samples > 1) camera.setViewOffset(WIDTH, HEIGHT, e - 0.5, f - 0.5, WIDTH, HEIGHT);
      else camera.clearViewOffset();
      renderer.setRenderTarget(this.#one);
      renderer.render(scene, camera);
      renderer.autoClear = false;
      this.#quad.material = this.#add;
      renderer.setRenderTarget(this.#sum);
      renderer.render(this.#flat, this.#flatCamera);
      renderer.autoClear = true;
    }
    this.#print.uniforms.dark.value = dark;
    this.#quad.material = this.#print;
    renderer.setRenderTarget(video ? this.#printed : null);
    renderer.render(this.#flat, this.#flatCamera);
    if (video) {
      this.#quad.material = this.#pack;
      renderer.setRenderTarget(this.#packed);
      renderer.render(this.#flat, this.#flatCamera);
      renderer.readRenderTargetPixels(this.#packed, 0, 0, WIDTH / 4, HEIGHT * 1.5, this.#bytes);
    }
    return this.#bytes;
  }

  /** Points the key light (a disc) and the sky light (anywhere above) for one sample. */
  #aim(a: number, b: number, c: number, d: number): void {
    const { center, radius } = this.focus;
    const place = (light: DirectionalLight, direction: Vector3, share: number) => {
      light.target.position.copy(center);
      light.position.copy(center).addScaledVector(direction, 1400);
      // Divided by the slope, so that the floor always gets the same amount.
      light.intensity = (Math.PI * share) / direction.z;
      const cam = light.shadow.camera;
      if (cam.right !== radius) {
        cam.left = cam.bottom = -radius;
        cam.right = cam.top = radius;
        cam.near = 200;
        cam.far = 2600;
        cam.updateProjectionMatrix();
      }
    };
    const r = 0.085 * Math.sqrt(a), p = b * Math.PI * 2;
    const key = this.keyDirection.clone().add(new Vector3(r * Math.cos(p), r * Math.sin(p), 0)).normalize();
    place(this.lights.key, key, KEY);
    const z = Math.sqrt(1 - 0.9 * c), flat = Math.sqrt(1 - z * z), q = d * Math.PI * 2;
    place(this.lights.sky, new Vector3(flat * Math.cos(q), flat * Math.sin(q), z), SKY);
  }
}

/** Well spread numbers in 0..1, six per sample and the same in every frame, so that nothing flickers. */
function SEQUENCE(i: number, n: number): number[] {
  const radical = (base: number, k: number) => { let f = 1, r = 0; while (k > 0) { f /= base; r += f * (k % base); k = Math.floor(k / base); } return r; };
  const j = (i * 7 + 3) % n; // time runs with i, so the light must not
  return [(j + 0.5) / n, radical(2, j), radical(3, i + 1), radical(5, i + 1), radical(2, i + 1), radical(7, i + 1)];
}
