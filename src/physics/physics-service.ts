/**
 * Runs table tests on a worker thread, in the order they come in. The thread
 * starts with the first test and does not keep the process alive.
 */

import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import { UserError } from "../errors.js";
import type { Mesh } from "../geometry/mesh.js";
import type { PrintSettings } from "../lab/types.js";
import type { PhysicsJob, PhysicsOutcome, PhysicsReply, TableTest } from "./physics-worker.js";

function workerUrl(): URL {
  const js = new URL("./physics-worker.js", import.meta.url);
  // Running from TypeScript sources (tests): see physics-worker.ts.
  return existsSync(fileURLToPath(js)) ? js : new URL("./physics-worker.ts", import.meta.url);
}

interface Waiting {
  resolve(outcome: PhysicsOutcome): void;
  reject(error: Error): void;
  timer: NodeJS.Timeout;
}

export class PhysicsService {
  private readonly timeoutMs: number;
  private readonly waiting = new Map<number, Waiting>();
  private worker: Worker | undefined;
  private nextId = 1;
  private disposed = false;

  constructor(opts: { /** Default 2 minutes. */ timeoutMs?: number } = {}) {
    this.timeoutMs = opts.timeoutMs ?? 120_000;
  }

  run(mesh: Mesh, key: string, print: PrintSettings, run: TableTest, held: NonNullable<PhysicsJob["held"]> = []): Promise<PhysicsOutcome> {
    if (this.disposed) return Promise.reject(new Error("Physics service disposed"));
    return new Promise((resolve, reject) => {
      const id = this.nextId++;
      const timer = setTimeout(
        () => this.stop(new UserError(`The table test took longer than ${Math.round(this.timeoutMs / 1000)} seconds and was stopped. Try a simpler model or fewer directions.`)),
        this.timeoutMs,
      );
      this.waiting.set(id, { resolve, reject, timer });
      const worker = (this.worker ??= this.spawn());
      worker.ref();
      worker.postMessage({ id, key, mesh: { positions: mesh.positions, indices: mesh.indices }, print, held, run } satisfies PhysicsJob);
    });
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    await this.stop(new Error("Physics service disposed"));
  }

  private spawn(): Worker {
    const worker = new Worker(workerUrl());
    worker.on("message", (reply: PhysicsReply) => {
      const task = this.waiting.get(reply.id);
      if (!task) return;
      clearTimeout(task.timer);
      this.waiting.delete(reply.id);
      if (this.waiting.size === 0) worker.unref(); // an idle thread must not keep the process alive
      if ("error" in reply) task.reject(reply.user ? new UserError(reply.error) : new Error(reply.error));
      else task.resolve(reply.outcome);
    });
    const onFailure = (error: Error) => {
      if (this.worker === worker) void this.stop(error);
    };
    worker.on("error", onFailure);
    worker.on("exit", (code) => onFailure(new Error(`The table test stopped unexpectedly (code ${code})`)));
    return worker;
  }

  /** A calculation cannot be interrupted from outside: end the thread, and with it everything that waits for it. */
  private async stop(error: Error): Promise<void> {
    const worker = this.worker;
    this.worker = undefined;
    for (const task of this.waiting.values()) {
      clearTimeout(task.timer);
      task.reject(error);
    }
    this.waiting.clear();
    await worker?.terminate();
  }
}
