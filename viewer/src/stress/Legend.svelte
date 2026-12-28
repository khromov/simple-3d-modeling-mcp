<script lang="ts">
  import { BREAKS_COLOR, LOAD_RAMP, loadScale } from "../../../src/lab/colors.js";

  /** Largest load / strength in the part. */
  let { peak }: { peak: number } = $props();

  const id = $props.id();
  const css = (c: readonly number[]) => `rgb(${c.join(" ")})`;
  const top = $derived(loadScale(peak));
</script>

<!-- The same ramp as the picture the AI gets (src/lab/picture.ts). SVG attributes: the CSP forbids inline styles. -->
<figure>
  <figcaption>Share of its strength in use</figcaption>
  <div class="row">
    <div class="ramp">
      <svg width="100%" height="12" aria-hidden="true">
        <defs>
          <linearGradient id="{id}-ramp">
            {#each LOAD_RAMP as color, i (i)}<stop offset={i / (LOAD_RAMP.length - 1)} stop-color={css(color)} />{/each}
          </linearGradient>
        </defs>
        <rect width="100%" height="12" fill="url(#{id}-ramp)" />
      </svg>
      <p><span>0%</span><span>{top * 100}%</span></p>
    </div>
    {#if peak > 1}
      <div class="breaks">
        <svg width="30" height="12" aria-hidden="true"><rect width="30" height="12" fill={css(BREAKS_COLOR)} /></svg>
        <p>breaks</p>
      </div>
    {/if}
  </div>
</figure>

<style>
  figure {
    position: absolute;
    top: 22px;
    right: 40px;
    padding: 7px 10px 6px;
    background: var(--paper-raised);
    border: var(--rule);
    box-shadow: 2px 2px 0 var(--shadow);
    pointer-events: none;
  }
  figcaption { margin-bottom: 5px; font-weight: 600; font-size: 12px; }
  .row { display: flex; gap: 8px; }
  .ramp { width: 170px; }
  svg { display: block; }
  p { display: flex; justify-content: space-between; margin-top: 3px; font: 500 10px var(--font-mono); color: var(--ink-soft); }
  @media (max-width: 760px) {
    figure { top: auto; bottom: 82px; right: 16px; }
    .ramp { width: 130px; }
  }
</style>
