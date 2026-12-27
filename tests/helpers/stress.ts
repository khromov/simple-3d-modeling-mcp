import type { StressRunner } from "../../src/lab/lab.js";
import type { StressResult, StressSetup } from "../../src/lab/types.js";

/** A made-up result on a two-triangle surface, for tests that are not about the solver. */
export function fakeResult(overrides: Partial<StressResult["summary"]> = {}): StressResult {
  return {
    summary: {
      maxStress: { value: 12.5, at: [1, 2, 3] },
      maxDeflection: { value: 0.42, at: [10, 0, 0] },
      safetyFactor: { value: 2.5, at: [1, 2, 3] },
      peakAt: "open surface",
      safetyElsewhere: { value: 2.5, at: [1, 2, 3] },
      weakestIn: "layer bond",
      sag: [0, 24, 168, 720, 8760, 43800].map((hours) => ({ hours, deflection: 0.42 * (1 + hours / 8760) })),
      weight: 12.3,
      applied: [0, 0, -10],
      reaction: [0, 0, 10],
      grid: { cells: 1000, cellSize: [1, 1, 1], iterations: 10, residual: 1e-6 },
      warnings: ["The peak sits at a support."],
      timeMs: 1200,
      ...overrides,
    },
    field: {
      positions: Float32Array.from([0, 0, 0, 10, 0, 0, 10, 10, 0, 0, 10, 0]),
      indices: Uint32Array.from([0, 1, 2, 0, 2, 3]),
      displacement: Float32Array.from([0, 0, 0, 0, 0, -0.42, 0, 0, -0.42, 0, 0, 0]),
      stress: Float32Array.from([0, 5, 12.5, 1]),
      usage: Float32Array.from([0, 0.2, 0.4, 0.05]),
    },
  };
}

/** Finishes each run when the test says so. */
export class ManualRunner implements StressRunner {
  readonly runs: Array<{ setup: StressSetup; progress: (p: number) => void; finish: (r?: StressResult) => void; fail: (e: Error) => void; signal?: AbortSignal }> = [];
  disposed = false;

  run: StressRunner["run"] = (_mesh, setup, opts = {}) =>
    new Promise((resolve, reject) => {
      opts.signal?.addEventListener("abort", () => reject(new Error("aborted")));
      this.runs.push({
        setup,
        progress: (p) => opts.onProgress?.(p),
        finish: (r = fakeResult()) => resolve(r),
        fail: reject,
        signal: opts.signal,
      });
    });

  async dispose(): Promise<void> {
    this.disposed = true;
  }
}
