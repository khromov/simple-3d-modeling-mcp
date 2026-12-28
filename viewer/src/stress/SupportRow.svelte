<script lang="ts">
  import type { Support } from "../../../src/lab/types.js";
  import PlaceRow from "./PlaceRow.svelte";
  import { kindsOf, roomLabel } from "./places.js";
  import type { StressTest } from "./stress-test.svelte.js";

  interface Props {
    support: Support;
    test: StressTest;
    onpoint: (on: boolean) => void;
    /** null removes it. */
    onchange: (support: Support | null) => void;
  }

  let { support, test, onpoint, onchange }: Props = $props();

  const side = $derived("side" in support.at ? support.at.side : null);
  /** Shows when only an edge or a bump of the part reaches the wall. */
  const area = $derived(test.region(support.at)?.area);
  const areaText = $derived(area === undefined ? undefined : `touches on ${area >= 100 ? `${(area / 100).toFixed(area >= 1000 ? 0 : 1)} cm²` : `${area.toPrecision(2)} mm²`}`);
  const id = $props.id();
</script>

<PlaceRow at={support.at} {test} label={side ? roomLabel(side) : undefined} note={areaText} {onpoint} onplace={(at) => onchange({ ...support, at })} onremove={() => onchange(null)}>
  <fieldset>
    <legend class="sr-only">How it is attached</legend>
    {#each kindsOf(support.at) as kind (kind.id)}
      <label class={{ on: support.kind === kind.id }} title={kind.title}>
        <input class="sr-only" type="radio" name="{id}-kind" checked={support.kind === kind.id} onchange={() => onchange({ ...support, kind: kind.id })} />
        {kind.label}
      </label>
    {/each}
  </fieldset>
</PlaceRow>

<style>
  fieldset { flex: 1; display: flex; border: 1.5px solid var(--ink); }
  label { position: relative; flex: 1; display: grid; place-items: center; height: 28px; font-weight: 600; font-size: 12px; cursor: pointer; }
  label + label { border-left: 1.5px solid var(--ink); }
  label:hover { background: var(--paper-sunk); }
  label.on { background: var(--ink); color: var(--paper); }
  label:has(:focus-visible) { outline: 2px solid var(--accent); outline-offset: 2px; z-index: 1; }
</style>
