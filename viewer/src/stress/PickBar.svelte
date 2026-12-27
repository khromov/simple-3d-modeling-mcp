<script lang="ts">
  import Focus from "@lucide/svelte/icons/focus";
  import Weight from "@lucide/svelte/icons/weight";
  import type { PlaceKind } from "./stress-scene.js";

  interface Props {
    tool: PlaceKind | null;
    /** Select a round patch around the click instead of the whole face. */
    patch: boolean;
    /** Patch width in mm. */
    width: number;
    max: number;
    onselect: (tool: PlaceKind | null) => void;
    onreset: () => void;
  }

  let { tool, patch = $bindable(), width = $bindable(), max, onselect, onreset }: Props = $props();

  const ICON = { size: 18, strokeWidth: 2.25 };
  const step = $derived(max <= 10 ? 0.5 : 1);
</script>

<div class="toolbar" role="toolbar" aria-label="Set up the force test">
  {#if tool}
    <button class={["tool", { on: !patch }]} aria-pressed={!patch} onclick={() => (patch = false)}>Whole face</button>
    <button class={["tool", { on: patch }]} aria-pressed={patch} onclick={() => (patch = true)}>Round spot</button>
    {#if patch}
      <label class="size">
        <span class="sr-only">Width of the spot</span>
        <input type="range" min={step} {max} {step} bind:value={width} />
        <output>{width} mm</output>
      </label>
    {/if}
    <button class="tool" onclick={() => onselect(null)}>Cancel</button>
  {:else}
    <button class="tool" onclick={() => onselect("load")} title="Then click where something presses or hangs on the part">
      <Weight {...ICON} />Add a weight
    </button>
  {/if}
  <button class="tool" onclick={onreset} title="Back to the view it started with"><Focus {...ICON} />Reset view</button>
</div>

<style>
  .toolbar {
    position: absolute;
    bottom: 20px;
    left: 50%;
    transform: translateX(-50%);
    display: flex;
    align-items: stretch;
    max-width: calc(100% - 32px);
    background: var(--paper-raised);
    border: var(--rule);
    box-shadow: 4px 4px 0 var(--shadow);
  }
  .tool {
    display: flex;
    align-items: center;
    gap: 7px;
    height: 44px;
    padding: 0 14px;
    border: 0;
    background: none;
    font-weight: 600;
    font-size: 12px;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    white-space: nowrap;
    cursor: pointer;
  }
  .toolbar > * + * { border-left: 1px solid var(--hairline); }
  .tool:hover { background: var(--paper-sunk); }
  .tool.on, .tool.on:hover { background: var(--ink); color: var(--paper); }
  .tool:focus-visible { outline-offset: -4px; }
  .size { display: flex; align-items: center; gap: 10px; padding: 0 12px; }
  input { width: 90px; accent-color: var(--ink); }
  output { min-width: 48px; font: 500 12px var(--font-mono); white-space: nowrap; }

  @media (max-width: 900px) {
    .tool { padding: 0 10px; font-size: 11px; letter-spacing: 0.02em; }
    .size { flex-direction: column; justify-content: center; gap: 2px; }
    input { width: 64px; }
  }
</style>
