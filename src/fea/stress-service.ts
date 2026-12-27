/**
 * Runs force tests on a worker thread, one at a time, and remembers recent results.
 * The thread starts with the first test and does not keep the process alive.
 */

import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import { UserError } from "../errors.js";
import { facingOutward, type Mesh } from "../geometry/mesh.js";
import type { StressResult, StressSetup } from "../lab/types.js";
import { stressModel } from "./solve.js";
import type { StressModel } from "./solver.js";
import type { StressJob, StressReply } from "./stress-worker.js";

export interface StressRunOptions {
  /** Identifies the mesh. With it, repeating a test returns the earlier result. */
  key?: string;
  onProgress?: (progress: number) => void;
  signal?: AbortSignal;
}

export interface StressServiceOptions {
  /** Default 5 minutes. */
  timeoutMs?: number;
}

/** Results hold a display mesh of a few MB. */
const MAX_CACHED = 6;

interface Task {
  id: number;
  mesh: Mesh;
  model: StressModel;
  cacheKey?: string;
  onProgress?: (progress: number) => void;
  resolve(result: StressResult): void;
  reject(error: Error): void;
  timer?: NodeJS.Timeout;
}

function workerUrl(): URL {
  const js = new URL("./stress-worker.js", import.meta.url);
  // Running from TypeScript sources (tests): see stress-worker.ts.
  return existsSync(fileURLToPath(js)) ? js : new URL("./stress-worker.ts", import.meta.url);
}

/** The reason given to abort(), when it is meant for the user. */
function cancelled(signal: AbortSignal): Error {
  return signal.reason instanceof UserError ? signal.reason : new UserError("The force test was cancelled.");
}

export class StressService {
  private readonly timeoutMs: number;
  private readonly cache = new Map<string, StressResult>();
  private readonly queue: Task[] = [];
  private worker: Worker | undefined;
  private running: Task | undefined;
  private nextId = 1;
  private disposed = false;

  constructor(opts: StressServiceOptions = {}) {
    this.timeoutMs = opts.timeoutMs ?? 300_000;
  }

  async run(model: Mesh, setup: StressSetup, opts: StressRunOptions = {}): Promise<StressResult> {
    const { key, onProgress, signal } = opts;
    const mesh = facingOutward(model);
    if (this.disposed) throw new Error("Stress service disposed");
    if (signal?.aborted) throw cancelled(signal);
    const cacheKey = key === undefined ? undefined : `${key}\0${JSON.stringify(setup)}`;
    const cached = this.cached(cacheKey);
    if (cached) return cached;
    const job = stressModel(mesh, setup); // problems with the selection surface right away
    return new Promise<StressResult>((resolve, reject) => {
      const cancel = () => this.cancel(task, cancelled(signal!));
      const done = <T>(fn: (value: T) => void) => (value: T) => {
        signal?.removeEventListener("abort", cancel);
        fn(value);
      };
      const task: Task = { id: this.nextId++, mesh, model: job, cacheKey, onProgress, resolve: done(resolve), reject: done(reject) };
      signal?.addEventListener("abort", cancel, { once: true });
      this.queue.push(task);
      this.pump();
    });
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    const error = new Error("Stress service disposed");
    for (const task of this.queue.splice(0)) task.reject(error);
    const worker = this.worker;
    this.finish((task) => task.reject(error));
    this.worker = undefined;
    this.cache.clear();
    await worker?.terminate();
  }

  private cached(key: string | undefined): StressResult | undefined {
    const hit = key === undefined ? undefined : this.cache.get(key);
    if (hit) {
      this.cache.delete(key!); // back in as the most recent
      this.cache.set(key!, hit);
    }
    return hit;
  }

  private pump(): void {
    if (this.running || this.disposed) return;
    const task = this.queue.shift();
    if (!task) return;
    const cached = this.cached(task.cacheKey); // the same test may have run while this one waited
    if (cached) {
      task.resolve(cached);
      this.pump();
      return;
    }
    this.running = task;
    const worker = (this.worker ??= this.spawn());
    worker.ref();
    task.timer = setTimeout(
      () => this.cancel(task, new UserError(`The force test took longer than ${Math.round(this.timeoutMs / 1000)} seconds and was stopped. Use a lower quality setting.`)),
      this.timeoutMs,
    );
    const job: StressJob = { id: task.id, mesh: { positions: task.mesh.positions, indices: task.mesh.indices }, model: task.model };
    worker.postMessage(job);
  }

  private spawn(): Worker {
    const worker = new Worker(workerUrl());
    worker.on("message", (reply: StressReply) => {
      const task = this.running;
      if (this.worker !== worker || task?.id !== reply.id) return;
      if (reply.type === "progress") task.onProgress?.(reply.progress);
      else if (reply.type === "failed") this.finish(() => task.reject(reply.user ? new UserError(reply.message) : new Error(reply.message)));
      else {
        if (task.cacheKey !== undefined) {
          this.cache.set(task.cacheKey, reply.result);
          if (this.cache.size > MAX_CACHED) this.cache.delete(this.cache.keys().next().value as string);
        }
        this.finish(() => task.resolve(reply.result));
      }
    });
    const onFailure = (error: Error) => {
      if (this.worker !== worker) return; // stopped on purpose
      this.worker = undefined;
      void worker.terminate();
      this.finish((task) => task.reject(error));
    };
    worker.on("error", onFailure);
    worker.on("exit", (code) => onFailure(new Error(`The force test stopped unexpectedly (code ${code})`)));
    return worker;
  }

  /** Ends the running task, if any, and starts the next one. */
  private finish(settle: (task: Task) => void): void {
    const task = this.running;
    if (!task) return;
    this.running = undefined;
    clearTimeout(task.timer);
    this.worker?.unref(); // idle threads must not keep the process alive
    settle(task);
    this.pump();
  }

  /** A calculation cannot be interrupted from outside, so stopping one means replacing the thread. */
  private cancel(task: Task, error: Error): void {
    if (this.running === task) {
      const worker = this.worker;
      this.worker = undefined;
      void worker?.terminate();
      this.finish(() => task.reject(error));
      return;
    }
    const at = this.queue.indexOf(task);
    if (at < 0) return;
    this.queue.splice(at, 1);
    task.reject(error);
  }
}
