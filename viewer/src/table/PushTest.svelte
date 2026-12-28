<script lang="ts">
  import ArrowDown from "@lucide/svelte/icons/arrow-down";
  import ArrowLeft from "@lucide/svelte/icons/arrow-left";
  import ArrowRight from "@lucide/svelte/icons/arrow-right";
  import ArrowUp from "@lucide/svelte/icons/arrow-up";
  import Section from "../components/Section.svelte";
  import type { From, PushInfo, ThingInfo } from "./play.js";
  import { asWeight, formatNewtons } from "./pushing.js";

  interface Props {
    things: ThingInfo[];
    /** What the buttons push. */
    chosen: ThingInfo | undefined;
    push: PushInfo | null;
    onpush: (from: From, height: number) => void;
  }

  let { things, chosen, push, onpush }: Props = $props();
  const id = $props.id();

  /** Percent of the thing's height. */
  let height = $state(50);

  const SIDES = [
    { from: "left", label: "Push from the left", icon: ArrowRight },
    { from: "right", label: "Push from the right", icon: ArrowLeft },
    { from: "front", label: "Push from the front", icon: ArrowUp },
    { from: "back", label: "Push from the back", icon: ArrowDown },
  ] as const;

  const name = $derived(things.find((t) => t.id === push?.thing)?.name ?? "");
  const waiting = $derived(push?.state === "waiting");
  const done = $derived(push !== null && !waiting && push.state !== "pushing");
  const verdict = $derived.by(() => {
    if (!push) return "";
    if (push.state === "waiting") return "Waiting until it lies still…";
    if (push.state === "pushing") return "pushing…";
    if (push.state === "moved") return push.motion === "tips" ? "then it tips over" : "then it slides";
    if (push.state === "held") return "and it stays put";
    return "so far it stays put";
  });
</script>

<Section title="Push">
  {#snippet aside()}{push ? name : "N"}{/snippet}
  <div class={["readout", { live: push?.state === "pushing" }]}>
    {#if push}
      {#if !waiting}<p class="force">{formatNewtons(push.newtons)}</p>{/if}
      <p class="verdict">{verdict}</p>
      {#if done}<p class="like">like {asWeight(push.newtons)} pressing</p>{/if}
    {:else}
      <p class="none">Press on something with the Push tool, or use the buttons.</p>
    {/if}
  </div>
  <!-- Only results are read out, not every step of the force. -->
  <p class="sr-only" role="status">{done && push ? `${name}: ${formatNewtons(push.newtons)}, ${verdict}` : ""}</p>

  <div class="buttons" role="group" aria-label={chosen ? `Push ${chosen.name}` : "Push: choose something first"}>
    {#each SIDES as { from, label, icon: Icon } (from)}
      <button disabled={!chosen || chosen.fallen} aria-label={label} title={label} onclick={() => onpush(from, height / 100)}>
        <Icon size={18} strokeWidth={2.25} />
      </button>
    {/each}
  </div>
  <div class="height">
    <label for="{id}-height">At height</label>
    <input id="{id}-height" type="range" min="5" max="95" step="5" bind:value={height} />
    <output for="{id}-height">{height}%</output>
  </div>
</Section>

<style>
  .readout { display: flex; flex-wrap: wrap; align-items: baseline; gap: 2px 9px; min-height: 58px; padding: 9px 12px; border: var(--rule); background: var(--paper-raised); align-content: center; }
  .force { font: 500 24px/1.1 var(--font-mono); letter-spacing: -0.03em; }
  .live .force { color: var(--accent); }
  .verdict { font-weight: 600; }
  .like { width: 100%; color: var(--ink-soft); font-size: 12px; }
  .none { color: var(--ink-soft); font-size: 12px; }

  .buttons { display: grid; grid-template-columns: repeat(4, 1fr); margin-top: 10px; border: var(--rule); background: var(--paper-raised); }
  .buttons button { display: grid; place-items: center; height: 38px; border: 0; background: none; cursor: pointer; }
  .buttons button + button { border-left: var(--rule); }
  .buttons button:hover:not(:disabled) { background: var(--paper-sunk); }
  .buttons button:disabled { color: var(--ink-faint); cursor: not-allowed; }
  .buttons button:focus-visible { outline-offset: -4px; }

  .height { display: flex; align-items: center; gap: 10px; margin-top: 10px; }
  .height label { color: var(--ink-soft); font-size: 12px; font-weight: 550; white-space: nowrap; }
  .height input { flex: 1; min-width: 0; accent-color: var(--ink); }
  .height output { width: 34px; text-align: right; font: 500 12px var(--font-mono); }
</style>
