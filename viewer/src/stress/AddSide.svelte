<script lang="ts">
  import type { Side } from "../../../src/lab/types.js";
  import { SIDES } from "./places.js";

  interface Props {
    /** "held" or "loaded", for the label. */
    what: string;
    onadd: (side: Side) => void;
  }

  let { what, onadd }: Props = $props();
</script>

<!-- Clicking on the model needs a pointer; this adds a whole side from the keyboard. -->
<select
  aria-label="Add a {what} side"
  value=""
  onchange={(e) => {
    onadd(e.currentTarget.value as Side);
    e.currentTarget.value = "";
  }}
>
  <option value="" disabled>+ Add a side</option>
  {#each SIDES as { id, label } (id)}<option value={id}>{label}</option>{/each}
</select>

<style>
  select { height: 24px; padding: 0 4px; background: var(--paper-raised); color: var(--ink); border: 1.5px solid var(--ink); border-radius: 0; font: 500 11px var(--font-sans); cursor: pointer; }
</style>
