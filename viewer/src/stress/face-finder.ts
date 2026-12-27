import type { FaceRegion, FaceSelector } from "../../../src/lab/types.js";

/**
 * Asks the server which surface a selector covers. Answers are remembered, and
 * while the pointer moves only one question is under way at a time: the newest
 * one waits, the ones in between are dropped.
 *
 * The memory is limited by size, not by count: every spot on a finely curved
 * face asks anew, and each answer is the whole face, up to megabytes of it.
 */
export class FaceFinder {
  readonly #cache = new Map<string, Promise<FaceRegion>>();
  /** Coordinates held per answer. */
  readonly #sizes = new Map<string, number>();
  #held = 0;
  /** The hover question under way. */
  #asking: Promise<void> | null = null;
  /** Counts hovers: an answer only matters while its question is the latest. */
  #turn = 0;

  constructor(
    private readonly find: (at: FaceSelector) => Promise<FaceRegion>,
    private readonly maxCached = 300,
    /** About 8 bytes each. */
    private readonly maxCoordinates = 3_000_000,
  ) {}

  get(key: string, at: FaceSelector): Promise<FaceRegion> {
    let found = this.#cache.get(key);
    if (!found) {
      found = this.find(at);
      this.#cache.set(key, found);
      found.then(
        ({ positions }) => {
          if (!this.#cache.has(key)) return;
          this.#sizes.set(key, positions.length);
          this.#held += positions.length;
          this.#trim(key);
        },
        () => this.#forget(key), // a server that was away may answer next time
      );
      this.#trim(key);
    }
    return found;
  }

  /** Forgets the oldest answers until the rest fits; the newest always stays. */
  #trim(newest: string): void {
    for (const key of this.#cache.keys()) {
      if (this.#cache.size <= this.maxCached && this.#held <= this.maxCoordinates) return;
      if (key !== newest) this.#forget(key);
    }
  }

  #forget(key: string): void {
    this.#cache.delete(key);
    this.#held -= this.#sizes.get(key) ?? 0;
    this.#sizes.delete(key);
  }

  /** For hovering: null when the pointer has moved on since, or when there is no such surface. */
  async hover(key: string, at: FaceSelector): Promise<FaceRegion | null> {
    const turn = ++this.#turn;
    while (this.#asking && !this.#cache.has(key)) {
      await this.#asking;
      if (turn !== this.#turn) return null;
    }
    const answer = this.get(key, at).catch(() => null);
    this.#asking ??= answer.then(() => void (this.#asking = null));
    const region = await answer;
    return turn === this.#turn ? region : null;
  }

  /** The pointer left the model. */
  stopHover(): void {
    this.#turn++;
  }
}
