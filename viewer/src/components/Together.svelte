<script lang="ts">
  import type { ShownObject } from "../lib/objects.js";
  import Section from "./Section.svelte";

  interface Props {
    objects: ShownObject[];
    /** Names of objects the user has hidden. */
    hidden: ReadonlySet<string>;
    ontoggle: (name: string) => void;
  }

  let { objects, hidden, ontoggle }: Props = $props();
</script>

<!-- What the AI put with the model, such as the phone in a phone case. -->
<Section title="Shown with it">
  <ul>
    {#each objects as o, i (i)}
      <li>
        <label>
          <input type="checkbox" checked={!hidden.has(o.name)} onchange={() => ontoggle(o.name)} />
          <!-- An SVG fill rather than a style attribute: the page's CSP forbids inline styles. -->
          <svg viewBox="0 0 10 10" aria-hidden="true"><rect width="10" height="10" fill={o.color} /></svg>
          <span>{o.name}</span>
        </label>
      </li>
    {/each}
  </ul>
  <p>Only for show: not part of the model or its export.</p>
</Section>

<style>
  ul { display: flex; flex-direction: column; gap: 7px; list-style: none; }
  label { display: flex; align-items: center; gap: 9px; font-weight: 550; cursor: pointer; }
  input { width: 16px; height: 16px; accent-color: var(--ink); }
  svg { flex: none; width: 14px; height: 14px; border: 1.5px solid var(--ink); }
  span { overflow-wrap: anywhere; }
  p { margin-top: 9px; color: var(--ink-soft); font-size: 12px; }
</style>
