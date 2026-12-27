<script lang="ts">
  import Plus from "@lucide/svelte/icons/plus";
  import type { Side } from "../../../src/lab/types.js";
  import { SIDES } from "./places.js";

  interface Props {
    onadd: (side: Side) => void;
  }

  let { onadd }: Props = $props();

  let side = $state<Side>("top");
</script>

<!--
  Clicking on the model needs a pointer; this adds a whole side from the keyboard. Adding takes a button:
  on Windows and Linux, a closed list changes with every press of an arrow key.
-->
<div class="add">
  <select aria-label="Side to put a weight on" bind:value={side}>
    {#each SIDES as { id, label } (id)}<option value={id}>{label}</option>{/each}
  </select>
  <button aria-label="Put a weight on this side" title="Put a weight on this side" onclick={() => onadd(side)}><Plus size={14} strokeWidth={2.5} /></button>
</div>

<style>
  .add { display: flex; }
  select, button { height: 24px; background: var(--paper-raised); color: var(--ink); border: 1.5px solid var(--ink); border-radius: 0; cursor: pointer; }
  select { padding: 0 4px; font: 500 11px var(--font-sans); }
  button { display: grid; place-items: center; width: 26px; padding: 0; border-left: 0; }
  button:hover { background: var(--ink); color: var(--paper); }
</style>
