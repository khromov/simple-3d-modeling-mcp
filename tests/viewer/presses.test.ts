import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clickLostPresses } from "../../viewer/src/table/presses.js";

/** As much of a page as matters here: the canvas on the left, a button from x = 100 to 200. */
function page() {
  const listeners = new Map<string, ((e: object) => void)[]>();
  const canvas = { closest: () => null };
  const click = vi.fn();
  const button = { closest: () => button, contains: (e: unknown) => e === button, click };
  const document = {
    addEventListener: (type: string, listener: (e: object) => void) => void listeners.set(type, [...(listeners.get(type) ?? []), listener]),
    elementFromPoint: (x: number) => (x < 100 ? canvas : x < 200 ? button : null),
  };
  const send = (type: string, target: object, x: number, pointer: { pointerId: number; isPrimary: boolean }) => {
    for (const listener of listeners.get(type) ?? []) listener({ target, clientX: x, clientY: 0, ...pointer });
  };
  const stop = new AbortController();
  clickLostPresses(document as unknown as Document, stop.signal);
  return { canvas, button, click, send, stop };
}

/** What Chrome sends in each case, measured with the page itself. */
describe("clickLostPresses", () => {
  const MOUSE = { pointerId: 1, isPrimary: true }, FIRST = { pointerId: 2, isPrimary: true }, SECOND = { pointerId: 3, isPrimary: false };
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it("clicks a button that a second finger taps", () => {
    const { canvas, button, click, send } = page();
    send("pointerdown", canvas, 50, FIRST);
    send("pointerdown", button, 150, SECOND);
    send("pointerup", button, 150, SECOND);
    vi.runAllTimers();
    expect(click).toHaveBeenCalledOnce();
  });

  it("clicks a button that is pressed with the mouse that holds a thing", () => {
    const { canvas, click, send } = page();
    send("pointerdown", canvas, 50, MOUSE);
    // All of it goes to the canvas, which has captured the pointer, and so does the browser's own click.
    send("pointerdown", canvas, 150, MOUSE);
    send("pointerup", canvas, 150, MOUSE);
    send("click", canvas, 150, MOUSE);
    vi.runAllTimers();
    expect(click).toHaveBeenCalledOnce();
  });

  it("does not click when a thing is dragged over a button and let go there", () => {
    const { canvas, click, send } = page();
    send("pointerdown", canvas, 50, MOUSE);
    send("pointerup", canvas, 150, MOUSE);
    send("click", canvas, 150, MOUSE);
    vi.runAllTimers();
    expect(click).not.toHaveBeenCalled();
  });

  it("leaves it to the browser where that sends a click", () => {
    const { button, click, send } = page();
    send("pointerdown", button, 150, MOUSE);
    send("pointerup", button, 150, MOUSE);
    send("click", button, 150, MOUSE);
    vi.runAllTimers();
    // Also for a second finger, should a browser do that.
    send("pointerdown", button, 150, SECOND);
    send("pointerup", button, 150, SECOND);
    send("click", button, 150, SECOND);
    vi.runAllTimers();
    expect(click).not.toHaveBeenCalled();
  });

  it("does not click when the finger slides off, the press is cancelled or the table is closed", () => {
    const { button, click, send, stop } = page();
    send("pointerdown", button, 150, SECOND);
    send("pointerup", button, 250, SECOND);
    send("pointerdown", button, 150, SECOND);
    send("pointercancel", button, 150, SECOND);
    send("pointerup", button, 150, SECOND);
    send("pointerdown", button, 150, SECOND);
    send("pointerup", button, 150, SECOND);
    stop.abort();
    vi.runAllTimers();
    expect(click).not.toHaveBeenCalled();
  });
});
