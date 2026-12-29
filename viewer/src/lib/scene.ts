/**
 * The three.js scene: model, edges, grid, axes, lights and orbit camera.
 * OpenSCAD is Z-up, so the scene is too.
 */

import {
  BufferAttribute,
  BufferGeometry,
  Color,
  ConeGeometry,
  CylinderGeometry,
  DirectionalLight,
  DoubleSide,
  EdgesGeometry,
  GridHelper,
  Group,
  HemisphereLight,
  LineBasicMaterial,
  LineSegments,
  MathUtils,
  Mesh,
  MeshBasicMaterial,
  MeshPhongMaterial,
  MOUSE,
  Object3D,
  PerspectiveCamera,
  Scene,
  Vector3,
  WebGLRenderer,
} from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { jumpTo } from "./camera.js";
import type { ViewerMesh } from "./mesh.js";

Object3D.DEFAULT_UP.set(0, 0, 1); // OpenSCAD is Z-up

/**
 * Line colours per theme. The canvas is transparent and the page paints the
 * paper behind it, so these are matched to the tokens in app.css: ink on
 * paper (#f3efe6) for light, white on blueprint blue (#143560) for dark.
 */
const THEMES = {
  light: {
    ground: 0x909090,
    edges: { color: 0x161616, opacity: 0.6 },
    grid: { center: 0xa6a39d, lines: 0xd8d5cd },
    axes: [0xd63c26, 0x2e8b4f, 0x2456b0],
  },
  dark: {
    ground: 0x3a5478,
    edges: { color: 0xf0f5fc, opacity: 0.7 },
    grid: { center: 0x768caa, lines: 0x375377 },
    axes: [0xff5a45, 0x2fd27a, 0x5ba3ff],
  },
} as const;

/** Per axis: the solid arrow, and its "hidden line" twin that shows faintly through the model. */
interface AxisMaterials {
  solid: MeshBasicMaterial;
  hidden: MeshBasicMaterial;
}

/**
 * X, Y and Z arrows of unit length (scaled to each model): a shaft and a cone
 * tip each, flat-coloured like ink. Lines would be 1px wide on most GPUs.
 * Where the model is in front of an arrow, its hidden twin draws it faintly,
 * as a technical drawing shows hidden edges.
 */
function buildAxes(materials: AxisMaterials[]): Group {
  const shaft = new CylinderGeometry(0.009, 0.009, 0.86, 12).translate(0, 0.43, 0); // along +Y
  const tip = new ConeGeometry(0.035, 0.14, 20).translate(0, 0.93, 0);
  const group = new Group();
  // Turn +Y onto +X, +Y and +Z.
  [[0, 0, -Math.PI / 2], [0, 0, 0], [Math.PI / 2, 0, 0]].forEach(([x, y, z], i) => {
    for (const geometry of [shaft, tip]) {
      for (const material of [materials[i].solid, materials[i].hidden]) {
        const arrow = new Mesh(geometry, material);
        arrow.rotation.set(x, y, z);
        group.add(arrow);
      }
    }
  });
  group.visible = false;
  return group;
}

export class ViewerScene {
  readonly #scene = new Scene();
  readonly #camera = new PerspectiveCamera(40, 1, 0.1, 10000);
  readonly #renderer = new WebGLRenderer({ antialias: true, alpha: true });
  readonly #controls: OrbitControls;
  readonly #hemi = new HemisphereLight(0xffffff, 0x404060, 1.2);
  readonly #key = new DirectionalLight(0xffffff, 1.6);
  readonly #fill = new DirectionalLight(0x8899ff, 0.5);
  readonly #material = new MeshPhongMaterial({
    vertexColors: true, flatShading: true, shininess: 40, specular: 0x222222, side: DoubleSide,
    polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1, // keep edge lines on top
  });
  readonly #edgeMaterial = new LineBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.45 });
  readonly #axisMaterials: AxisMaterials[] = [0, 1, 2].map(() => ({
    solid: new MeshBasicMaterial(),
    // Transparent, so it draws after the model; without a depth test, it shows through it.
    hidden: new MeshBasicMaterial({ transparent: true, opacity: 0.3, depthTest: false, depthWrite: false }),
  }));
  readonly #axes = buildAxes(this.#axisMaterials);

  #dark = true;
  #showEdges = true;
  #showGrid = true;
  #modelColor = new Color("#ff8c00");
  #grid: GridHelper | null = null;
  #gridSize = 200;
  #mesh: Mesh | null = null;
  #edges: LineSegments | null = null;
  /** Other objects shown with the model, placed like it. */
  readonly #objects = new Group();
  /** Per triangle: 1 = painted with the model colour. */
  #defaultMask: Uint8Array | null = null;
  #home: { position: Vector3; target: Vector3 } | null = null;
  #lastRadius = 0;
  #swipeScrolls = false;
  /** Something changed since the last frame. Nothing is drawn otherwise: a chat can have many of these open at once. */
  #dirty = true;
  readonly #onContextLost: (() => void) | undefined;

  /**
   * `onAutoRotateStop` runs when a drag, touch or scroll turns auto-rotate off. `onContextLost` runs when the
   * canvas is on screen but the browser has taken its WebGL context, and only a new scene can draw again:
   * a page and its frames get about 16 of them, and the oldest one goes first.
   */
  constructor({ onAutoRotateStop, onContextLost }: { onAutoRotateStop?: () => void; onContextLost?: () => void } = {}) {
    this.#onContextLost = onContextLost;
    this.#renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    this.#renderer.setClearColor(0x000000, 0); // the page's paper shows through
    this.#controls = new OrbitControls(this.#camera, this.#renderer.domElement);
    this.#controls.enableDamping = true;
    this.#controls.autoRotateSpeed = 1.5;
    this.#controls.addEventListener("change", () => (this.#dirty = true)); // the camera moved, by hand or by itself
    // Middle-drag pans, like right-drag (the scroll wheel already zooms), as in most CAD tools.
    this.#controls.mouseButtons = { LEFT: MOUSE.ROTATE, MIDDLE: MOUSE.PAN, RIGHT: MOUSE.PAN };
    // The browser can take the graphics card away for a moment, and gives back an empty canvas.
    this.#renderer.domElement.addEventListener("webglcontextrestored", () => (this.#dirty = true));
    // Keep the browser's middle-click autoscroll from starting as well.
    this.#renderer.domElement.addEventListener("mousedown", (e) => {
      if (e.button === 1) e.preventDefault();
    });
    // A swipe turns the model a little before the browser takes it over to scroll the page. Undo that.
    let before: { position: Vector3; target: Vector3 } | null = null;
    this.#renderer.domElement.addEventListener("pointerdown", (e) => {
      if (e.isPrimary) before = { position: this.#camera.position.clone(), target: this.#controls.target.clone() };
    });
    this.#renderer.domElement.addEventListener("pointercancel", () => {
      if (before && this.#swipeScrolls) jumpTo(this.#controls, this.#camera, before);
    });
    // Taking hold of the model hands the camera back to the user.
    this.#controls.addEventListener("start", () => {
      if (!this.#controls.autoRotate) return;
      this.#controls.autoRotate = false;
      onAutoRotateStop?.();
    });
    this.#hemi.position.set(0, 0, 1);
    this.#scene.add(this.#hemi, this.#key, this.#fill, this.#axes, this.#objects);
    this.#applyTheme();
  }

  /** Puts the canvas into `container`, sizes it to fit and starts rendering. Returns the undo. */
  mount(container: HTMLElement): () => void {
    container.appendChild(this.#renderer.domElement);
    const resize = () => {
      const w = container.clientWidth, h = container.clientHeight;
      if (!w || !h) return;
      this.#camera.aspect = w / h;
      // Lens shift: the picture moves up to centre the model in the space above the
      // toolbar, while the camera still orbits the model's centre.
      this.#camera.setViewOffset(w, h, 0, Math.round(Math.min(36, h * 0.05)), w, h);
      this.#renderer.setSize(w, h);
      this.#dirty = true;
    };
    const observer = new ResizeObserver(resize);
    observer.observe(container);
    resize();
    const draw = () => {
      this.#controls.update();
      if (!this.#dirty) return;
      this.#dirty = false;
      this.#renderer.render(this.#scene, this.#camera);
    };
    this.#renderer.setAnimationLoop(draw);
    // Nothing is drawn while the canvas is scrolled out of sight, as most are in a long chat.
    let onScreen = true;
    const visibility = new IntersectionObserver((entries) => {
      onScreen = entries.at(-1)!.isIntersecting;
      this.#dirty = true; // the browser may have dropped the picture meanwhile
      this.#renderer.setAnimationLoop(onScreen ? draw : null);
      if (onScreen && this.#renderer.getContext().isContextLost()) this.#onContextLost?.();
    });
    visibility.observe(container);
    const contextLost = () => {
      if (onScreen) this.#onContextLost?.();
    };
    this.#renderer.domElement.addEventListener("webglcontextlost", contextLost);
    return () => {
      this.#renderer.setAnimationLoop(null);
      observer.disconnect();
      visibility.disconnect();
      this.#renderer.domElement.removeEventListener("webglcontextlost", contextLost);
      this.#renderer.domElement.remove();
    };
  }

  setTheme(dark: boolean): void {
    if (dark === this.#dark) return;
    this.#dark = dark;
    this.#applyTheme();
  }

  setEdges(visible: boolean): void {
    this.#showEdges = visible;
    this.#dirty = true;
    if (this.#edges) this.#edges.visible = visible;
    for (const o of this.#objects.children) if (o instanceof LineSegments) o.visible = visible;
  }

  setWireframe(on: boolean): void {
    this.#material.wireframe = on;
    this.#dirty = true;
  }

  /** Whether scrolling zooms. If not, it scrolls the page. */
  setZoom(on: boolean): void {
    this.#controls.enableZoom = on;
  }

  /** Whether a swipe up or down scrolls the page. Sideways still turns the model, and two fingers zoom. */
  setSwipeScrolls(on: boolean): void {
    this.#swipeScrolls = on;
    this.#renderer.domElement.style.touchAction = on ? "pan-y" : "none"; // OrbitControls sets "none"
  }

  setAutoRotate(on: boolean): void {
    this.#controls.autoRotate = on;
  }

  /** Shows or hides the grid and the axes. */
  setGrid(visible: boolean): void {
    this.#showGrid = visible;
    this.#dirty = true;
    if (this.#grid) this.#grid.visible = visible;
    this.#axes.visible = visible && this.#mesh !== null;
  }

  /** Colour for parts without color(). */
  setModelColor(hex: string): void {
    this.#modelColor = new Color(hex);
    this.#paintColors();
    this.#dirty = true;
  }

  resetView(): void {
    if (this.#home) jumpTo(this.#controls, this.#camera, this.#home);
  }

  /** Replaces the model. Keeps the camera unless the model's size changed a lot. */
  load(data: ViewerMesh): void {
    const geo = new BufferGeometry();
    geo.setAttribute("position", new BufferAttribute(data.positions, 3));
    geo.setAttribute("color", new BufferAttribute(data.colors, 3));
    geo.computeVertexNormals();
    geo.computeBoundingBox();

    const hadModel = this.#mesh !== null;
    this.#removeModel();
    this.#defaultMask = data.defaultMask;
    const mesh = new Mesh(geo, this.#material);
    this.#mesh = mesh;
    this.#paintColors();
    const box = geo.boundingBox!;
    const c = box.getCenter(new Vector3());
    // Sit the model on the grid, centred in X/Y.
    const offset = new Vector3(-c.x, -c.y, -box.min.z);
    mesh.position.copy(offset);
    this.#objects.position.copy(offset);
    this.#scene.add(mesh);
    const edges = new LineSegments(new EdgesGeometry(geo, 35), this.#edgeMaterial);
    edges.position.copy(offset);
    edges.visible = this.#showEdges;
    this.#edges = edges;
    this.#scene.add(edges);

    const size = box.getSize(new Vector3());
    const radius = Math.max(size.length() / 2, 0.5);
    this.#rebuildGrid(Math.max(50, Math.ceil((Math.max(size.x, size.y) * 2) / 50) * 50));
    // From just outside the model's -X/-Y corner, so the arrows don't hide along its bottom edges.
    const axisLength = Math.max(size.x, size.y, size.z) * 0.6;
    const margin = Math.max(size.x, size.y) * 0.08;
    this.#axes.scale.setScalar(axisLength);
    this.#axes.position.set(offset.x + box.min.x - margin, offset.y + box.min.y - margin, 0.009 * axisLength);
    this.#axes.visible = this.#showGrid;

    const target = new Vector3(0, 0, size.z / 2);
    const d = (radius / Math.sin(MathUtils.degToRad(this.#camera.fov / 2))) * 1.3;
    const dir = new Vector3(0.62, -0.95, 0.65).normalize();
    this.#home = { position: target.clone().addScaledVector(dir, d), target };
    this.#camera.near = radius / 100;
    this.#camera.far = radius * 100;
    this.#camera.updateProjectionMatrix();
    // Keep the user's camera while iterating on similar-sized models; re-frame on big size changes.
    const ratio = this.#lastRadius ? radius / this.#lastRadius : 0;
    if (!hadModel || ratio > 1.6 || ratio < 0.6) this.resetView();
    this.#lastRadius = radius;
    this.#key.position.set(radius * 2, -radius * 3, radius * 4);
    this.#fill.position.set(-radius * 3, radius * 2, -radius);
    this.#dirty = true;
  }

  /** Shows other objects with the model, in its coordinates. They have their own colours and do not affect the framing. */
  setObjects(meshes: ViewerMesh[]): void {
    for (const o of this.#objects.children) (o as Mesh).geometry.dispose();
    this.#objects.clear();
    for (const data of meshes) {
      const geometry = new BufferGeometry();
      geometry.setAttribute("position", new BufferAttribute(data.positions, 3));
      geometry.setAttribute("color", new BufferAttribute(data.colors, 3));
      const edges = new LineSegments(new EdgesGeometry(geometry, 35), this.#edgeMaterial);
      edges.visible = this.#showEdges;
      this.#objects.add(new Mesh(geometry, this.#material), edges);
    }
    this.#dirty = true;
  }

  dispose(): void {
    this.#renderer.setAnimationLoop(null);
    this.#removeModel();
    this.setObjects([]);
    this.#grid?.dispose();
    this.#controls.dispose();
    this.#material.dispose();
    this.#edgeMaterial.dispose();
    const axisGeometries = new Set(this.#axes.children.map((c) => (c as Mesh).geometry));
    for (const geometry of axisGeometries) geometry.dispose();
    for (const { solid, hidden } of this.#axisMaterials) {
      solid.dispose();
      hidden.dispose();
    }
    this.#renderer.dispose();
    // dispose() keeps the WebGL context; release it so hot reloads don't pile them up.
    this.#renderer.forceContextLoss();
  }

  get #theme() {
    return this.#dark ? THEMES.dark : THEMES.light;
  }

  #applyTheme(): void {
    const theme = this.#theme;
    this.#hemi.groundColor.set(theme.ground);
    this.#edgeMaterial.color.set(theme.edges.color);
    this.#edgeMaterial.opacity = theme.edges.opacity;
    theme.axes.forEach((color, i) => {
      this.#axisMaterials[i].solid.color.set(color);
      this.#axisMaterials[i].hidden.color.set(color);
    });
    this.#rebuildGrid(this.#gridSize);
    this.#dirty = true;
  }

  #rebuildGrid(size: number): void {
    if (this.#grid) {
      this.#scene.remove(this.#grid);
      this.#grid.dispose();
    }
    const { center, lines } = this.#theme.grid;
    const grid = new GridHelper(size, Math.min(100, Math.round(size / 10)), center, lines);
    grid.rotation.x = Math.PI / 2; // XY plane
    grid.visible = this.#showGrid;
    this.#grid = grid;
    this.#gridSize = size;
    this.#scene.add(grid);
  }

  #removeModel(): void {
    if (this.#mesh) {
      this.#scene.remove(this.#mesh);
      this.#mesh.geometry.dispose();
      this.#mesh = null;
    }
    if (this.#edges) {
      this.#scene.remove(this.#edges);
      this.#edges.geometry.dispose();
      this.#edges = null;
    }
  }

  #paintColors(): void {
    const mask = this.#defaultMask;
    if (!this.#mesh || !mask) return;
    const col = this.#mesh.geometry.getAttribute("color") as BufferAttribute;
    const { r, g, b } = this.#modelColor;
    for (let t = 0; t < mask.length; t++) {
      if (!mask[t]) continue;
      for (let k = 0; k < 3; k++) col.setXYZ(t * 3 + k, r, g, b);
    }
    col.needsUpdate = true;
  }
}
