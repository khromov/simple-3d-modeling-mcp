<script lang="ts">
  import X from "@lucide/svelte/icons/x";
  import type { Snippet } from "svelte";
  import type { FaceSelector } from "../../../src/lab/types.js";
  import { niceBelow, placeName } from "./places.js";
  import type { StressTest } from "./stress-test.svelte.js";

  interface Props {
    at: FaceSelector;
    test: StressTest;
    /** Instead of the name of the face. */
    label?: string;
    /** Small print next to the name. */
    note?: string;
    /** The pointer or focus is on this row: mark its place on the model. */
    onpoint: (on: boolean) => void;
    onplace: (at: FaceSelector) => void;
    onremove: () => void;
    children: Snippet;
  }

  let { at, test, label, note, onpoint, onplace, onremove, children }: Props = $props();

  const region = $derived(test.region(at));
  const missing = $derived(test.missing(at));
  const name = $derived(label ?? placeName(at, region));
  const point = $derived("point" in at ? at : null);

  // Tabbing out of a field must not unmark the place while the pointer is still on the row.
  let pointer = false;
  let focus = false;
  function attend(change: { pointer?: boolean; focus?: boolean }) {
    pointer = change.pointer ?? pointer;
    focus = change.focus ?? focus;
    onpoint(pointer || focus);
  }

  function setPatch(on: boolean) {
    if (!point) return;
    // A tenth of a square face's side is a sensible first patch.
    onplace(on ? { point: point.point, radius: niceBelow(Math.max(0.2, Math.sqrt(region?.area ?? 100) / 5)) } : { point: point.point });
  }

  function setWidth(input: HTMLInputElement) {
    if (point && input.validity.valid && input.valueAsNumber > 0) onplace({ point: point.point, radius: input.valueAsNumber / 2 });
    else input.value = String((point?.radius ?? 0) * 2);
  }
</script>

<li onpointerenter={() => attend({ pointer: true })} onpointerleave={() => attend({ pointer: false })} onfocusin={() => attend({ focus: true })} onfocusout={() => attend({ focus: false })}>
  <div class="head">
    <span class="name">{name}{#if note}<small>{note}</small>{/if}</span>
    <button class="remove" onclick={onremove} aria-label="Remove {name}" title="Remove"><X size={15} strokeWidth={2.5} /></button>
  </div>
  <div class="fields">{@render children()}</div>
  {#if point}
    <div class="patch">
      <label><input type="checkbox" checked={point.radius !== undefined} onchange={(e) => setPatch(e.currentTarget.checked)} /> Only a round spot</label>
      {#if point.radius !== undefined}
        <label class="width"><span class="sr-only">Width of the spot</span><input type="number" min="0.2" max="20000" step="any" value={point.radius * 2} onchange={(e) => setWidth(e.currentTarget)} /> mm</label>
      {/if}
    </div>
  {/if}
  {#if missing}<p class="missing">Not on this version of the model: {missing}</p>{/if}
</li>

<style>
  li { padding: 8px 10px 10px; background: var(--paper-raised); border: var(--rule); }
  .head { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 7px; }
  .name { font-weight: 600; font-size: 13px; }
  .name small { margin-left: 7px; color: var(--ink-soft); font-size: 11px; font-weight: 450; }
  .remove { display: grid; place-items: center; width: 24px; height: 24px; margin: -3px -4px -3px 0; border: 0; background: none; cursor: pointer; }
  .remove:hover { background: var(--ink); color: var(--paper); }
  .fields { display: flex; gap: 8px; }
  .patch { display: flex; align-items: center; justify-content: space-between; min-height: 26px; margin-top: 8px; color: var(--ink-soft); font-size: 12px; }
  label { display: flex; align-items: center; gap: 6px; }
  input[type="checkbox"] { width: 14px; height: 14px; accent-color: var(--ink); }
  .width input { width: 62px; height: 26px; padding: 0 6px; background: var(--paper); border: 1.5px solid var(--ink); font: 500 12px var(--font-mono); }
  .missing { margin-top: 8px; color: var(--bad); font-size: 12px; overflow-wrap: anywhere; }
</style>
