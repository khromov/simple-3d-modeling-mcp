import type { StressSetup } from "../../../src/lab/types.js";

/** Equal for equal setups, whatever order their keys are in: the server puts them in its own. */
function fingerprint(value: unknown): string {
  return JSON.stringify(value, (_, v) => (v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1))) : v));
}

/**
 * Keeps this page's force test setup and the server's in step. The server tells
 * every page about every change, this page's own included. While an edit made
 * here is on its way, such messages are older than what is on screen and must
 * not undo it; a change that someone else made after ours must still win.
 */
export class SetupSync {
  #current: StressSetup | null = null;
  /** The last setup the server is known to have. */
  #saved: StressSetup | null = null;
  #dirty = false;
  #saving: Promise<boolean> | null = null;
  #sent = "";
  /** While saving: whether the server's message about our own change came, and what someone else set after it. */
  #echoed = false;
  #foreign: StressSetup | null = null;

  constructor(
    private readonly save: (setup: StressSetup) => Promise<StressSetup>,
    /** The setup to show, and why the last edit was refused, if it was. */
    private readonly notify: (setup: StressSetup, error: string | null) => void,
  ) {}

  get current(): StressSetup | null {
    return this.#current;
  }

  /** The setup as loaded from the server. Ignored when the user was faster. */
  load(setup: StressSetup): void {
    if (this.#dirty || this.#saving) return;
    this.#adopt(setup);
  }

  /** A change made on this page: shown at once, then saved. */
  edit(setup: StressSetup): void {
    if (JSON.stringify(setup) === JSON.stringify(this.#current)) return;
    this.#current = setup;
    this.#dirty = true;
    this.notify(setup, null);
    this.#saving ??= this.#flush();
  }

  /** The server's message that the setup changed. */
  receive(setup: StressSetup): void {
    if (!this.#saving) return this.#adopt(setup);
    if (fingerprint(setup) === this.#sent) {
      this.#echoed = true;
      this.#foreign = null;
    } else {
      this.#foreign = setup;
    }
  }

  /** Resolves once the server has every edit; false when it refused the last one. */
  async settled(): Promise<boolean> {
    return (await this.#saving) ?? true;
  }

  async #flush(): Promise<boolean> {
    /** Why the server refused the last edit sent. An edit made meanwhile replaces that one: the loop sends it next. */
    let refused: string | null = null;
    while (this.#dirty) {
      this.#dirty = false;
      this.#sent = fingerprint(this.#current);
      this.#echoed = false;
      this.#foreign = null;
      try {
        this.#saved = await this.save(this.#current!);
        refused = null;
        // What someone else set after ours is what the server has now.
        if (this.#echoed && this.#foreign) this.#saved = this.#foreign;
      } catch (e) {
        refused = (e as Error).message;
        // The server never took ours, so what it sent meanwhile is what it has now.
        if (this.#foreign) this.#saved = this.#foreign;
      }
    }
    this.#saving = null;
    if (refused !== null) {
      if (this.#saved) this.#current = this.#saved;
      this.notify(this.#current!, refused);
      return false;
    }
    if (this.#echoed && this.#foreign) this.#adopt(this.#foreign);
    return true;
  }

  #adopt(setup: StressSetup): void {
    this.#saved = setup;
    if (JSON.stringify(setup) === JSON.stringify(this.#current)) return;
    this.#current = setup;
    this.notify(setup, null);
  }
}
