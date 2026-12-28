/**
 * Buttons that are pressed while a thing is held. The browser sends them no click: a second finger never gets one,
 * and while the mouse holds a thing all it does goes to the canvas, also when it is a program that works the page
 * for the user and presses with the same mouse. Without this, such a press is lost without a trace.
 */

/** Milliseconds to wait for a click of the browser's own, in case it sends one after all. */
const OWN_CLICK = 50;

/** Clicks those buttons itself, until `signal` is aborted. */
export function clickLostPresses(page: Document, signal: AbortSignal): void {
  const pressed = new Map<number, HTMLButtonElement>();
  const waiting = new Map<HTMLButtonElement, ReturnType<typeof setTimeout>>();
  const buttonAt = (e: PointerEvent) => page.elementFromPoint(e.clientX, e.clientY)?.closest("button") ?? null;
  const options = { capture: true, signal };

  page.addEventListener(
    "pointerdown",
    (e) => {
      const button = buttonAt(e);
      // The first finger, or a mouse that holds nothing, gets its click from the browser.
      if (button && (!e.isPrimary || !button.contains(e.target as Node))) pressed.set(e.pointerId, button);
      else pressed.delete(e.pointerId);
    },
    options,
  );
  page.addEventListener(
    "pointerup",
    (e) => {
      const button = pressed.get(e.pointerId);
      pressed.delete(e.pointerId);
      // A thing that is let go over a button was not pressed there, and a finger can slide off again.
      if (!button || buttonAt(e) !== button) return;
      clearTimeout(waiting.get(button));
      waiting.set(
        button,
        setTimeout(() => {
          waiting.delete(button);
          button.click();
        }, OWN_CLICK),
      );
    },
    options,
  );
  page.addEventListener("pointercancel", (e) => void pressed.delete(e.pointerId), options);
  page.addEventListener(
    "click",
    (e) => {
      const button = (e.target as Element).closest("button");
      if (!button) return;
      clearTimeout(waiting.get(button));
      waiting.delete(button);
    },
    options,
  );
  signal.addEventListener("abort", () => waiting.forEach((timer) => clearTimeout(timer)));
}
