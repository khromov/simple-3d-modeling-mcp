<script lang="ts">
  import ArrowDownToLine from "@lucide/svelte/icons/arrow-down-to-line";
  import Focus from "@lucide/svelte/icons/focus";
  import Pin from "@lucide/svelte/icons/pin";
  import Square from "@lucide/svelte/icons/square";
  import SquareCheck from "@lucide/svelte/icons/square-check";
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
  const toggle = (next: PlaceKind) => onselect(tool === next ? null : next);
</script>

<div class="toolbar" role="toolbar" aria-label="Set up the force test">
  <button class={["tool", { on: tool === "hold" }]} aria-pressed={tool === "hold"} onclick={() => toggle("hold")} title="Then click the face that is screwed, glued or resting">
    <Pin {...ICON} /><span>Hold here</span>
  </button>
  <button class={["tool", { on: tool === "load" }]} aria-pressed={tool === "load"} onclick={() => toggle("load")} title="Then click the face that something pushes or hangs on">
    <ArrowDownToLine {...ICON} /><span>Load here</span>
  </button>
  <span class="divider" aria-hidden="true"></span>
  <button class="tool" aria-pressed={patch} onclick={() => (patch = !patch)} title="Select a round patch around the click instead of the whole face">
    {#if patch}<SquareCheck {...ICON} />{:else}<Square {...ICON} />{/if}<span>Round patch</span>
  </button>
  {#if patch}
    <label class="size">
      <span class="sr-only">Patch width</span>
      <input type="range" min={step} {max} {step} bind:value={width} />
      <output>{width} mm</output>
    </label>
  {/if}
  <button class="tool small" onclick={onreset} title="Frame the model" aria-label="Reset view"><Focus {...ICON} /></button>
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
  .toolbar > .divider { width: 2px; border: 0; background: var(--ink); }
  .tool:hover { background: var(--paper-sunk); }
  .tool.on, .tool.on:hover { background: var(--ink); color: var(--paper); }
  .tool:focus-visible { outline-offset: -4px; }
  .size { display: flex; align-items: center; gap: 10px; padding: 0 12px; }
  input { width: 90px; accent-color: var(--ink); }
  output { min-width: 48px; font: 500 12px var(--font-mono); white-space: nowrap; }

  @media (max-width: 900px) {
    .tool { flex-direction: column; justify-content: center; gap: 2px; height: 50px; padding: 0 10px; font-size: 10px; letter-spacing: 0.02em; }
    .size { flex-direction: column; justify-content: center; gap: 2px; }
    input { width: 64px; }
  }
</style>
