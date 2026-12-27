<script lang="ts" module>
  import type { Axis } from "../../../src/lab/types.js";

  const AXES: { id: Axis; label: string; title: string }[] = [
    { id: "z", label: "Z", title: "Printed the way it stands in the model" },
    { id: "x", label: "X", title: "Printed lying down, with the model's X axis pointing up from the bed" },
    { id: "y", label: "Y", title: "Printed lying down, with the model's Y axis pointing up from the bed" },
  ];
</script>

<script lang="ts">
  import type { Material, MaterialId, PrintSettings } from "../../../src/lab/types.js";

  interface Props {
    print: PrintSettings;
    materials: Material[];
    /** A complete, valid set of settings after each change. */
    onchange: (print: PrintSettings) => void;
  }

  let { print, materials, onchange }: Props = $props();
  const id = $props.id();

  /** The AI can set custom values; picking a plastic from the list drops them. */
  const isCustom = $derived(print.material === "custom" || print.custom !== undefined);

  function pickMaterial(material: string) {
    onchange({ ...print, material: material as MaterialId, custom: undefined });
  }

  /** Takes a typed number when it is usable; otherwise puts the old one back. */
  function setNumber(field: "walls" | "topBottomLayers" | "infill", input: HTMLInputElement) {
    const value = input.valueAsNumber;
    if (Number.isFinite(value) && input.validity.valid) onchange({ ...print, [field]: value });
    else input.value = String(print[field]);
  }
</script>

<div class="form">
  <div class="field wide">
    <label for="{id}-material">Plastic</label>
    <select id="{id}-material" value={isCustom ? "custom" : print.material} onchange={(e) => pickMaterial(e.currentTarget.value)}>
      {#each materials as m (m.id)}
        <option value={m.id}>{m.name}</option>
      {/each}
      {#if isCustom}<option value="custom" disabled>Custom values</option>{/if}
    </select>
  </div>

  <div class="field">
    <label for="{id}-walls">Walls</label>
    <input id="{id}-walls" type="number" min="1" max="50" step="1" value={print.walls} onchange={(e) => setNumber("walls", e.currentTarget)} />
  </div>
  <div class="field">
    <label for="{id}-layers">Top/bottom</label>
    <input id="{id}-layers" type="number" min="0" max="200" step="1" value={print.topBottomLayers} onchange={(e) => setNumber("topBottomLayers", e.currentTarget)} />
  </div>
  <div class="field">
    <label for="{id}-infill">Infill %</label>
    <input id="{id}-infill" type="number" min="0" max="100" step="1" value={print.infill} onchange={(e) => setNumber("infill", e.currentTarget)} />
  </div>

  <fieldset class="field wide">
    <legend>Up from the print bed</legend>
    <div class="axes">
      {#each AXES as axis (axis.id)}
        <label class={{ on: print.up === axis.id }} title={axis.title}>
          <input class="sr-only" type="radio" name="{id}-up" checked={print.up === axis.id} onchange={() => onchange({ ...print, up: axis.id })} />
          {axis.label}
        </label>
      {/each}
    </div>
  </fieldset>
</div>

<style>
  .form { display: grid; grid-template-columns: repeat(3, 1fr); gap: 12px 10px; }
  .field { display: flex; flex-direction: column; gap: 5px; min-width: 0; border: 0; }
  .wide { grid-column: 1 / -1; }
  .field > label, legend { color: var(--ink-soft); font-size: 12px; font-weight: 550; }
  legend { margin-bottom: 5px; }
  select, input[type="number"] {
    width: 100%;
    height: 36px;
    padding: 0 9px;
    background: var(--paper-raised);
    border: var(--rule);
    border-radius: 0;
  }
  input[type="number"] { font: 500 13px var(--font-mono); }

  .axes { display: flex; border: var(--rule); background: var(--paper-raised); }
  .axes label {
    position: relative;
    flex: 1;
    display: grid;
    place-items: center;
    height: 32px;
    font: 600 12px var(--font-mono);
    cursor: pointer;
  }
  .axes label + label { border-left: var(--rule); }
  .axes label:hover { background: var(--paper-sunk); }
  .axes label.on { background: var(--ink); color: var(--paper); }
  .axes label:has(:focus-visible) { outline: 2px solid var(--accent); outline-offset: 2px; z-index: 1; }
</style>
