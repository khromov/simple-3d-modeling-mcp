<script lang="ts">
  import Focus from "@lucide/svelte/icons/focus";
  import Gauge from "@lucide/svelte/icons/gauge";
  import Hand from "@lucide/svelte/icons/hand";
  import Move from "@lucide/svelte/icons/move";
  import Undo2 from "@lucide/svelte/icons/undo-2";
  import type { Tool } from "./play.js";

  interface Props {
    tool: Tool;
    /** How many things lie on the floor. */
    fallen: number;
    ontool: (tool: Tool) => void;
    onbringback: () => void;
    onresetview: () => void;
  }

  let { tool, fallen, ontool, onbringback, onresetview }: Props = $props();

  const ICON = { size: 18, strokeWidth: 2.25 };
  const TOOLS = [
    { id: "grab", label: "Lift", icon: Hand, title: "Drag things to lift them, let go to drop or throw them" },
    { id: "slide", label: "Slide", icon: Move, title: "Drag things across the table without lifting them (or hold Shift while lifting)" },
    { id: "push", label: "Push", icon: Gauge, title: "Press on a side to measure how hard you can push" },
  ] as const;
</script>

<div class="toolbar" role="toolbar" aria-label="Table">
  {#each TOOLS as { id, label, icon: Icon, title } (id)}
    <button class={["tool", { on: tool === id }]} aria-pressed={tool === id} aria-label={label} {title} onclick={() => ontool(id)}>
      <Icon {...ICON} /><span>{label}</span>
    </button>
  {/each}
  <span class="divider" aria-hidden="true"></span>
  <button
    class="tool"
    disabled={fallen === 0}
    aria-label="Bring back what fell off"
    title={fallen === 0 ? "Nothing has fallen off the table" : "Put what fell off back on the table"}
    onclick={onbringback}
  >
    <Undo2 {...ICON} /><span>Bring back</span>{#if fallen > 0}<b>{fallen}</b>{/if}
  </button>
  <button class="tool" aria-label="Reset view" title="Back to the first view" onclick={onresetview}>
    <Focus {...ICON} /><span>Reset view</span>
  </button>
</div>

<style>
  /* Looks like the model view's toolbar (Controls.svelte). */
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
  .tool + .tool { border-left: 1px solid var(--hairline); }
  .tool:hover:not(:disabled) { background: var(--paper-sunk); }
  .tool.on, .tool.on:hover { background: var(--ink); color: var(--paper); }
  .tool:disabled { color: var(--ink-faint); cursor: default; }
  .tool:focus-visible { outline-offset: -4px; }
  .divider { width: 2px; background: var(--ink); }
  b {
    display: grid;
    place-items: center;
    min-width: 18px;
    height: 18px;
    padding: 0 4px;
    background: var(--accent);
    color: var(--on-accent);
    font: 600 11px/1 var(--font-mono);
  }

  @media (max-width: 900px) {
    .tool { padding: 0 13px; }
    .tool span { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
  }
</style>
