<script lang="ts">
  import Book from "@lucide/svelte/icons/book";
  import Coffee from "@lucide/svelte/icons/coffee";
  import Plus from "@lucide/svelte/icons/plus";
  import Smartphone from "@lucide/svelte/icons/smartphone";
  import Weight from "@lucide/svelte/icons/weight";
  import type { ObjectKind } from "../../../src/physics/objects.js";
  import Section from "../components/Section.svelte";
  import type { HistoryEntry } from "../lib/protocol.js";

  interface Props {
    history: HistoryEntry[];
    /** The version the viewer is showing. */
    current: number;
    full: boolean;
    onversion: (version: number, title: string) => void;
    onobject: (kind: ObjectKind) => void;
  }

  let { history, current, full, onversion, onobject }: Props = $props();

  const OBJECTS = [
    { kind: "phone", label: "Phone", icon: Smartphone, title: "A phone, 185 g" },
    { kind: "mug", label: "Mug", icon: Coffee, title: "An empty mug, 340 g" },
    { kind: "book", label: "Book", icon: Book, title: "A book, 480 g" },
    { kind: "weight", label: "1 kg", icon: Weight, title: "A 1 kg weight of cast iron" },
  ] as const;

  const newestFirst = $derived(history.slice().reverse());
  let picked = $state<number | null>(null);
  /** The version in the list: the one picked here while it exists, else the one on show. */
  const version = $derived(newestFirst.some((h) => h.version === picked) ? picked : current);

  function add() {
    const entry = history.find((h) => h.version === version);
    if (entry) onversion(entry.version, entry.title);
  }
</script>

<Section title="Add">
  <div class="copy">
    <label>
      <span class="sr-only">Version to add</span>
      <select value={version} onchange={(e) => (picked = Number(e.currentTarget.value))}>
        {#each newestFirst as h (h.version)}
          <option value={h.version}>v{h.version} · {h.title}</option>
        {/each}
      </select>
    </label>
    <button class="btn" disabled={full} onclick={add} title="Put a copy of this version on the table"><Plus size={16} strokeWidth={2.5} />Copy</button>
  </div>
  <div class="objects" role="group" aria-label="Everyday objects">
    {#each OBJECTS as { kind, label, icon: Icon, title } (kind)}
      <button disabled={full} {title} aria-label="Add {title.toLowerCase()}" onclick={() => onobject(kind)}>
        <Icon size={20} strokeWidth={2} />{label}
      </button>
    {/each}
  </div>
  {#if full}<p class="note">The table is full. Remove something to add more.</p>{/if}
</Section>

<style>
  .copy { display: grid; grid-template-columns: 1fr auto; gap: 10px; }
  label { min-width: 0; }
  select { width: 100%; height: 40px; padding: 0 9px; background: var(--paper-raised); border: var(--rule); border-radius: 0; font-weight: 500; text-overflow: ellipsis; }
  .btn:disabled { color: var(--ink-faint); cursor: not-allowed; }

  .objects { display: grid; grid-template-columns: repeat(4, 1fr); margin-top: 14px; border: var(--rule); background: var(--paper-raised); }
  .objects button {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 5px;
    height: 58px;
    border: 0;
    background: none;
    font-size: 12px;
    font-weight: 600;
    cursor: pointer;
  }
  .objects button + button { border-left: var(--rule); }
  .objects button:hover:not(:disabled) { background: var(--paper-sunk); }
  .objects button:disabled { color: var(--ink-faint); cursor: not-allowed; }
  .objects button:focus-visible { outline-offset: -4px; }
  .note { margin-top: 8px; color: var(--ink-soft); font-size: 12px; }
</style>
