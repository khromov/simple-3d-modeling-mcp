/**
 * When the model view and the Stress tab draw. Many model views can be open at once, one per render in a chat,
 * so one that does not change must not cost anything. three.js is real here, except for the renderer, which needs a graphics card.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { encodeViewerMesh } from "../../src/viewer/viewer-server.js";
import { decodeViewerMesh } from "../../viewer/src/lib/mesh.js";
import { ViewerScene } from "../../viewer/src/lib/scene.js";
import { StressScene, type PlaceMark } from "../../viewer/src/stress/stress-scene.js";
import { box, lShape } from "../helpers/meshes.js";

const gpu = vi.hoisted(() => ({ draws: 0, loop: null as (() => void) | null, canvas: null as unknown as EventTarget & { style: Record<string, string> } }));

vi.mock("three", async (original) => ({
  ...(await original<typeof import("three")>()),
  WebGLRenderer: class {
    domElement = (gpu.canvas = Object.assign(new EventTarget(), {
      style: {} as Record<string, string>, clientWidth: 400, clientHeight: 300, remove() {}, setPointerCapture() {}, releasePointerCapture() {}, setAttribute() {},
      getRootNode: () => new EventTarget(), getBoundingClientRect: () => ({ left: 0, top: 0, width: 400, height: 300 }), ownerDocument: new EventTarget(),
    }));
    setPixelRatio() {}
    setClearColor() {}
    setSize() {}
    getContext() {
      return { isContextLost: () => false };
    }
    setAnimationLoop(loop: (() => void) | null) {
      gpu.loop = loop;
    }
    render() {
      gpu.draws++;
    }
    dispose() {}
    forceContextLoss() {}
  },
}));

const mesh = (m = lShape()) => {
  const bytes = encodeViewerMesh({ mesh: m });
  return decodeViewerMesh(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
};
/** The browser takes the graphics card away for a moment, as when its driver is restarted: the canvas is empty then. */
function loseContext(): void {
  gpu.canvas.dispatchEvent(new Event("webglcontextlost", { cancelable: true }));
  drawn();
  gpu.canvas.dispatchEvent(new Event("webglcontextrestored"));
}
/** How many of the next frames are drawn. */
function drawn(frames = 10): number {
  const before = gpu.draws;
  for (let i = 0; i < frames; i++) gpu.loop?.();
  return gpu.draws - before;
}

describe("model view: when it draws", () => {
  let scene: ViewerScene;
  let resized: () => void;
  let seen: (entries: { isIntersecting: boolean }[]) => void;

  beforeEach(() => {
    vi.stubGlobal("devicePixelRatio", 1);
    vi.stubGlobal("ResizeObserver", class { constructor(run: () => void) { resized = run; } observe() {} disconnect() {} });
    vi.stubGlobal("IntersectionObserver", class { constructor(run: typeof seen) { seen = run; } observe() {} disconnect() {} });
    scene = new ViewerScene();
    scene.mount({ appendChild() {}, clientWidth: 400, clientHeight: 300 } as unknown as HTMLElement);
    scene.load(mesh());
    drawn();
  });
  afterEach(() => {
    scene.dispose();
    vi.unstubAllGlobals();
  });

  it("draws nothing while nothing changes", () => {
    expect(drawn(100)).toBe(0);
  });

  it("draws every change once", () => {
    const changes: Record<string, () => void> = {
      theme: () => scene.setTheme(false),
      edges: () => scene.setEdges(false),
      wireframe: () => scene.setWireframe(true),
      grid: () => scene.setGrid(false),
      "model colour": () => scene.setModelColor("#00ff00"),
      model: () => scene.load(mesh(box([0, 0, 0], [5, 5, 5]))),
      objects: () => scene.setObjects([mesh()]),
      size: () => resized(),
      "back on screen": () => seen([{ isIntersecting: false }, { isIntersecting: true }]),
      "graphics card back": loseContext,
    };
    expect(Object.entries(changes).map(([name, change]) => (change(), [name, drawn()]))).toEqual(Object.keys(changes).map((name) => [name, 1]));
  });

  it("draws while the model turns by itself, and not when it is out of sight", () => {
    scene.setAutoRotate(true);
    expect(drawn()).toBe(10);
    seen([{ isIntersecting: false }]);
    expect(drawn()).toBe(0);
    seen([{ isIntersecting: true }]);
    expect(drawn()).toBe(10);
    scene.setAutoRotate(false);
    drawn(200); // coasts to a stop
    expect(drawn()).toBe(0);
  });

  it("draws while the user zooms and until the view has come to rest, and when the view is reset", () => {
    gpu.canvas.dispatchEvent(Object.assign(new Event("wheel", { cancelable: true }), { deltaY: -120, deltaMode: 0, clientX: 200, clientY: 150, ctrlKey: false }));
    expect(drawn(200)).toBeGreaterThan(0);
    expect(drawn()).toBe(0);
    scene.resetView();
    expect(drawn()).toBe(1);
  });
});

describe("Stress tab: when it draws", () => {
  let scene: StressScene;
  let resized: () => void;
  /** The labels on the picture, which are elements of the page. */
  let labels: { className: string; hidden: boolean; style: { transform?: string } }[];
  let container: HTMLElement;

  const region = { positions: [0, 0, 0, 10, 0, 0, 0, 10, 0], area: 50, center: [3, 3, 0] as [number, number, number], normal: [0, 0, 1] as [number, number, number] };
  const places = (): PlaceMark[] => [
    { id: "a", kind: "hold", region, label: "Floor", wall: "bottom" },
    { id: "b", kind: "load", region, label: "5 N", force: [0, 0, -5] },
  ];
  const field = () => ({
    positions: new Float32Array([0, 0, 0, 10, 0, 0, 0, 10, 0]), indices: new Uint32Array([0, 1, 2]),
    displacement: new Float32Array([0, 0, 0, 0, 0, -1, 0, 0, -1]), stress: new Float32Array(3), usage: new Float32Array(3),
  });
  const shownLabels = () => labels.filter((l) => !l.hidden).map((l) => l.className.split(" ")[1]);

  beforeEach(() => {
    labels = [];
    const context = new Proxy({}, { get: () => () => {}, set: () => true });
    vi.stubGlobal("devicePixelRatio", 1);
    vi.stubGlobal("matchMedia", () => ({ matches: false }));
    vi.stubGlobal("ResizeObserver", class { constructor(run: () => void) { resized = run; } observe() {} disconnect() {} });
    vi.stubGlobal("document", {
      createElement: () => ({ className: "", hidden: false, style: {}, classList: { toggle() {} }, append() {}, getContext: () => context, remove() { labels = labels.filter((l) => l !== (this as never)); } }),
    });
    container = { prepend() {}, append: (label: (typeof labels)[number]) => void labels.push(label), clientWidth: 400, clientHeight: 300 } as unknown as HTMLElement;
    scene = new StressScene();
    scene.mount(container);
    scene.loadModel(mesh());
    drawn();
  });
  afterEach(() => {
    scene.dispose();
    vi.unstubAllGlobals();
  });

  it("draws every change once, and nothing in between", () => {
    expect(drawn(100)).toBe(0);
    const changes: Record<string, () => void> = {
      theme: () => scene.setTheme(true),
      "model colour": () => scene.setModelColor("#00ff00"),
      places: () => scene.setPlaces(places()),
      "place pointed at": () => scene.setPlaces(places(), "a"),
      preview: () => scene.setPreview({ kind: "load", region }),
      "no preview": () => scene.setPreview(null),
      size: () => resized(),
      model: () => scene.loadModel(mesh(box([0, 0, 0], [5, 5, 5]))),
      "in another place of the page": () => scene.mount(container),
      "graphics card back": loseContext,
    };
    expect(Object.entries(changes).map(([name, change]) => (change(), [name, drawn()]))).toEqual(Object.keys(changes).map((name) => [name, 1]));
  });

  it("draws while the part bends, until it has got there", () => {
    scene.showField(field(), 1, [0, 0, 0], 1);
    expect(drawn(10)).toBe(10);
    drawn(200);
    expect(drawn()).toBe(0);
    scene.setBend(20);
    expect(drawn(10)).toBe(10);
    drawn(200);
    expect(drawn()).toBe(0);
    scene.hideField();
    expect(drawn()).toBe(1);
  });

  it("keeps the labels of the setup out of the result, also when they change meanwhile", () => {
    scene.setPlaces(places());
    drawn();
    expect(shownLabels()).toEqual(["hold", "load"]);
    scene.showField(field(), 1, [0, 0, 0], 1);
    drawn();
    scene.setPlaces(places()); // another unit was picked for the weights
    drawn();
    expect(shownLabels()).toEqual(["spot"]);
    scene.hideField();
    drawn();
    expect(shownLabels()).toEqual(["hold", "load"]);
    for (const { style } of labels) expect(style.transform).toMatch(/^translate/);
  });
});
