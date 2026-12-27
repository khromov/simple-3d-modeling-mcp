/** State of the Stress mode for one model version: setup, picked surfaces, run and result. */

import type { FaceRegion, FaceSelector, Load, Material, StressField, StressSetup, StressStatus, StressSummary, Support } from "../../../src/lab/types.js";
import { findFaces, getMaterials, getSetup, getStressField, putSetup, startStress } from "../lib/api.js";
import type { ViewerConnection } from "../lib/connection.svelte.js";
import { FaceFinder } from "./face-finder.js";
import { selectorKey } from "./places.js";
import { SetupSync } from "./setup-sync.js";

const IDLE: StressStatus = { state: "idle" };

export type Found = { region: FaceRegion } | { error: string };

export interface ShownResult {
  /** The setup it was computed with. */
  setup: StressSetup;
  summary: StressSummary;
  field: StressField;
}

/** JSON has no infinity: an unloaded part has an endless safety factor, which arrives as null. */
function readSummary(summary: StressSummary): StressSummary {
  const { safetyFactor } = summary;
  return { ...summary, safetyFactor: { ...safetyFactor, value: safetyFactor.value ?? Infinity } };
}

export class StressTest {
  readonly version: number;
  readonly finder: FaceFinder;
  readonly #connection: ViewerConnection;
  readonly #sync: SetupSync;
  /** The status that was on screen when the user changed something. It no longer counts, even before the server says so. */
  #outdated = $state.raw<StressStatus | null>(null);
  #starting = $state(false);
  #fetched = $state.raw<{ status: StressStatus; field: StressField; setup: StressSetup } | null>(null);
  #closed = false;

  setup = $state.raw<StressSetup | null>(null);
  materials = $state.raw<Material[]>([]);
  /** Why the last change or run was refused. */
  problem = $state<string | null>(null);
  /** Surfaces of the setup's places, by selectorKey(). */
  found = $state.raw<ReadonlyMap<string, Found>>(new Map());

  readonly status = $derived.by<StressStatus>(() => {
    const last = this.#connection.stressStatus;
    if (this.#starting) return { state: "running", progress: 0 };
    return last?.version === this.version && last.status !== this.#outdated ? last.status : IDLE;
  });

  readonly result = $derived.by<ShownResult | null>(() => {
    const { status } = this;
    const fetched = this.#fetched;
    if (status.state !== "done" || fetched?.status !== status) return null;
    return { setup: fetched.setup, summary: readSummary(status.summary), field: fetched.field };
  });

  /** Create during component setup: it follows the connection with effects. */
  constructor(version: number, connection: ViewerConnection, onresult: (result: ShownResult) => void) {
    this.version = version;
    this.#connection = connection;
    this.finder = new FaceFinder((at) => findFaces(version, at));
    this.#sync = new SetupSync(
      (setup) => putSetup(version, setup),
      (setup, error) => {
        this.setup = setup;
        this.problem = error;
        if (error) this.#outdated = null; // back to the setup the result, if any, was made with
      },
    );
    getSetup(version).then((setup) => this.#sync.load(setup), (e: Error) => (this.problem = e.message));
    getMaterials().then(({ materials }) => (this.materials = materials), (e: Error) => (this.problem = e.message));

    $effect(() => {
      const message = connection.stressSetup;
      if (message?.version === version) this.#sync.receive(message.setup);
    });
    $effect(() => {
      const { setup } = this;
      if (setup) for (const { at } of [...setup.supports, ...setup.loads]) this.#look(at);
    });
    // The status names a result; its field is fetched separately.
    $effect(() => {
      const last = connection.stressStatus;
      if (last?.version !== version || last.status.state !== "done") return;
      const { status } = last;
      void this.#sync
        .settled()
        .then(() => getStressField(version))
        .then((field) => {
          if (this.#closed || connection.stressStatus?.status !== status || !this.setup) return;
          this.#fetched = { status, field, setup: this.setup };
          if (this.result) onresult(this.result);
        })
        .catch(() => {
          // Dropped by the server since: a new status is on its way.
        });
    });
    // The server has taken up the run started here ("idle" is only its answer to the edit before that).
    $effect(() => {
      const last = connection.stressStatus;
      if (last?.version === version && last.status.state !== "idle") this.#starting = false;
    });
    $effect(() => () => (this.#closed = true));
  }

  region(at: FaceSelector): FaceRegion | undefined {
    const found = this.found.get(selectorKey(at));
    return found && "region" in found ? found.region : undefined;
  }

  /** Why a place of the setup is not on this model. */
  missing(at: FaceSelector): string | undefined {
    const found = this.found.get(selectorKey(at));
    return found && "error" in found ? found.error : undefined;
  }

  change(part: Partial<StressSetup>): void {
    if (!this.setup) return;
    const next = { ...this.setup, ...part };
    if (JSON.stringify(next) === JSON.stringify(this.setup)) return;
    this.#outdated = this.#connection.stressStatus?.status ?? null;
    this.#sync.edit(next);
  }

  setSupport(index: number, support: Support | null): void {
    if (this.setup) this.change({ supports: replaced(this.setup.supports, index, support) });
  }

  setLoad(index: number, load: Load | null): void {
    if (this.setup) this.change({ loads: replaced(this.setup.loads, index, load) });
  }

  async run(): Promise<void> {
    this.problem = null;
    this.#starting = true;
    try {
      if (!(await this.#sync.settled())) return void (this.#starting = false);
      await startStress(this.version);
    } catch (e) {
      this.#starting = false;
      this.problem = (e as Error).message;
    }
  }

  #look(at: FaceSelector): void {
    const key = selectorKey(at);
    const note = (found: Found) => {
      if (!this.#closed) this.found = new Map(this.found).set(key, found);
    };
    this.finder.get(key, at).then((region) => note({ region }), (e: Error) => note({ error: e.message }));
  }
}

function replaced<T>(list: T[], index: number, item: T | null): T[] {
  return item === null ? list.filter((_, i) => i !== index) : list.map((old, i) => (i === index ? item : old));
}
