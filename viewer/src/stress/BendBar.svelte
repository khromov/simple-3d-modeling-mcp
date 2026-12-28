<script lang="ts">
  import Focus from "@lucide/svelte/icons/focus";

  interface Props {
    /** Exaggerations to choose from, ascending from 1. */
    steps: number[];
    bend: number;
    onreset: () => void;
  }

  let { steps, bend = $bindable(), onreset }: Props = $props();

  const id = $props.id();
  /** The nearest step: `bend` always starts on one, but the steps change with the result. */
  const index = $derived(steps.reduce((best, s, i) => (Math.abs(s - bend) < Math.abs(steps[best] - bend) ? i : best), 0));
  const text = $derived(bend === 1 ? "real size" : `${bend.toLocaleString("en-US")}× real`);
</script>

<div class="bar">
  <label for="{id}-bend">Bending <span>drawn</span></label>
  <input id="{id}-bend" type="range" min="0" max={steps.length - 1} step="1" value={index} aria-valuetext={text} oninput={(e) => (bend = steps[e.currentTarget.valueAsNumber])} />
  <output for="{id}-bend">{text}</output>
  <button onclick={onreset} title="Back to the view it started with"><Focus size={18} strokeWidth={2.25} />Reset view</button>
</div>

<style>
  .bar {
    position: absolute;
    bottom: 20px;
    left: 50%;
    transform: translateX(-50%);
    display: flex;
    align-items: center;
    gap: 12px;
    max-width: calc(100% - 32px);
    height: 48px;
    padding-left: 14px;
    background: var(--paper-raised);
    border: var(--rule);
    box-shadow: 4px 4px 0 var(--shadow);
    white-space: nowrap;
  }
  label { font-weight: 600; font-size: 12px; white-space: pre; }
  input { width: 130px; min-width: 60px; accent-color: var(--ink); }
  output { min-width: 84px; font: 500 12px var(--font-mono); }
  button {
    display: flex;
    align-items: center;
    gap: 7px;
    height: 100%;
    padding: 0 14px;
    border: 0;
    border-left: 1px solid var(--hairline);
    background: none;
    font-weight: 600;
    font-size: 12px;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    cursor: pointer;
  }
  button:hover { background: var(--paper-sunk); }
  button:focus-visible { outline-offset: -4px; }

  @media (max-width: 900px) {
    .bar { gap: 8px; padding-left: 10px; }
    label span { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
    input { width: 70px; }
    output { min-width: 68px; font-size: 11px; }
    button { padding: 0 10px; font-size: 11px; letter-spacing: 0.02em; }
  }
</style>
