<script lang="ts">
  import type { SagPoint } from "../../../src/lab/types.js";
  import { momentText, movementText } from "./places.js";

  interface Props {
    sag: SagPoint[];
    /** Index of the moment shown in the model. */
    moment: number;
  }

  let { sag, moment = $bindable() }: Props = $props();
  const id = $props.id();

  /** Columns, not a line: the moments are steps from a day to years, not an even time axis. */
  const HEIGHT = 78;
  const WIDTH = 22;
  const top = $derived(Math.max(...sag.map((s) => s.deflection)));
  const column = (deflection: number) => (top > 0 ? Math.max(2, (deflection / top) * HEIGHT) : 2);
  /** Rounded at the data end, square on the baseline. */
  function shape(deflection: number): string {
    const h = column(deflection), r = Math.min(4, h);
    return `M0 ${HEIGHT}V${HEIGHT - h + r}q0 ${-r} ${r} ${-r}h${WIDTH - 2 * r}q${r} 0 ${r} ${r}V${HEIGHT}z`;
  }
</script>

<!-- The chart is also the time control: each column is a radio button that moves the model to that moment. -->
<fieldset>
  <legend>Sag if the load stays on</legend>
  <p class="now" aria-live="polite">{momentText(sag[moment].hours).long}: <strong>{movementText(sag[moment].deflection)}</strong></p>
  <div class="columns">
    {#each sag as point, i (point.hours)}
      {const text = $derived(momentText(point.hours))}
      <label class={{ on: i === moment }}>
        <input class="sr-only" type="radio" name="{id}-moment" checked={i === moment} aria-label="{text.long}: {movementText(point.deflection)}" onchange={() => (moment = i)} />
        <span class="value" aria-hidden="true">{movementText(point.deflection).replace(" mm", "")}</span>
        <svg width={WIDTH} height={HEIGHT} aria-hidden="true"><path d={shape(point.deflection)} /></svg>
        <span class="when" aria-hidden="true">{text.short}</span>
      </label>
    {/each}
  </div>
</fieldset>

<style>
  fieldset { min-width: 0; border: 0; }
  legend { font-size: 13px; font-weight: 650; }
  .now { margin-bottom: 4px; color: var(--ink-soft); }
  .now strong { color: var(--ink); font-weight: 650; }
  .columns { display: grid; grid-template-columns: repeat(6, 1fr); }
  label { position: relative; display: flex; flex-direction: column; align-items: center; cursor: pointer; }
  svg { display: block; }
  path { fill: var(--ink-faint); }
  label:hover path { fill: var(--ink-soft); }
  .on path, .on:hover path { fill: var(--accent); }
  /* Numbers only where they matter: the chosen, pointed-at and last column. */
  .value { visibility: hidden; font: 500 10px/1.5 var(--font-mono); color: var(--ink); }
  .on .value, label:hover .value, label:last-child .value { visibility: visible; }
  /* Its top border is the baseline, drawn through all columns. */
  .when { width: 100%; border-top: 1px solid var(--ink-faint); padding: 4px 0 3px; text-align: center; font: 500 11px var(--font-mono); color: var(--ink-soft); }
  .on .when { background: var(--ink); color: var(--paper); }
  label:has(:focus-visible) { outline: 2px solid var(--accent); outline-offset: 1px; }
</style>
