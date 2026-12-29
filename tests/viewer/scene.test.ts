/**
 * When the model view draws. Many can be open at once, one per render in a chat, so one that does not change
 * must not cost anything. three.js is real here, except for the renderer, which needs a graphics card.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { encodeViewerMesh } from "../../src/viewer/viewer-server.js";
import { decodeViewerMesh } from "../../viewer/src/lib/mesh.js";
import { ViewerScene } from "../../viewer/src/lib/scene.js";
import { box, lShape } from "../helpers/meshes.js";

const gpu = vi.hoisted(() => ({ draws: 0, loop: null as (() => void) | null, canvas: null as unknown as EventTarget & { style: Record<string, string> } }));

vi.mock("three", async (original) => ({
  ...(await original<typeof import("three")>()),
  WebGLRenderer: class {
    domElement = (gpu.canvas = Object.assign(new EventTarget(), {
      style: {} as Record<string, string>, clientWidth: 400, clientHeight: 300, remove() {}, setPointerCapture() {}, releasePointerCapture() {},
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
