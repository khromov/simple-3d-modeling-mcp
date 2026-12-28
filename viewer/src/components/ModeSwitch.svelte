<script lang="ts" module>
  export type Mode = "model" | "table" | "stress";
</script>

<script lang="ts">
  import Box from "@lucide/svelte/icons/box";
  import Hand from "@lucide/svelte/icons/hand";
  import Weight from "@lucide/svelte/icons/weight";

  interface Props {
    mode: Mode;
    /** Flat designs can only be looked at. */
    flat: boolean;
    onselect: (mode: Mode) => void;
  }

  let { mode, flat, onselect }: Props = $props();

  const MODES = [
    { id: "model", label: "Model", icon: Box, title: "Look at the model" },
    { id: "table", label: "Try it", icon: Hand, title: "Play with the model on a wooden table" },
    { id: "stress", label: "Stress", icon: Weight, title: "Load the model and see where it bends and breaks" },
  ] as const;
</script>

<nav aria-label="Mode">
  {#each MODES as { id, label, icon: Icon, title } (id)}
    {const off = $derived(flat && id !== "model")}
    <button
      class={{ on: mode === id }}
      aria-current={mode === id ? "page" : undefined}
      disabled={off}
      title={off ? "Only for 3D models" : title}
      onclick={() => onselect(id)}
    >
      <Icon size={16} strokeWidth={2.25} /><span>{label}</span>
    </button>
  {/each}
</nav>

<style>
  nav { display: flex; border: var(--rule); background: var(--paper-raised); }
  button {
    display: flex;
    align-items: center;
    gap: 7px;
    height: 34px;
    padding: 0 14px;
    border: 0;
    background: none;
    font-weight: 600;
    font-size: 12px;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    cursor: pointer;
  }
  button + button { border-left: var(--rule); }
  button:hover:not(:disabled) { background: var(--paper-sunk); }
  button.on, button.on:hover { background: var(--ink); color: var(--paper); }
  button:disabled { color: var(--ink-faint); cursor: not-allowed; }
  button:focus-visible { outline-offset: -4px; }

  @media (max-width: 760px) {
    button { padding: 0 11px; }
    span { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
  }
</style>
