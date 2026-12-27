<script lang="ts">
  import type { Side, Support } from "../../../src/lab/types.js";
  import { ROOM } from "./places.js";

  interface Props {
    supports: Support[];
    /** The part is attached in several places: picking adds instead of replacing. */
    several: boolean;
    /** The "pick a spot" tool is on. */
    picking: boolean;
    onpick: (side: Side) => void;
    onseveral: (on: boolean) => void;
    onspot: () => void;
    /** The pointer or focus is on a surface: show it around the model. */
    onpreview: (side: Side | null) => void;
  }

  let { supports, several, picking, onpick, onseveral, onspot, onpreview }: Props = $props();

  const isOn = (side: Side) => supports.some(({ at }) => "side" in at && at.side === side);
</script>

<div class="tiles" role="group" aria-label="What the part is attached to">
  {#each ROOM as { side, label } (side)}
    <button
      class={{ on: isOn(side) }}
      aria-pressed={isOn(side)}
      onclick={() => onpick(side)}
      onpointerenter={() => onpreview(side)}
      onpointerleave={() => onpreview(null)}
      onfocus={() => onpreview(side)}
      onblur={() => onpreview(null)}
    >
      <!-- The small square is the part, the solid shape what it is attached to. -->
      <svg viewBox="0 0 32 24" aria-hidden="true">
        {#if side === "bottom"}<rect class="wall" x="4" y="19" width="24" height="4" /><rect class="part" x="11" y="8" width="10" height="10" />
        {:else if side === "top"}<rect class="wall" x="4" y="1" width="24" height="4" /><rect class="part" x="11" y="6" width="10" height="10" />
        {:else if side === "left"}<rect class="wall" x="5" y="1" width="4" height="22" /><rect class="part" x="10" y="7" width="10" height="10" />
        {:else if side === "right"}<rect class="wall" x="23" y="1" width="4" height="22" /><rect class="part" x="12" y="7" width="10" height="10" />
        {:else if side === "back"}<rect class="wall" x="5" y="1" width="22" height="22" /><rect class="part over" x="11" y="7" width="10" height="10" />
        {:else}<rect class="part" x="11" y="7" width="10" height="10" /><rect class="glass" x="5" y="1.75" width="22" height="20.5" />{/if}
      </svg>
      {label}
    </button>
  {/each}
</div>
<div class="more">
  <label><input type="checkbox" checked={several} onchange={(e) => onseveral(e.currentTarget.checked)} /> In more than one place</label>
  <button class={["spot", { on: picking }]} aria-pressed={picking} onclick={onspot}>Pick a spot instead</button>
</div>

<style>
  .tiles { display: grid; grid-template-columns: repeat(3, 1fr); border: var(--rule); background: var(--paper-raised); }
  .tiles button {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 5px;
    padding: 9px 2px 7px;
    border: 0;
    background: none;
    font-weight: 600;
    font-size: 12px;
    cursor: pointer;
  }
  .tiles button:not(:nth-child(3n + 1)) { border-left: 1px solid var(--hairline); }
  .tiles button:nth-child(n + 4) { border-top: 1px solid var(--hairline); }
  .tiles button:hover { background: var(--paper-sunk); }
  .tiles button.on, .tiles button.on:hover { background: var(--ink); color: var(--paper); }
  .tiles button:focus-visible { outline-offset: -4px; }
  svg { width: 40px; height: 30px; }
  .wall { fill: currentColor; }
  .part { fill: var(--accent); }
  .over { stroke: var(--paper-raised); stroke-width: 1.5; }
  .on .over { stroke: var(--ink); }
  .glass { fill: currentColor; fill-opacity: 0.18; stroke: currentColor; stroke-width: 1.5; stroke-dasharray: 3 2; }

  .more { display: flex; align-items: center; justify-content: space-between; gap: 10px; margin-top: 9px; font-size: 12px; }
  label { display: flex; align-items: center; gap: 6px; cursor: pointer; }
  input { width: 14px; height: 14px; accent-color: var(--ink); }
  .spot { padding: 2px 4px; border: 0; background: none; font-weight: 600; text-decoration: underline; text-underline-offset: 3px; cursor: pointer; }
  .spot:hover, .spot.on { background: var(--ink); color: var(--paper); }
</style>
