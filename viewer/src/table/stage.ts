/**
 * What the table looks like: table, light, things on it, camera, and the marks
 * of the hand (thread, arrow, ring). Knows nothing about physics: play.ts tells
 * it where things are. Millimetres, Z up, table top at z = 0.
 */

import {
  AmbientLight,
  BufferAttribute,
  BufferGeometry,
  CanvasTexture,
  Color,
  ConeGeometry,
  CylinderGeometry,
  DirectionalLight,
  DoubleSide,
  Group,
  MathUtils,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  MOUSE,
  NeutralToneMapping,
  Object3D,
  PCFShadowMap,
  PerspectiveCamera,
  PlaneGeometry,
  PMREMGenerator,
  Raycaster,
  RingGeometry,
  Scene,
  SphereGeometry,
  Vector2,
  Vector3,
  WebGLRenderer,
  type WebGLRenderTarget,
} from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import type { Vec3 } from "../../../src/lab/types.js";
import type { ObjectKind } from "../../../src/physics/objects.js";
import type { Pose } from "../../../src/physics/world.js";
import { jumpTo } from "../lib/camera.js";
import type { ViewerMesh } from "../lib/mesh.js";
import type { Ray } from "./drag.js";
import { ObjectMeshes } from "./object-meshes.js";
import { mapWood, Wood } from "./wood.js";

Object3D.DEFAULT_UP.set(0, 0, 1);

/** Matched to the paper and blueprint tokens in app.css: warm daylight, or a desk lamp in a blue room. */
const THEMES = {
  light: { key: 0xfff4e6, keyPower: 2.15, room: 0.4, fill: 0xffffff, fillPower: 0.1, mark: 0xd63c26, floor: "rgb(70 55 30" },
  dark: { key: 0xffe6c4, keyPower: 1.75, room: 0.24, fill: 0x5f8fe0, fillPower: 0.42, mark: 0xf6c445, floor: "rgb(3 12 30" },
} as const;

const KEY_DIRECTION = new Vector3(-0.42, -0.5, 0.9).normalize();
const SHADOW_MAP = 2048;

interface Table {
  width: number;
  depth: number;
  thickness: number;
  height: number;
}

export interface Hit {
  id: number;
  point: Vec3;
  /** Outward, in world coordinates. */
  normal: Vec3;
}

interface ModelLook {
  geometry: BufferGeometry;
  defaultMask: Uint8Array;
  users: number;
}

const arr = (v: Vector3): Vec3 => [v.x, v.y, v.z];

export class TableStage {
  readonly canvas: HTMLCanvasElement;
  readonly #renderer = new WebGLRenderer({ antialias: true, alpha: true, powerPreference: "high-performance" });
  readonly #scene = new Scene();
  readonly #camera = new PerspectiveCamera(32, 1, 1, 10_000);
  readonly #controls: OrbitControls;
  readonly #key = new DirectionalLight();
  readonly #fill = new AmbientLight();
  readonly #wood: Wood;
  #room: WebGLRenderTarget | null = null;
  readonly #furniture = new Group();
  readonly #objects = new ObjectMeshes();
  readonly #things = new Map<number, Object3D>();
  /** By VersionData.key. */
  readonly #looks = new Map<string, ModelLook>();
  readonly #plastic = new MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 0.52, side: DoubleSide });
  /** Marks are drawn over everything, flat, in the theme's accent colour. */
  readonly #markMaterial = new MeshBasicMaterial({ depthTest: false, depthWrite: false, transparent: true, toneMapped: false });
  readonly #ringMaterial = new MeshBasicMaterial({ transparent: true, opacity: 0.85, depthWrite: false, toneMapped: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
  readonly #thread = new Group();
  readonly #arrow = new Group();
  readonly #ring = new Mesh(new RingGeometry(0.978, 1, 128), this.#ringMaterial);
  readonly #raycaster = new Raycaster();

  #dark: boolean | null = null;
  #modelColor = new Color("#ff8c00");
  #dirty = true;
  #last = 0;
  #home: { position: Vector3; target: Vector3 } | null = null;
  /** What the camera was last framed for, so that a similar new version keeps the user's view. */
  #framedRadius = 0;
  #shadowSpan = 0;
  #disposed = false;

  constructor(
    private readonly table: Table,
    /** Moves things for the next frame; returns whether anything changed. */
    private readonly onFrame: (seconds: number) => boolean,
  ) {
    const renderer = this.#renderer;
    this.canvas = renderer.domElement;
    renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    renderer.setClearColor(0x000000, 0); // the page's paper shows through
    renderer.toneMapping = NeutralToneMapping; // keeps the model's colours true
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = PCFShadowMap;

    this.#lightRoom();
    this.#scene.environmentRotation.x = Math.PI / 2; // the room is built Y-up

    this.#key.castShadow = true;
    this.#key.shadow.mapSize.set(SHADOW_MAP, SHADOW_MAP);
    this.#key.shadow.radius = 5;
    this.#scene.add(this.#key, this.#key.target, this.#fill);

    this.#wood = new Wood(renderer);
    this.#buildTable();
    this.#buildMarks();
    this.#scene.add(this.#furniture, this.#thread, this.#arrow, this.#ring);
    this.#thread.visible = this.#arrow.visible = this.#ring.visible = false;

    this.#controls = new OrbitControls(this.#camera, this.canvas);
    this.#controls.enableDamping = true;
    this.#controls.maxPolarAngle = MathUtils.degToRad(100);
    this.#controls.minDistance = 25;
    this.#controls.maxDistance = 3200;
    this.#controls.mouseButtons = { LEFT: MOUSE.ROTATE, MIDDLE: MOUSE.PAN, RIGHT: MOUSE.PAN };
    // The browser can take the graphics card away for a moment. What was painted on it once is gone then.
    this.canvas.addEventListener("webglcontextrestored", () => {
      this.#lightRoom();
      this.#wood.paint(renderer);
      this.invalidate();
    });
    this.canvas.addEventListener("mousedown", (e) => {
      if (e.button === 1) e.preventDefault(); // no autoscroll
    });
  }

  /** Puts the canvas into `container` and starts drawing. Returns the undo. */
  mount(container: HTMLElement): () => void {
    container.prepend(this.canvas);
    const resize = () => {
      const w = container.clientWidth, h = container.clientHeight;
      if (!w || !h) return;
      this.#camera.aspect = w / h;
      // As in the model view: the middle of the picture sits above the toolbar.
      this.#camera.setViewOffset(w, h, 0, Math.round(Math.min(36, h * 0.05)), w, h);
      this.#renderer.setSize(w, h);
      this.invalidate();
    };
    const observer = new ResizeObserver(resize);
    observer.observe(container);
    resize();
    const onVisibility = () => this.#run(!document.hidden);
    document.addEventListener("visibilitychange", onVisibility);
    onVisibility();
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      observer.disconnect();
      this.#run(false);
      this.canvas.remove();
    };
  }

  /** Draw the next frame even if nothing moved. */
  invalidate(): void {
    this.#dirty = true;
  }

  setTheme(dark: boolean): void {
    if (dark === this.#dark) return;
    this.#dark = dark;
    const theme = dark ? THEMES.dark : THEMES.light;
    this.#key.color.set(theme.key);
    this.#key.intensity = theme.keyPower;
    this.#fill.color.set(theme.fill);
    this.#fill.intensity = theme.fillPower;
    this.#scene.environmentIntensity = theme.room;
    this.#markMaterial.color.set(theme.mark);
    this.#ringMaterial.color.set(theme.mark);
    this.#paintFloor(theme.floor);
    this.invalidate();
  }

  /** Colour for parts without color(). */
  setModelColor(hex: string): void {
    this.#modelColor = new Color(hex);
    for (const look of this.#looks.values()) this.#paint(look);
    this.invalidate();
  }

  // -- Things -----------------------------------------------------------------

  addModel(id: number, key: string, data: ViewerMesh): void {
    let look = this.#looks.get(key);
    if (!look) {
      const geometry = new BufferGeometry();
      geometry.setAttribute("position", new BufferAttribute(data.positions, 3));
      geometry.setAttribute("color", new BufferAttribute(data.colors.slice(), 3));
      geometry.computeVertexNormals();
      geometry.computeBoundingSphere();
      look = { geometry, defaultMask: data.defaultMask, users: 0 };
      this.#paint(look);
      this.#looks.set(key, look);
    }
    look.users++;
    const mesh = new Mesh(look.geometry, this.#plastic);
    mesh.castShadow = mesh.receiveShadow = true;
    mesh.userData.look = key;
    this.#addThing(id, mesh);
  }

  addObject(id: number, kind: ObjectKind): void {
    this.#addThing(id, this.#objects.create(kind));
  }

  remove(id: number): void {
    const thing = this.#things.get(id);
    if (!thing) return;
    this.#things.delete(id);
    this.#scene.remove(thing);
    const key = thing.userData.look as string | undefined;
    const look = key === undefined ? undefined : this.#looks.get(key);
    if (key !== undefined && look && --look.users === 0) {
      look.geometry.dispose();
      this.#looks.delete(key);
    }
    this.invalidate();
  }

  setPose(id: number, { position, rotation }: Pose): void {
    const thing = this.#things.get(id);
    if (!thing) return;
    thing.position.set(...position);
    thing.quaternion.set(...rotation);
  }

  // -- Pointer ----------------------------------------------------------------

  /** From the eye through a point of the page. */
  ray(clientX: number, clientY: number): Ray {
    const box = this.canvas.getBoundingClientRect();
    const at = new Vector2(((clientX - box.left) / box.width) * 2 - 1, 1 - ((clientY - box.top) / box.height) * 2);
    this.#camera.updateMatrixWorld();
    this.#raycaster.setFromCamera(at, this.#camera);
    return { origin: arr(this.#raycaster.ray.origin), direction: arr(this.#raycaster.ray.direction) };
  }

  /** Which thing is under a point of the page. The table hides what is behind and below it. */
  pick(clientX: number, clientY: number): Hit | null {
    this.ray(clientX, clientY);
    for (const thing of this.#things.values()) thing.updateMatrixWorld();
    const [hit] = this.#raycaster.intersectObjects([...this.#things.values(), this.#furniture], true);
    if (!hit?.face) return null;
    const id = [...this.#things].find(([, thing]) => thing === hit.object || thing === hit.object.parent)?.[0];
    if (id === undefined) return null;
    const normal = hit.face.normal.clone().transformDirection(hit.object.matrixWorld);
    if (normal.dot(this.#raycaster.ray.direction) > 0) normal.negate();
    return { id, point: arr(hit.point), normal: arr(normal) };
  }

  /** Viewing direction. */
  get view(): Vec3 {
    return arr(this.#camera.getWorldDirection(new Vector3()));
  }

  /** What the camera looks at, for placing new things where the user is looking. */
  get target(): [number, number] {
    return [this.#controls.target.x, this.#controls.target.y];
  }

  /** Off while a thing is held, so that dragging it does not turn the camera. */
  set orbiting(on: boolean) {
    this.#controls.enabled = on;
  }

  /** Where a point in the scene is on the canvas, in CSS pixels. */
  project(point: Vec3): { x: number; y: number } {
    const p = new Vector3(...point).project(this.#camera);
    return { x: ((p.x + 1) / 2) * this.canvas.clientWidth, y: ((1 - p.y) / 2) * this.canvas.clientHeight };
  }

  // -- Marks ------------------------------------------------------------------

  /** The thread between the held point and the pointer; null hides it. */
  setThread(ends: { from: Vec3; to: Vec3 } | null): void {
    this.#thread.visible = ends !== null;
    if (!ends) return;
    const from = new Vector3(...ends.from), to = new Vector3(...ends.to);
    const [line, a, b] = this.#thread.children;
    const size = this.#pixel(from);
    this.#stretch(line, from, to, 1.1 * size);
    a.position.copy(from);
    b.position.copy(to);
    a.scale.setScalar(3.6 * size);
    b.scale.setScalar(5 * size);
  }

  /** A push at `point`, its length showing the share of the body's weight; null hides it. */
  setArrow(push: { point: Vec3; direction: Vec3; strength: number } | null): void {
    this.#arrow.visible = push !== null;
    if (!push) return;
    const tip = new Vector3(...push.point), direction = new Vector3(...push.direction);
    const size = this.#pixel(tip);
    const head = 13 * size, length = head + (26 + 70 * Math.min(1, push.strength)) * size;
    const [shaft, cone] = this.#arrow.children;
    this.#stretch(shaft, tip.clone().addScaledVector(direction, -length), tip.clone().addScaledVector(direction, -head * 0.9), 1.9 * size);
    cone.position.copy(tip).addScaledVector(direction, -head / 2);
    cone.quaternion.setFromUnitVectors(new Vector3(0, 1, 0), direction);
    cone.scale.set(head * 0.42, head, head * 0.42);
  }

  /** A ring on the table around the chosen thing: also shows what a lifted thing hangs above. */
  setRing(ring: { x: number; y: number; radius: number } | null): void {
    this.#ring.visible = ring !== null;
    if (!ring) return;
    this.#ring.position.set(ring.x, ring.y, 0.25);
    this.#ring.scale.setScalar(ring.radius);
  }

  // -- Camera -----------------------------------------------------------------

  /** Points the camera at something `radius` mm around, unless it is about the size the camera was framed for. */
  frame(center: Vec3, radius: number): void {
    // Small parts still show some table around them; large ones are seen whole.
    const r = Math.max(radius, 32);
    const first = this.#home === null;
    const ratio = r / (this.#framedRadius || r);
    const target = new Vector3(center[0], center[1], Math.min(center[2], r));
    const distance = (r / Math.sin(MathUtils.degToRad(this.#camera.fov / 2))) * 2.1;
    this.#home = { target, position: target.clone().addScaledVector(new Vector3(0.42, -0.95, 0.62).normalize(), distance) };
    if (first || ratio > 1.6 || ratio < 0.6) {
      this.#framedRadius = r;
      this.resetView();
    }
  }

  resetView(): void {
    if (!this.#home) return;
    jumpTo(this.#controls, this.#camera, this.#home);
    this.invalidate();
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#run(false);
    this.#controls.dispose();
    for (const id of [...this.#things.keys()]) this.remove(id);
    this.#objects.dispose();
    for (const group of [this.#furniture, this.#thread, this.#arrow, this.#ring]) {
      group.traverse((o) => {
        if (o instanceof Mesh) o.geometry.dispose();
      });
    }
    this.#floorMaterial.map?.dispose();
    for (const m of [this.#plastic, this.#markMaterial, this.#ringMaterial, this.#floorMaterial]) m.dispose();
    this.#wood.dispose();
    this.#room?.dispose();
    this.#key.dispose();
    this.#renderer.dispose();
    this.#renderer.forceContextLoss(); // browsers allow only a few contexts, and keep them until collected
  }

  // -- Internals --------------------------------------------------------------

  /** The light that comes from all around, as in a room with lamps and windows. */
  #lightRoom(): void {
    const room = new RoomEnvironment();
    const pmrem = new PMREMGenerator(this.#renderer);
    this.#room?.dispose();
    this.#room = pmrem.fromScene(room, 0.03);
    pmrem.dispose();
    room.dispose();
    this.#scene.environment = this.#room.texture;
  }

  readonly #floorMaterial = new MeshBasicMaterial({ transparent: true, depthWrite: false, toneMapped: false });

  #run(on: boolean): void {
    this.#last = 0;
    this.#renderer.setAnimationLoop(
      on && !this.#disposed
        ? (time) => {
            const seconds = this.#last ? Math.min((time - this.#last) / 1000, 0.1) : 0;
            this.#last = time;
            const turned = this.#controls.update();
            const moved = this.onFrame(seconds);
            if (!turned && !moved && !this.#dirty) return; // nothing to see: save the battery
            this.#dirty = false;
            this.#fitShadow();
            const distance = this.#camera.position.distanceTo(this.#controls.target);
            this.#camera.near = Math.max(0.5, distance / 60);
            this.#camera.far = distance + 6000;
            this.#camera.updateProjectionMatrix();
            this.#renderer.render(this.#scene, this.#camera);
          }
        : null,
    );
  }

  /** The shadow map covers what the camera looks at: sharp up close, the whole table from afar. */
  #fitShadow(): void {
    const { target } = this.#controls;
    const distance = this.#camera.position.distanceTo(target);
    // In steps, so that shadows do not shimmer while zooming.
    const span = Math.min(1100, 2 ** (Math.ceil(Math.log2(Math.max(120, distance * 0.62)) * 2) / 2));
    const shadow = this.#key.shadow;
    if (span !== this.#shadowSpan) {
      this.#shadowSpan = span;
      const camera = shadow.camera;
      camera.left = camera.bottom = -span;
      camera.right = camera.top = span;
      camera.near = 10;
      camera.far = 4 * span + 2400;
      camera.updateProjectionMatrix();
      const texel = (2 * span) / SHADOW_MAP;
      shadow.normalBias = 1.2 * texel;
      shadow.bias = -0.00012;
      // About the same softness in mm at any zoom, within reason.
      shadow.radius = MathUtils.clamp(2.6 / texel, 1.5, 9);
    }
    // Moving in whole texels keeps the edges from crawling.
    const step = ((2 * span) / SHADOW_MAP) * 16;
    this.#key.target.position.set(Math.round(target.x / step) * step, Math.round(target.y / step) * step, 0);
    this.#key.position.copy(this.#key.target.position).addScaledVector(KEY_DIRECTION, 2 * span + 1000);
  }

  /** Size of one CSS pixel at a point, mm: keeps the marks equally thick at any zoom. */
  #pixel(at: Vector3): number {
    const depth = Math.max(1, at.clone().sub(this.#camera.position).dot(this.#camera.getWorldDirection(new Vector3())));
    return (2 * depth * Math.tan(MathUtils.degToRad(this.#camera.fov / 2))) / Math.max(1, this.canvas.clientHeight);
  }

  /** Lays a unit cylinder (along +Y) from a to b. */
  #stretch(cylinder: Object3D, a: Vector3, b: Vector3, radius: number): void {
    const along = b.clone().sub(a), length = Math.max(along.length(), 1e-3);
    cylinder.position.copy(a).addScaledVector(along, 0.5);
    cylinder.quaternion.setFromUnitVectors(new Vector3(0, 1, 0), along.divideScalar(length));
    cylinder.scale.set(radius, length, radius);
  }

  #addThing(id: number, thing: Object3D): void {
    this.#things.set(id, thing);
    this.#scene.add(thing);
    this.invalidate();
  }

  #paint({ geometry, defaultMask }: ModelLook): void {
    const color = geometry.getAttribute("color") as BufferAttribute;
    const { r, g, b } = this.#modelColor;
    for (let t = 0; t < defaultMask.length; t++) {
      if (!defaultMask[t]) continue;
      for (let k = 0; k < 3; k++) color.setXYZ(t * 3 + k, r, g, b);
    }
    color.needsUpdate = true;
  }

  #buildTable(): void {
    const { width, depth, thickness, height } = this.table;
    const add = (geometry: BufferGeometry, x: number, y: number, z: number) => {
      const mesh = new Mesh(geometry, this.#wood.material);
      mesh.position.set(x, y, z);
      mesh.castShadow = mesh.receiveShadow = true;
      this.#furniture.add(mesh);
    };
    // Rounded edges stay below the rim, so the drawn surface is flat wherever the simulated one is, but for the last 2 mm.
    add(mapWood(new RoundedBoxGeometry(width, depth, thickness, 4, 2.2), "x"), 0, 0, -thickness / 2);
    const leg = 58, inset = 34, rail = 72;
    const legHeight = height - thickness;
    [-1, 1].forEach((sx, i) =>
      [-1, 1].forEach((sy, j) =>
        add(mapWood(new RoundedBoxGeometry(leg, leg, legHeight, 3, 3), "z", [90 * i, -290 + 116.7 * (i * 2 + j)]), sx * (width / 2 - inset - leg / 2), sy * (depth / 2 - inset - leg / 2), -thickness - legHeight / 2),
      ),
    );
    const railX = width - 2 * inset - 2 * leg, railY = depth - 2 * inset - 2 * leg;
    for (const s of [-1, 1]) {
      add(mapWood(new RoundedBoxGeometry(railX, 20, rail, 2, 1.5), "x", [0, 60 * s]), 0, s * (depth / 2 - inset - leg / 2), -thickness - rail / 2);
      add(mapWood(new RoundedBoxGeometry(20, railY, rail, 2, 1.5), "y", [0, 175 * s]), s * (width / 2 - inset - leg / 2), 0, -thickness - rail / 2);
    }
    const floor = new Mesh(new PlaneGeometry(width * 2, depth * 2.6), this.#floorMaterial);
    floor.position.z = -height;
    floor.renderOrder = -1;
    this.#furniture.add(floor);
  }

  /** The room has no floor to draw, only the soft shadow the table throws on it. */
  #paintFloor(color: string): void {
    this.#floorMaterial.map?.dispose();
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 256;
    const c = canvas.getContext("2d");
    if (c) {
      const g = c.createRadialGradient(128, 128, 10, 128, 128, 128);
      for (const [stop, alpha] of [[0, 0.42], [0.35, 0.32], [0.65, 0.12], [1, 0]]) g.addColorStop(stop, `${color} / ${alpha})`);
      c.fillStyle = g;
      c.fillRect(0, 0, 256, 256);
    }
    this.#floorMaterial.map = new CanvasTexture(canvas);
    this.#floorMaterial.map.colorSpace = "srgb";
    this.#floorMaterial.needsUpdate = true;
  }

  #buildMarks(): void {
    const mark = (geometry: BufferGeometry) => {
      const mesh = new Mesh(geometry, this.#markMaterial);
      mesh.renderOrder = 10;
      return mesh;
    };
    this.#thread.add(mark(new CylinderGeometry(1, 1, 1, 8, 1, true)), mark(new SphereGeometry(1, 16, 12)), mark(new SphereGeometry(1, 16, 12)));
    this.#arrow.add(mark(new CylinderGeometry(1, 1, 1, 10)), mark(new ConeGeometry(1, 1, 20)));
  }
}
