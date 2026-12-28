import type { CollisionShape } from "../../../src/physics/shape.js";

export interface ShapeRequest {
  id: number;
  positions: Float32Array;
}

export type ShapeReply = { id: number; shape: CollisionShape; error?: undefined } | { id: number; error: string; shape?: undefined };

/** Builds collision shapes in a web worker, started on first use. */
export class ShapeBuilder {
  #worker: Worker | null = null;
  #nextId = 1;
  #closed = false;
  readonly #waiting = new Map<number, { resolve: (s: CollisionShape) => void; reject: (e: Error) => void }>();

  build(positions: Float32Array): Promise<CollisionShape> {
    if (this.#closed) return Promise.reject(new Error("The table was closed."));
    return new Promise((resolve, reject) => {
      const id = this.#nextId++;
      this.#waiting.set(id, { resolve, reject });
      const request: ShapeRequest = { id, positions };
      this.#start().postMessage(request);
    });
  }

  dispose(): void {
    this.#closed = true;
    this.#worker?.terminate();
    this.#worker = null;
    this.#fail("The table was closed.");
  }

  #start(): Worker {
    if (this.#worker) return this.#worker;
    const worker = new Worker(new URL("./shape-worker.ts", import.meta.url), { type: "module" });
    worker.onmessage = ({ data }: MessageEvent<ShapeReply>) => {
      const waiting = this.#waiting.get(data.id);
      this.#waiting.delete(data.id);
      if (data.shape) waiting?.resolve(data.shape);
      else waiting?.reject(new Error(data.error));
    };
    worker.onerror = (e) => {
      // The next model gets a fresh worker.
      worker.terminate();
      if (this.#worker === worker) this.#worker = null;
      this.#fail(e.message || "The physics engine could not be loaded.");
    };
    this.#worker = worker;
    return worker;
  }

  #fail(message: string): void {
    for (const { reject } of this.#waiting.values()) reject(new Error(message));
    this.#waiting.clear();
  }
}
