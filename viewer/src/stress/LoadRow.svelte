<script lang="ts">
  import type { Load } from "../../../src/lab/types.js";
  import PlaceRow from "./PlaceRow.svelte";
  import { DIRECTIONS, directionOf, forceAlong, hasNormal, newtonsOf, toNewtons, toUnit, type Direction, type Unit } from "./places.js";
  import type { StressTest } from "./stress-test.svelte.js";

  interface Props {
    load: Load;
    test: StressTest;
    unit: Unit;
    onunit: (unit: Unit) => void;
    onpoint: (on: boolean) => void;
    /** null removes it. */
    onchange: (load: Load | null) => void;
  }

  let { load, test, unit, onunit, onpoint, onchange }: Props = $props();

  const region = $derived(test.region(load.at));
  const direction = $derived(directionOf(load.force, region));
  const amount = $derived(toUnit(newtonsOf(load.force), unit));

  function setAmount(input: HTMLInputElement) {
    const value = input.valueAsNumber;
    if (input.validity.valid && value > 0) onchange({ ...load, force: forceAlong(direction, toNewtons(value, unit), region, load.force) });
    else input.value = String(amount);
  }

  const setDirection = (next: Direction) => onchange({ ...load, force: forceAlong(next, newtonsOf(load.force), region, load.force) });
</script>

<PlaceRow at={load.at} {test} {onpoint} onplace={(at) => onchange({ ...load, at })} onremove={() => onchange(null)}>
  <input type="number" min="0" max="100000" step="any" value={amount} aria-label="Amount" onchange={(e) => setAmount(e.currentTarget)} />
  <select class="unit" value={unit} aria-label="Unit" onchange={(e) => onunit(e.currentTarget.value as Unit)}>
    <option value="kg">kg</option>
    <option value="N">N</option>
  </select>
  <select class="direction" value={direction} aria-label="Direction" onchange={(e) => setDirection(e.currentTarget.value as Direction)}>
    {#each DIRECTIONS as d (d.id)}
      <option value={d.id} disabled={d.vector === undefined && !hasNormal(region)}>{d.label}</option>
    {/each}
    {#if direction === "custom"}<option value="custom">Other direction</option>{/if}
  </select>
</PlaceRow>

<style>
  input, select { height: 30px; min-width: 0; padding: 0 7px; background: var(--paper); border: 1.5px solid var(--ink); border-radius: 0; }
  input { width: 76px; font: 500 13px var(--font-mono); }
  .unit { width: 54px; padding: 0 3px; }
  .direction { flex: 1; padding: 0 3px; }
</style>
