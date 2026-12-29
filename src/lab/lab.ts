/**
 * State of the force simulator per model version: the setup (edited by the user
 * in the viewer or by the AI through the tools), the run in progress and its result.
 */

import { UserError } from "../errors.js";
import type { Mesh } from "../geometry/mesh.js";
import { resolveFaces } from "./faces.js";
import { defaultSetup } from "./setup.js";
import type { StressResult, StressSetup, StressStatus } from "./types.js";

/** Implemented by StressService (src/fea/stress-service.ts); tests pass a stub. */
export interface StressRunner {
  run(mesh: Mesh, setup: StressSetup, opts?: { key?: string; onProgress?: (progress: number) => void; signal?: AbortSignal }): Promise<StressResult>;
  dispose(): Promise<void>;
}

/** The parts of a ModelVersion the lab needs. */
export interface LabModel {
  version: number;
  mesh: Mesh;
  is2D: boolean;
  key?: string;
}

export type LabMessage =
  | { type: "stress-setup"; version: number; setup: StressSetup }
  | { type: "stress-status"; version: number; status: StressStatus };

/** Results carry a display mesh of a few MB each. */
const MAX_RESULTS = 8;

interface Entry {
  setup?: StressSetup;
  /** The setup was edited or tested for this version, and not only filled in by setup() to have something to show. */
  own?: boolean;
  status: StressStatus;
  result?: StressResult;
  /** There was a result for this setup, but it made room for newer ones. */
  dropped?: boolean;
  abort?: AbortController;
}

export class Lab {
  private readonly entries = new Map<number, Entry>();
  /** The last setup anyone edited. New versions start from it, so iterating on a part keeps the test. */
  private lastEdited: StressSetup | undefined;
  /** Set by the viewer server to reach connected pages. */
  onMessage: (message: LabMessage) => void = () => {};

  constructor(private readonly runner: StressRunner) {}

  setup(version: number): StressSetup {
    const entry = this.entry(version);
    // Pinned on first use: editing version 5 later must not change what version 3 was tested with.
    entry.setup ??= structuredClone(this.lastEdited ?? defaultSetup());
    return entry.setup;
  }

  /**
   * The setup that was edited or tested for this version, if any. What setup() filled in does not count: a click
   * on an old version in the viewer is enough for that, and gives it the setup of a newer one.
   */
  existingSetup(version: number): StressSetup | undefined {
    const entry = this.entries.get(version);
    return entry?.own ? entry.setup : undefined;
  }

  /** True once someone has set up a test, as opposed to the untouched default. */
  get hasEditedSetup(): boolean {
    return this.lastEdited !== undefined;
  }

  setSetup(version: number, setup: StressSetup): void {
    const entry = this.entry(version);
    const changed = JSON.stringify(entry.setup) !== JSON.stringify(setup);
    entry.setup = setup;
    if (!changed) return; // saved as it was: not an edit, so newer versions go on starting from the last real one
    entry.own = true;
    this.lastEdited = setup;
    this.onMessage({ type: "stress-setup", version, setup });
    // The old result no longer belongs to what is on screen.
    entry.abort?.abort(new UserError("The setup was changed in the viewer while the test was running. Read it with stress_setup, then run the test again."));
    entry.abort = undefined;
    entry.result = undefined;
    entry.dropped = false;
    if (entry.status.state !== "idle") this.setStatus(version, { state: "idle" });
  }

  status(version: number): StressStatus {
    return this.entries.get(version)?.status ?? { state: "idle" };
  }

  result(version: number): StressResult | undefined {
    return this.entries.get(version)?.result;
  }

  /** Whether a version was tested with its setup, but the result is no longer kept. */
  resultDropped(version: number): boolean {
    return this.entries.get(version)?.dropped ?? false;
  }

  /**
   * Throws a UserError when a setup cannot be run on this model: a 2D design, places that are not on it, or
   * nothing that loads it. For setups that are stored for good only if they work; the page stores unfinished ones.
   */
  check(model: LabModel, setup: StressSetup): void {
    if (model.is2D) throw new UserError("This is a 2D design. linear_extrude() it to test it as a printed part.");
    for (const { at } of [...setup.supports, ...setup.loads]) resolveFaces(model.mesh, at);
    if (!setup.ownWeight && setup.loads.every((l) => l.force.every((f) => f === 0))) {
      throw new UserError(`There is nothing to test: ${setup.loads.length > 0 ? "every load is zero" : "there is no load"}. Give a load a force, or set ownWeight to true.`);
    }
  }

  /** Runs the stored setup of a version. Progress and the outcome also go to connected pages. */
  async run(model: LabModel): Promise<StressResult> {
    if (model.is2D) throw new UserError("This is a 2D design. linear_extrude() it to test it as a printed part.");
    const { version } = model;
    const setup = this.setup(version);
    const entry = this.entry(version);
    entry.own = true;
    entry.abort?.abort(new UserError("The force test was replaced by a newer one."));
    const abort = new AbortController();
    entry.abort = abort;
    entry.result = undefined;
    entry.dropped = false;
    this.setStatus(version, { state: "running", progress: 0 });
    let sent = 0;
    try {
      const result = await this.runner.run(model.mesh, setup, {
        key: model.key,
        signal: abort.signal,
        onProgress: (progress) => {
          if (entry.abort !== abort || progress - sent < 0.02) return;
          sent = progress;
          this.setStatus(version, { state: "running", progress });
        },
      });
      if (entry.abort !== abort) throw new UserError("The force test was replaced by a newer one.");
      entry.result = result;
      this.dropOldResults(version);
      this.setStatus(version, { state: "done", summary: result.summary });
      return result;
    } catch (e) {
      if (entry.abort === abort) this.setStatus(version, { state: "failed", message: (e as Error).message });
      throw e;
    } finally {
      if (entry.abort === abort) entry.abort = undefined;
    }
  }

  async dispose(): Promise<void> {
    for (const entry of this.entries.values()) entry.abort?.abort();
    this.entries.clear();
    await this.runner.dispose();
  }

  private entry(version: number): Entry {
    let entry = this.entries.get(version);
    if (!entry) this.entries.set(version, (entry = { status: { state: "idle" } }));
    return entry;
  }

  private setStatus(version: number, status: StressStatus): void {
    this.entry(version).status = status;
    this.onMessage({ type: "stress-status", version, status });
  }

  private dropOldResults(current: number): void {
    const withResult = [...this.entries].filter(([v, e]) => e.result && v !== current).map(([v]) => v).sort((a, b) => a - b);
    for (const version of withResult.slice(0, Math.max(0, withResult.length - (MAX_RESULTS - 1)))) {
      this.entry(version).result = undefined;
      this.entry(version).dropped = true;
      this.setStatus(version, { state: "idle" });
    }
  }
}
