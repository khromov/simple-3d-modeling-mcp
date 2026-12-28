<script lang="ts">
  import type { StressSetup } from "../../../src/lab/types.js";

  interface Props {
    setup: StressSetup;
    onchange: (part: Partial<StressSetup>) => void;
  }

  let { setup, onchange }: Props = $props();
  const id = $props.id();

  const QUALITIES: { id: StressSetup["quality"]; label: string; title: string }[] = [
    { id: "fast", label: "Quick", title: "A rough answer in seconds" },
    { id: "normal", label: "Normal", title: "Good for most parts" },
    { id: "fine", label: "Fine", title: "For thin walls and final checks; takes longer" },
  ];

  function setTemperature(input: HTMLInputElement) {
    if (input.validity.valid && Number.isFinite(input.valueAsNumber)) onchange({ temperature: input.valueAsNumber });
    else input.value = String(setup.temperature);
  }
</script>

<div class="form">
  <div class="field">
    <label for="{id}-temperature">Room, °C</label>
    <input id="{id}-temperature" type="number" min="-40" max="200" step="any" value={setup.temperature} title="A parked car in the sun reaches 60 or more" onchange={(e) => setTemperature(e.currentTarget)} />
  </div>
  <fieldset class="field">
    <legend>Accuracy</legend>
    <div class="choices">
      {#each QUALITIES as q (q.id)}
        <label class={{ on: setup.quality === q.id }} title={q.title}>
          <input class="sr-only" type="radio" name="{id}-quality" checked={setup.quality === q.id} onchange={() => onchange({ quality: q.id })} />
          {q.label}
        </label>
      {/each}
    </div>
  </fieldset>
</div>

<style>
  .form { display: grid; grid-template-columns: 84px 1fr; gap: 10px; }
  .field { display: flex; flex-direction: column; gap: 5px; min-width: 0; border: 0; }
  .field > label, legend { color: var(--ink-soft); font-size: 12px; font-weight: 550; }
  legend { margin-bottom: 5px; }
  input[type="number"] { width: 100%; height: 36px; padding: 0 9px; background: var(--paper-raised); border: var(--rule); font: 500 13px var(--font-mono); }
  .choices { display: flex; border: var(--rule); background: var(--paper-raised); }
  .choices label { position: relative; flex: 1; display: grid; place-items: center; height: 32px; font-weight: 600; font-size: 12px; cursor: pointer; }
  .choices label + label { border-left: var(--rule); }
  .choices label:hover { background: var(--paper-sunk); }
  .choices label.on { background: var(--ink); color: var(--paper); }
  .choices label:has(:focus-visible) { outline: 2px solid var(--accent); outline-offset: 2px; z-index: 1; }
</style>
