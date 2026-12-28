<script lang="ts">
  import ArrowDownToLine from "@lucide/svelte/icons/arrow-down-to-line";
  import Copy from "@lucide/svelte/icons/copy";
  import RotateCw from "@lucide/svelte/icons/rotate-cw";
  import Trash2 from "@lucide/svelte/icons/trash-2";
  import Section from "../components/Section.svelte";
  import { MAX_THINGS } from "../../../src/physics/table-contents.js";
  import type { ThingInfo } from "./play.js";
  import { formatGrams } from "./pushing.js";

  interface Props {
    things: ThingInfo[];
    /** Name of the model that is being put on the table: its row is there already. */
    arriving: string | null;
    selected: number | null;
    onselect: (id: number) => void;
    onturn: (id: number) => void;
    ondrop: (id: number) => void;
    onduplicate: (id: number) => void;
    onremove: (id: number) => void;
    onstartover: () => void;
  }

  let { things, arriving, selected, onselect, onturn, ondrop, onduplicate, onremove, onstartover }: Props = $props();

  const ICON = { size: 16, strokeWidth: 2.25 };
  const chosen = $derived(things.find((t) => t.id === selected));

  /** Scrolls the chosen row into the list, but never the page. */
  function reveal(row: HTMLElement) {
    const list = row.parentElement;
    if (!list) return;
    const above = row.offsetTop - list.offsetTop - list.clientTop, below = above + row.offsetHeight - list.clientHeight;
    if (above < list.scrollTop) list.scrollTop = above;
    else if (below > list.scrollTop) list.scrollTop = below;
  }
</script>

<Section title="On the table">
  {#snippet aside()}
    <button class="link" title="Remove everything but one copy of the model" onclick={onstartover}>Clear table</button>
  {/snippet}

  {#if things.length > 0 || arriving !== null}
    <ul>
      {#if things.length === 0}
        <li><button class="thing" disabled><span class="name">{arriving}</span><span class="mass">…</span></button></li>
      {/if}
      {#each things as t (t.id)}
        <li {@attach t.id === selected && reveal}>
          <button class={["thing", { on: t.id === selected }]} aria-pressed={t.id === selected} onclick={() => onselect(t.id)}>
            <span class="name">{t.name}{t.holds.length > 0 ? ` with ${t.holds.join(", ")}` : ""}</span>
            {#if t.version !== undefined}<span class="ver">v{t.version}</span>{/if}
            {#if t.fallen}<span class="tag">Fell off</span>{/if}
            <span class="mass">{formatGrams(t.mass)}</span>
          </button>
        </li>
      {/each}
    </ul>
    <div class="actions" role="group" aria-label={chosen ? `Do something with ${chosen.name}` : "Choose something first"}>
      <button disabled={!chosen} onclick={() => chosen && onturn(chosen.id)} title="Turn it over by a quarter">
        <RotateCw {...ICON} />Turn
      </button>
      <button disabled={!chosen} onclick={() => chosen && ondrop(chosen.id)} title="Let it fall from 20 cm">
        <ArrowDownToLine {...ICON} />Drop
      </button>
      <button disabled={!chosen || things.length >= MAX_THINGS} onclick={() => chosen && onduplicate(chosen.id)} title="Put another one beside it">
        <Copy {...ICON} />Copy
      </button>
      <button disabled={!chosen} onclick={() => chosen && onremove(chosen.id)} title="Take it off the table">
        <Trash2 {...ICON} />Remove
      </button>
    </div>
  {:else}
    <p class="none">The table is empty.</p>
  {/if}
</Section>

<style>
  .link { padding: 0; border: 0; background: none; font: 500 10px var(--font-mono); text-transform: uppercase; text-decoration: underline; text-underline-offset: 3px; cursor: pointer; }
  .link:hover { color: var(--ink); }

  /* Ends in the middle of a row when there is more to scroll to. */
  ul { max-height: 194px; overflow-y: auto; list-style: none; border: var(--rule); background: var(--paper-raised); }
  li + li { border-top: 1px solid var(--hairline); }
  .thing {
    display: flex;
    align-items: center;
    gap: 8px;
    width: 100%;
    min-height: 34px;
    padding: 0 10px;
    border: 0;
    background: none;
    text-align: left;
    cursor: pointer;
  }
  .thing:hover { background: var(--paper-sunk); }
  .thing.on { background: var(--ink); color: var(--paper); }
  .thing:focus-visible { outline-offset: -3px; }
  .name { flex: 0 1 auto; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 550; }
  .ver { font: 500 11px var(--font-mono); opacity: 0.7; }
  .tag { font-size: 9px; }
  .mass { margin-left: auto; font: 500 11px var(--font-mono); white-space: nowrap; }

  .actions { display: grid; grid-template-columns: repeat(4, 1fr); margin-top: 10px; border: var(--rule); background: var(--paper-raised); }
  .actions button {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 3px;
    height: 48px;
    border: 0;
    background: none;
    font-size: 11px;
    font-weight: 600;
    cursor: pointer;
  }
  .actions button + button { border-left: 1px solid var(--hairline); }
  .actions button:hover:not(:disabled) { background: var(--paper-sunk); }
  .actions button:disabled { color: var(--ink-faint); cursor: default; }
  .actions button:focus-visible { outline-offset: -3px; }

  .none { color: var(--ink-faint); }
</style>
