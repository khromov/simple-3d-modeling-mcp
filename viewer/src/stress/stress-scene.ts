/**
 * The three.js scene of the force test: the model with its held and loaded
 * faces, or the bent part coloured by load. Everything inside #root is in model
 * coordinates; #root puts the part on the grid, like the model view does.
 */

import {
  AlwaysDepth,
  BackSide,
  BufferAttribute,
  BufferGeometry,
  CanvasTexture,
  Color,
  ConeGeometry,
  CylinderGeometry,
  DirectionalLight,
  DoubleSide,
  EdgesGeometry,
  FrontSide,
  GridHelper,
  Group,
  HemisphereLight,
  LineBasicMaterial,
  LineLoop,
  LineSegments,
  MathUtils,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshPhongMaterial,
  MOUSE,
  Object3D,
  PerspectiveCamera,
  PlaneGeometry,
  Raycaster,
  RepeatWrapping,
  Scene,
  SphereGeometry,
  SRGBColorSpace,
  Triangle,
  Vector2,
  Vector3,
  WebGLRenderer,
} from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { loadColor } from "../../../src/lab/colors.js";
import type { FaceRegion, Side, StressField, Vec3 } from "../../../src/lab/types.js";
import { jumpTo } from "../lib/camera.js";
import type { ViewerMesh } from "../lib/mesh.js";

Object3D.DEFAULT_UP.set(0, 0, 1); // OpenSCAD is Z-up

export type PlaceKind = "hold" | "load";

export interface PlaceMark {
  id: string;
  kind: PlaceKind;
  region: FaceRegion;
  label: string;
  /** Loads: which way the arrow points. */
  force?: Vec3;
  /** Attached to a surface of the room: draw it there. */
  wall?: Side;
}

export type Preview = { kind: PlaceKind; wall?: Side; region?: FaceRegion; ring?: { at: Vec3; normal: Vec3; radius: number } };

/** What the pointer is on. */
export interface Hit {
  /** Model coordinates. In the result: on the part as drawn, bent. */
  at: Vec3;
  normal: Vec3;
  triangle: number;
  /** Relative to the viewport, px. */
  x: number;
  y: number;
}

export interface SpotValues {
  usage: number;
  stress: number;
  /** Instant movement, mm. */
  movement: number;
}

/** Matched to the tokens in app.css, like THEMES in lib/scene.ts. */
const THEMES = {
  light: {
    ground: 0x909090, edges: 0x161616, edgeOpacity: 0.6, ghost: 0x55524b, gridCenter: 0xa6a39d, gridLines: 0xd8d5cd,
    hold: "#2456b0", load: "#b8321c", under: "rgb(250 248 242 / 0.62)",
  },
  dark: {
    ground: 0x3a5478, edges: 0xf0f5fc, edgeOpacity: 0.7, ghost: 0xbccbe0, gridCenter: 0x768caa, gridLines: 0x375377,
    hold: "#8cc4ff", load: "#ff8f7d", under: "rgb(15 44 82 / 0.66)",
  },
} as const;

interface Label {
  element: HTMLElement;
  at: Vector3;
  /** Where the face it belongs to is, and which way that looks (zero: every way). */
  face?: { at: Vector3; normal: Vector3 };
  /** Belongs to something larger than the view: keep the tag inside it. */
  keepInside?: boolean;
}

/** A pointer that moved less than this between press and release was a click, not a drag. */
const CLICK_PX = 5;

/** Held faces are hatched like fixed ground in a technical drawing, loaded ones dotted: readable without colour. */
function pattern(kind: PlaceKind, ink: string, under: string): CanvasTexture {
  const size = 64;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const c = canvas.getContext("2d")!;
  c.fillStyle = under;
  c.fillRect(0, 0, size, size);
  c.fillStyle = c.strokeStyle = ink;
  if (kind === "hold") {
    c.lineWidth = 14;
    for (const x of [-size, 0, size]) {
      c.beginPath();
      c.moveTo(x - 8, size + 8);
      c.lineTo(x + size + 8, -8);
      c.stroke();
    }
  } else {
    for (const [x, y] of [[0, 0], [size, 0], [0, size], [size, size], [size / 2, size / 2]]) {
      c.beginPath();
      c.arc(x, y, 10, 0, 2 * Math.PI);
      c.fill();
    }
  }
  const texture = new CanvasTexture(canvas);
  texture.wrapS = texture.wrapT = RepeatWrapping;
  texture.colorSpace = SRGBColorSpace;
  texture.anisotropy = 4;
  return texture;
}

/** Thin, widely spaced hatching: the sign for a wall in a section drawing. */
function wallPattern(ink: string, under: string): CanvasTexture {
  const size = 64;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const c = canvas.getContext("2d")!;
  c.fillStyle = under;
  c.fillRect(0, 0, size, size);
  c.strokeStyle = ink;
  c.globalAlpha = 0.45;
  c.lineWidth = 3;
  for (const x of [-size, 0, size]) {
    c.beginPath();
    c.moveTo(x - 4, size + 4);
    c.lineTo(x + size + 4, -4);
    c.stroke();
  }
  const texture = new CanvasTexture(canvas);
  texture.wrapS = texture.wrapT = RepeatWrapping;
  texture.colorSpace = SRGBColorSpace;
  texture.anisotropy = 8;
  return texture;
}

/** Which way each surface of the room faces: toward the part. */
const WALLS: Record<Side, { axis: 0 | 1 | 2; end: "min" | "max"; normal: Vec3 }> = {
  bottom: { axis: 2, end: "min", normal: [0, 0, 1] },
  top: { axis: 2, end: "max", normal: [0, 0, -1] },
  left: { axis: 0, end: "min", normal: [1, 0, 0] },
  right: { axis: 0, end: "max", normal: [-1, 0, 0] },
  front: { axis: 1, end: "min", normal: [0, 1, 0] },
  back: { axis: 1, end: "max", normal: [0, -1, 0] },
};

/** A region as a mesh whose pattern repeats every `period` mm, projected along each triangle's main axis. */
function regionGeometry(region: FaceRegion, period: number): BufferGeometry {
  const p = Float32Array.from(region.positions);
  const uv = new Float32Array((p.length / 3) * 2);
  const t = new Triangle(), n = new Vector3();
  for (let i = 0; i < p.length; i += 9) {
    t.a.fromArray(p, i);
    t.b.fromArray(p, i + 3);
    t.c.fromArray(p, i + 6);
    t.getNormal(n);
    const [u, v] = Math.abs(n.z) > 0.7 ? [0, 1] : Math.abs(n.x) > Math.abs(n.y) ? [1, 2] : [0, 2];
    for (let k = 0; k < 3; k++) {
      uv[(i / 3 + k) * 2] = p[i + k * 3 + u] / period;
      uv[(i / 3 + k) * 2 + 1] = p[i + k * 3 + v] / period;
    }
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new BufferAttribute(p, 3));
  geometry.setAttribute("uv", new BufferAttribute(uv, 2));
  return geometry;
}

/** The point of the region an arrow should touch: near its centre, but really on the surface, on the side the force comes from. */
function anchor(region: FaceRegion, force: Vec3 | undefined): Vector3 {
  const target = new Vector3(...region.center);
  if (Math.hypot(...region.normal) < 0.5 && force) {
    // A closed wall has its centre inside the part. Aim from outside at the side facing the force.
    target.addScaledVector(new Vector3(...force).normalize(), -1e4);
  }
  const t = new Triangle(), q = new Vector3(), best = new Vector3();
  let distance = Infinity;
  for (let i = 0; i < region.positions.length; i += 9) {
    t.a.fromArray(region.positions, i);
    t.b.fromArray(region.positions, i + 3);
    t.c.fromArray(region.positions, i + 6);
    t.closestPointToPoint(target, q);
    const d = q.distanceToSquared(target);
    if (d < distance) {
      distance = d;
      best.copy(q);
    }
  }
  return best;
}

function disposeAll(root: Object3D): void {
  root.traverse((o) => (o as Mesh).geometry?.dispose());
  root.clear();
}

export class StressScene {
  readonly #scene = new Scene();
  readonly #camera = new PerspectiveCamera(40, 1, 0.1, 10000);
  readonly #renderer = new WebGLRenderer({ antialias: true, alpha: true });
  readonly #controls: OrbitControls;
  readonly #hemi = new HemisphereLight(0xffffff);
  readonly #key = new DirectionalLight(0xffffff);
  readonly #fill = new DirectionalLight(0xffffff, 0.5);
  readonly #raycaster = new Raycaster();

  readonly #root = new Group();
  readonly #setupGroup = new Group();
  readonly #places = new Group();
  readonly #preview = new Group();
  readonly #resultGroup = new Group();

  readonly #modelMaterial = new MeshPhongMaterial({
    vertexColors: true, flatShading: true, shininess: 30, specular: 0x1c1c1c, side: DoubleSide,
    polygonOffset: true, polygonOffsetFactor: 2, polygonOffsetUnits: 2, // keep edges and marked faces on top
  });
  /** Little shine, so that the colours stay close to the legend's. */
  readonly #fieldMaterial = new MeshPhongMaterial({ vertexColors: true, flatShading: true, shininess: 8, specular: 0x0a0a0a, side: DoubleSide });
  readonly #edgeMaterial = new LineBasicMaterial({ transparent: true });
  readonly #ghostMaterial = new LineBasicMaterial({ transparent: true, opacity: 0.55 });
  readonly #outlines = { hold: new LineBasicMaterial(), load: new LineBasicMaterial() };
  readonly #patterns = {
    hold: new MeshBasicMaterial({ transparent: true, side: DoubleSide, depthWrite: false }),
    load: new MeshBasicMaterial({ transparent: true, side: DoubleSide, depthWrite: false }),
  };
  /** A wall is solid seen from the part's side. From behind it is only a hint, so that it never hides the part. */
  readonly #wall = new MeshBasicMaterial({ transparent: true, side: FrontSide, depthWrite: false });
  readonly #wallBehind = new MeshBasicMaterial({ transparent: true, side: BackSide, depthWrite: false, opacity: 0.07 });
  readonly #arrow = new MeshPhongMaterial({ shininess: 10, specular: 0x111111 });
  /** Shows through the part where the arrow is behind or inside it. */
  readonly #arrowHidden = new MeshBasicMaterial({ transparent: true, opacity: 0.28, depthTest: false, depthWrite: false });
  readonly #spotMaterial = new MeshBasicMaterial({ depthFunc: AlwaysDepth, transparent: true });
  readonly #spotRing = new MeshBasicMaterial({ depthFunc: AlwaysDepth, transparent: true });

  /** The pointer moved over the part, or off it. At most once per frame. */
  onHover: (hit: Hit | null) => void = () => {};
  onPick: (hit: Hit) => void = () => {};
  readonly #reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");

  #dark = false;
  #container: HTMLElement | null = null;
  #modelColor = new Color("#ff8c00");
  #model: Mesh | null = null;
  #modelMask: Uint8Array | null = null;
  #modelColors: Float32Array | null = null;
  #ghostGeometry: EdgesGeometry | null = null;
  #grid: GridHelper | null = null;
  #gridSize = 200;
  /** Off while the part hangs on a wall or the ceiling: a grid under it would look like a floor. */
  #onFloor = true;
  /** Half the part's diagonal, mm. */
  #radius = 50;
  #home: { position: Vector3; target: Vector3 } | null = null;

  #field: StressField | null = null;
  #fieldMesh: Mesh | null = null;
  #spot: { mesh: Mesh; vertex: number } | null = null;
  /** Drawn movement = this × the instant movement; glides toward #bendTarget. */
  #bend = 1;
  #bendTarget = 1;

  #labels: Label[] = [];
  #spotLabel: Label | null = null;
  #pointer: { x: number; y: number } | null = null;
  #pointerMoved = false;
  /** Something changed since the last frame, which is not drawn again otherwise. */
  #dirty = true;
  #press: { x: number; y: number } | null = null;

  constructor() {
    this.#renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    this.#renderer.setClearColor(0x000000, 0); // the page's paper shows through
    const canvas = this.#renderer.domElement;
    canvas.setAttribute("role", "img");
    this.#controls = new OrbitControls(this.#camera, canvas);
    this.#controls.enableDamping = true;
    this.#controls.mouseButtons = { LEFT: MOUSE.ROTATE, MIDDLE: MOUSE.PAN, RIGHT: MOUSE.PAN };
    this.#controls.addEventListener("change", () => (this.#dirty = true)); // the camera moved
    // The browser can take the graphics card away for a moment, and gives back an empty canvas.
    canvas.addEventListener("webglcontextrestored", () => (this.#dirty = true));
    canvas.addEventListener("mousedown", (e) => {
      if (e.button === 1) e.preventDefault(); // no autoscroll
    });
    canvas.addEventListener("pointerdown", (e) => {
      this.#press = e.button === 0 && e.isPrimary ? { x: e.clientX, y: e.clientY } : null;
    });
    canvas.addEventListener("pointermove", (e) => {
      this.#pointer = e.buttons === 0 ? { x: e.offsetX, y: e.offsetY } : null; // not while turning the view
      this.#pointerMoved = true;
    });
    canvas.addEventListener("pointerleave", () => {
      this.#pointer = null;
      this.#pointerMoved = true;
    });
    canvas.addEventListener("pointerup", (e) => {
      const press = this.#press;
      this.#press = null;
      if (!press || Math.hypot(e.clientX - press.x, e.clientY - press.y) > CLICK_PX) return;
      const hit = this.#hit(e.offsetX, e.offsetY);
      if (hit) this.onPick(hit);
    });

    this.#hemi.position.set(0, 0, 1);
    this.#scene.add(this.#hemi, this.#key, this.#fill, this.#root);
    this.#setupGroup.add(this.#places, this.#preview);
    this.#root.add(this.#setupGroup, this.#resultGroup);
    this.#resultGroup.visible = false;
    this.#applyTheme();
  }

  /** Puts the canvas into `container`, sizes it to fit and starts rendering. Returns the undo. */
  mount(container: HTMLElement): () => void {
    this.#container = container;
    container.prepend(this.#renderer.domElement);
    const resize = () => {
      const w = container.clientWidth, h = container.clientHeight;
      if (!w || !h) return;
      this.#camera.aspect = w / h;
      // Lens shift: centre the part in the space above the toolbar.
      this.#camera.setViewOffset(w, h, 0, Math.round(Math.min(36, h * 0.05)), w, h);
      this.#renderer.setSize(w, h);
      this.#dirty = true;
    };
    const observer = new ResizeObserver(resize);
    observer.observe(container);
    resize();
    this.#dirty = true;
    this.#renderer.setAnimationLoop(() => this.#frame());
    return () => {
      observer.disconnect();
      if (this.#container !== container) return; // already moved on to the next version's viewport
      this.#renderer.setAnimationLoop(null);
      this.#renderer.domElement.remove();
      this.#container = null;
    };
  }

  setTheme(dark: boolean): void {
    if (dark === this.#dark) return;
    this.#dark = dark;
    this.#applyTheme();
  }

  setDescription(text: string): void {
    this.#renderer.domElement.setAttribute("aria-label", text);
  }

  setPicking(on: boolean): void {
    this.#renderer.domElement.style.cursor = on ? "crosshair" : "";
  }

  setModelColor(hex: string): void {
    this.#modelColor = new Color(hex);
    this.#paintModel();
    this.#dirty = true;
  }

  resetView(): void {
    if (this.#home) jumpTo(this.#controls, this.#camera, this.#home);
  }

  /** Length of the part's diagonal, mm. */
  get diagonal(): number {
    return this.#radius * 2;
  }

  /** Replaces the model. Keeps the camera unless the size changed a lot. */
  loadModel(data: ViewerMesh): void {
    this.hideField();
    this.setPlaces([]);
    this.setPreview(null);
    if (this.#model) {
      this.#setupGroup.remove(this.#model);
      this.#model.geometry.dispose();
      this.#setupGroup.children.filter((c) => c instanceof LineSegments).forEach((c) => c.removeFromParent());
      this.#ghostGeometry?.dispose();
    }
    const geometry = new BufferGeometry();
    geometry.setAttribute("position", new BufferAttribute(data.positions, 3));
    this.#modelColors = data.colors.slice(); // the model view paints into its own copy
    geometry.setAttribute("color", new BufferAttribute(this.#modelColors, 3));
    geometry.computeBoundingBox();
    this.#modelMask = data.defaultMask;
    this.#model = new Mesh(geometry, this.#modelMaterial);
    this.#paintModel();
    this.#ghostGeometry = new EdgesGeometry(geometry, 35);
    this.#setupGroup.add(this.#model, new LineSegments(this.#ghostGeometry, this.#edgeMaterial));

    const box = geometry.boundingBox!;
    const center = box.getCenter(new Vector3()), size = box.getSize(new Vector3());
    this.#root.position.set(-center.x, -center.y, -box.min.z);
    const before = this.#home ? this.#radius : 0;
    this.#radius = Math.max(size.length() / 2, 0.5);
    this.#gridSize = Math.max(50, Math.ceil((Math.max(size.x, size.y) * 2) / 50) * 50);
    this.#rebuildGrid();

    const target = new Vector3(0, 0, size.z / 2);
    const distance = (this.#radius / Math.sin(MathUtils.degToRad(this.#camera.fov / 2))) * 1.35;
    this.#home = { position: target.clone().addScaledVector(new Vector3(0.62, -0.95, 0.65).normalize(), distance), target };
    this.#camera.near = this.#radius / 100;
    this.#camera.far = this.#radius * 100;
    this.#camera.updateProjectionMatrix();
    const ratio = before ? this.#radius / before : 0;
    if (ratio < 0.6 || ratio > 1.6) this.resetView();
    this.#key.position.set(this.#radius * 2, -this.#radius * 3, this.#radius * 4);
    this.#fill.position.set(-this.#radius * 3, this.#radius * 2, -this.#radius);
    this.#dirty = true;
  }

  /** Marks the held and loaded faces. `highlight` is the place whose list entry is pointed at. */
  setPlaces(places: PlaceMark[], highlight: string | null = null): void {
    this.#dirty = true;
    disposeAll(this.#places);
    for (const { element } of this.#labels) element.remove();
    this.#labels = [];
    const walls = places.flatMap((p) => p.wall ?? []);
    this.#onFloor = walls.length === 0 || walls.includes("bottom");
    this.#stage(this.#field !== null);
    for (const place of places) {
      const strong = place.id === highlight;
      this.#places.add(...this.#regionObjects(place.kind, place.region, strong ? 0.6 : 1));
      if (place.wall) {
        const { objects, labelAt } = this.#wallObjects(place.wall);
        this.#places.add(...objects);
        this.#labels.push({ ...this.#label(place.label, `hold${strong ? " strong" : ""}`, labelAt), keepInside: true });
        continue;
      }
      const touch = anchor(place.region, place.force);
      let labelAt = touch;
      if (place.force && Math.hypot(...place.force) > 0) labelAt = this.#addArrow(touch, place.force, place.region.normal, strong);
      const face = { at: touch, normal: new Vector3(...place.region.normal) };
      this.#labels.push({ ...this.#label(place.label, `${place.kind}${strong ? " strong" : ""}`, labelAt), face });
    }
    for (const { element } of this.#labels) element.hidden = this.#field !== null; // the result has a label of its own
  }

  /** What a click would select. */
  setPreview(preview: Preview | null): void {
    this.#dirty = true;
    disposeAll(this.#preview);
    if (!preview) return;
    if (preview.wall) this.#preview.add(...this.#wallObjects(preview.wall).objects);
    if (preview.region) this.#preview.add(...this.#regionObjects(preview.kind, preview.region, 1.4));
    if (preview.ring) {
      const { at, normal, radius } = preview.ring;
      const points = Array.from({ length: 48 }, (_, i) => new Vector3(Math.cos((i / 24) * Math.PI) * radius, Math.sin((i / 24) * Math.PI) * radius, 0));
      const ring = new LineLoop(new BufferGeometry().setFromPoints(points), this.#outlines[preview.kind]);
      ring.quaternion.setFromUnitVectors(new Vector3(0, 0, 1), new Vector3(...normal));
      ring.position.set(...at).addScaledVector(new Vector3(...normal), this.#radius * 0.004);
      this.#preview.add(ring);
    }
  }

  /** Shows the bent part instead of the setup. `weakest` is in model coordinates, before bending. */
  showField(field: StressField, scale: number, weakest: Vec3, bend: number): void {
    this.hideField();
    const vertices = field.positions.length / 3;
    const geometry = new BufferGeometry();
    geometry.setAttribute("position", new BufferAttribute(new Float32Array(field.positions), 3));
    const colors = new Float32Array(vertices * 3);
    const c = new Color();
    for (let v = 0; v < vertices; v++) {
      const [r, g, b] = loadColor(field.usage[v], scale);
      c.setRGB(r / 255, g / 255, b / 255, SRGBColorSpace).toArray(colors, v * 3);
    }
    geometry.setAttribute("color", new BufferAttribute(colors, 3));
    geometry.setIndex(new BufferAttribute(field.indices, 1));
    this.#field = field;
    this.#fieldMesh = new Mesh(geometry, this.#fieldMaterial);
    // Where the part was before it bent.
    if (this.#ghostGeometry) this.#resultGroup.add(new LineSegments(this.#ghostGeometry, this.#ghostMaterial));

    let vertex = 0, nearest = Infinity;
    for (let v = 0; v < vertices; v++) {
      const d = Math.hypot(field.positions[v * 3] - weakest[0], field.positions[v * 3 + 1] - weakest[1], field.positions[v * 3 + 2] - weakest[2]);
      if (d < nearest) {
        nearest = d;
        vertex = v;
      }
    }
    const spot = new Mesh(new SphereGeometry(this.#radius * 0.018, 20, 12), this.#spotMaterial);
    const rim = new Mesh(new SphereGeometry(this.#radius * 0.028, 20, 12), this.#spotRing);
    rim.renderOrder = 10;
    spot.renderOrder = 11;
    spot.add(rim);
    this.#spot = { mesh: spot, vertex };
    this.#spotLabel = this.#label("Weakest spot", "spot", new Vector3());
    this.#resultGroup.add(this.#fieldMesh, spot);
    this.#bend = this.#reducedMotion.matches ? bend : 0;
    this.#bendTarget = bend;
    this.#applyBend();
    this.#setupGroup.visible = false;
    this.#resultGroup.visible = true;
    this.#stage(true);
    for (const { element } of this.#labels) element.hidden = true;
  }

  hideField(): void {
    this.#dirty = true;
    this.#setupGroup.visible = true;
    this.#resultGroup.visible = false;
    this.#stage(false);
    if (!this.#field) return;
    this.#fieldMesh?.geometry.dispose();
    this.#spot?.mesh.traverse((o) => (o as Mesh).geometry?.dispose());
    this.#resultGroup.clear(); // the ghost's geometry belongs to the model
    this.#spotLabel?.element.remove();
    this.#field = this.#fieldMesh = this.#spot = this.#spotLabel = null;
  }

  /** How many times the instant movement to draw: exaggeration × sag. */
  setBend(bend: number): void {
    this.#bendTarget = bend;
    if (this.#reducedMotion.matches) this.#bend = bend;
    if (this.#reducedMotion.matches && this.#field) this.#applyBend();
  }

  /** The result at a spot the pointer hit. */
  valuesAt(hit: Hit): SpotValues | null {
    const field = this.#field, mesh = this.#fieldMesh;
    if (!field || !mesh) return null;
    const drawn = mesh.geometry.getAttribute("position") as BufferAttribute;
    const corners = [0, 1, 2].map((k) => field.indices[hit.triangle * 3 + k]);
    const [a, b, c] = corners.map((v) => new Vector3().fromBufferAttribute(drawn, v));
    const weights = Triangle.getBarycoord(new Vector3(...hit.at), a, b, c, new Vector3())?.toArray();
    if (!weights) return null;
    const mix = (value: (vertex: number) => number) => corners.reduce((sum, v, k) => sum + weights[k] * value(v), 0);
    return {
      usage: mix((v) => field.usage[v]),
      stress: mix((v) => field.stress[v]),
      movement: mix((v) => Math.hypot(field.displacement[v * 3], field.displacement[v * 3 + 1], field.displacement[v * 3 + 2])),
    };
  }

  dispose(): void {
    this.#renderer.setAnimationLoop(null);
    this.hideField();
    disposeAll(this.#places);
    disposeAll(this.#preview);
    this.#model?.geometry.dispose();
    this.#ghostGeometry?.dispose();
    this.#grid?.dispose();
    this.#controls.dispose();
    for (const kind of ["hold", "load"] as const) {
      this.#patterns[kind].map?.dispose();
      this.#patterns[kind].dispose();
      this.#outlines[kind].dispose();
    }
    this.#wall.map?.dispose();
    for (const m of [this.#wall, this.#wallBehind, this.#modelMaterial, this.#fieldMaterial, this.#edgeMaterial, this.#ghostMaterial, this.#arrow, this.#arrowHidden, this.#spotMaterial, this.#spotRing]) m.dispose();
    this.#renderer.dispose();
    // dispose() keeps the WebGL context; release it so that switching modes doesn't pile them up.
    this.#renderer.forceContextLoss();
  }

  // -- Per frame --------------------------------------------------------------

  #frame(): void {
    this.#controls.update();
    if (this.#field && this.#bend !== this.#bendTarget) {
      const gap = this.#bendTarget - this.#bend;
      this.#bend = Math.abs(gap) < 0.005 * Math.max(1e-6, Math.abs(this.#bendTarget)) ? this.#bendTarget : this.#bend + gap * 0.18;
      this.#applyBend();
    }
    if (this.#pointerMoved) {
      this.#pointerMoved = false;
      this.onHover(this.#pointer && this.#hit(this.#pointer.x, this.#pointer.y));
    }
    if (!this.#dirty) return;
    this.#dirty = false;
    this.#renderer.render(this.#scene, this.#camera);
    this.#placeLabels();
  }

  #hit(x: number, y: number): Hit | null {
    const container = this.#container;
    const mesh = this.#fieldMesh ?? this.#model;
    if (!container || !mesh) return null;
    this.#raycaster.setFromCamera(new Vector2((x / container.clientWidth) * 2 - 1, 1 - (y / container.clientHeight) * 2), this.#camera);
    const hit = this.#raycaster.intersectObject(mesh, false)[0];
    if (!hit?.face || hit.faceIndex == null) return null;
    return { at: this.#root.worldToLocal(hit.point).toArray() as Vec3, normal: hit.face.normal.toArray() as Vec3, triangle: hit.faceIndex, x, y };
  }

  #applyBend(): void {
    const field = this.#field!, geometry = this.#fieldMesh!.geometry;
    const position = geometry.getAttribute("position") as BufferAttribute;
    const drawn = position.array;
    for (let i = 0; i < drawn.length; i++) drawn[i] = field.positions[i] + this.#bend * field.displacement[i];
    position.needsUpdate = true;
    geometry.computeBoundingSphere(); // for the raycaster
    const spot = this.#spot!;
    spot.mesh.position.fromBufferAttribute(position, spot.vertex);
    this.#spotLabel!.at.copy(spot.mesh.position);
    this.#dirty = true;
  }

  #placeLabels(): void {
    const container = this.#container;
    if (!container) return;
    const w = container.clientWidth, h = container.clientHeight;
    const v = new Vector3();
    const put = ({ element, at, face, keepInside }: Label) => {
      v.copy(at).add(this.#root.position).project(this.#camera);
      let x = ((v.x + 1) / 2) * w, y = ((1 - v.y) / 2) * h;
      if (keepInside) {
        // The tag hangs above its point, centred on it.
        x = MathUtils.clamp(x, 60, w - 60);
        y = MathUtils.clamp(y, 50, h - 90);
      }
      element.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
      element.hidden = v.z > 1;
      // On the far side of the part: the tag would otherwise seem to belong to what is in front.
      if (face) element.classList.toggle("behind", v.copy(this.#camera.position).sub(this.#root.position).sub(face.at).dot(face.normal) < 0);
    };
    if (this.#spotLabel) put(this.#spotLabel);
    else this.#labels.forEach(put);
  }

  // -- Pieces -----------------------------------------------------------------

  #regionObjects(kind: PlaceKind, region: FaceRegion, density: number): Object3D[] {
    // Small patches get a finer pattern, so that it still reads as one.
    const geometry = regionGeometry(region, Math.min(this.#radius * 0.07, Math.sqrt(region.area) / 3.5) * density);
    return [new Mesh(geometry, this.#patterns[kind]), new LineSegments(new EdgesGeometry(geometry, 40), this.#outlines[kind])];
  }

  /** The floor, a wall or the ceiling right where the part touches it. `labelAt` is on its edge, clear of the part. */
  #wallObjects(side: Side): { objects: Object3D[]; labelAt: Vector3 } {
    const { axis, end, normal } = WALLS[side];
    const box = this.#model!.geometry.boundingBox!;
    const size = box.getSize(new Vector3()), center = box.getCenter(new Vector3());
    const margin = this.#radius * 0.4;
    const [u, v] = ([[1, 2], [0, 2], [0, 1]] as const)[axis];
    const width = size.getComponent(u) + 2 * margin, height = size.getComponent(v) + 2 * margin;
    // A plane whose own X and Y run along the other two axes, a hair outside the part.
    const at = center.setComponent(axis, box[end].getComponent(axis) - normal[axis] * this.#radius * 0.004);
    const x = new Vector3().setComponent(u, 1), y = new Vector3().setComponent(v, 1), z = new Vector3(...normal);
    if (x.clone().cross(y).dot(z) < 0) x.negate();
    const geometry = new PlaneGeometry(width, height);
    const uv = geometry.getAttribute("uv") as BufferAttribute;
    const period = this.#radius * 0.13;
    for (let i = 0; i < uv.count; i++) uv.setXY(i, (uv.getX(i) * width) / period, (uv.getY(i) * height) / period);
    geometry.applyMatrix4(new Matrix4().makeBasis(x, y, z).setPosition(at));
    const labelAt = at.clone();
    if (axis === 2) labelAt.y -= height / 2;
    else labelAt.z += height / 2;
    return { objects: [new Mesh(geometry, this.#wall), new Mesh(geometry, this.#wallBehind), new LineSegments(new EdgesGeometry(geometry), this.#outlines.hold)], labelAt };
  }

  /** Draws a force at a point; pushes end at the surface, pulls start there. Returns where its label goes. */
  #addArrow(touch: Vector3, force: Vec3, normal: Vec3, strong: boolean): Vector3 {
    const length = this.#radius * 0.42, thick = this.#radius * (strong ? 0.022 : 0.015);
    const direction = new Vector3(...force).normalize();
    const pulls = direction.dot(new Vector3(...normal)) > 0.1;
    const tail = pulls ? touch.clone() : touch.clone().addScaledVector(direction, -length);
    const head = length * 0.32;
    const shaft = new CylinderGeometry(thick, thick, length - head, 16).translate(0, (length - head) / 2, 0);
    const tip = new ConeGeometry(thick * 2.8, head, 24).translate(0, length - head / 2, 0);
    const arrow = new Group();
    for (const geometry of [shaft, tip]) arrow.add(new Mesh(geometry, this.#arrow), new Mesh(geometry, this.#arrowHidden));
    arrow.quaternion.setFromUnitVectors(new Vector3(0, 1, 0), direction);
    arrow.position.copy(tail);
    this.#places.add(arrow);
    return pulls ? tail.clone().addScaledVector(direction, length) : tail;
  }

  /** Styled by ForceTest.svelte (.scene-label). */
  #label(text: string, kind: string, at: Vector3): Label {
    const element = document.createElement("div");
    element.className = `scene-label ${kind}`;
    const inner = document.createElement("span");
    inner.textContent = text;
    element.append(inner);
    this.#container?.append(element);
    return { element, at };
  }

  /** Setup or result. The result gets flatter, neutral light: its colours have to match the legend, also on shaded sides. */
  #stage(result: boolean): void {
    if (this.#grid) this.#grid.visible = !result && this.#onFloor; // a part that sags below it would be crossed by its lines
    this.#hemi.intensity = result ? 2.5 : 1.6;
    this.#key.intensity = result ? 0.8 : 1.4;
    this.#hemi.groundColor.set(result ? 0xc4c0b8 : this.#dark ? THEMES.dark.ground : THEMES.light.ground);
  }

  #applyTheme(): void {
    const t = this.#dark ? THEMES.dark : THEMES.light;
    this.#stage(this.#field !== null);
    this.#edgeMaterial.color.set(t.edges);
    this.#edgeMaterial.opacity = t.edgeOpacity;
    this.#ghostMaterial.color.set(t.ghost);
    for (const kind of ["hold", "load"] as const) {
      this.#outlines[kind].color.set(t[kind]);
      this.#patterns[kind].map?.dispose();
      this.#patterns[kind].map = pattern(kind, t[kind], t.under);
      this.#patterns[kind].needsUpdate = true;
    }
    this.#wall.map?.dispose();
    this.#wall.map = wallPattern(t.hold, t.under);
    this.#wall.needsUpdate = true;
    this.#wallBehind.color.set(t.hold);
    this.#arrow.color.set(t.load);
    this.#arrowHidden.color.set(t.load);
    this.#spotMaterial.color.set(t.edges);
    this.#spotRing.color.set(this.#dark ? 0x143560 : 0xf3efe6);
    this.#rebuildGrid();
    this.#dirty = true;
  }

  #rebuildGrid(): void {
    if (this.#grid) {
      this.#scene.remove(this.#grid);
      this.#grid.dispose();
    }
    const t = this.#dark ? THEMES.dark : THEMES.light;
    this.#grid = new GridHelper(this.#gridSize, Math.min(100, Math.round(this.#gridSize / 10)), t.gridCenter, t.gridLines);
    this.#grid.rotation.x = Math.PI / 2; // XY plane
    this.#grid.visible = this.#field === null && this.#onFloor;
    this.#scene.add(this.#grid);
  }

  #paintModel(): void {
    const mask = this.#modelMask, colors = this.#modelColors;
    if (!this.#model || !mask || !colors) return;
    for (let t = 0; t < mask.length; t++) {
      if (!mask[t]) continue;
      for (let k = 0; k < 3; k++) this.#modelColor.toArray(colors, t * 9 + k * 3);
    }
    this.#model.geometry.getAttribute("color").needsUpdate = true;
  }
}
