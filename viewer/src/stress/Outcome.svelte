<script lang="ts">
  import CircleCheck from "@lucide/svelte/icons/circle-check";
  import OctagonX from "@lucide/svelte/icons/octagon-x";
  import TriangleAlert from "@lucide/svelte/icons/triangle-alert";
  import { SMALL_PRINT, verdict as judge } from "../../../src/lab/report.js";
  import Section from "../components/Section.svelte";
  import { movementText } from "./places.js";
  import SagChart from "./SagChart.svelte";
  import type { StressTest } from "./stress-test.svelte.js";

  interface Props {
    test: StressTest;
    title: string;
    /** The setup in one sentence. */
    sentence: string;
    /** The model shows the setup although there is a result. */
    showSetup: boolean;
    /** Index into the result's sag: the moment shown in the model. */
    moment: number;
  }

  let { test, title, sentence, showSetup = $bindable(), moment = $bindable() }: Props = $props();

  const status = $derived(test.status);
  const result = $derived(test.result);
  const summary = $derived(result?.summary);
  const factor = $derived(summary?.safetyFactor.value ?? 0);

  /** The same words as in the AI's report. The spot is marked in the model, so its coordinates would only be noise here. */
  const verdict = $derived(summary && judge(summary, "at the marked spot"));

  /** Read out once per change; the percentage would be read out over and over. */
  const announcement = $derived(verdict ? `${verdict.word}. ${verdict.text}` : status.state === "running" ? "Testing" : "");

  let heading = $state<HTMLElement>();
  function run() {
    // The button is about to disappear, and the verdict comes up right under the title.
    heading?.focus();
    void test.run();
  }

  const canRun = $derived(test.setup !== null && test.setup.supports.length > 0 && (test.setup.loads.length > 0 || test.setup.ownWeight));
</script>

<Section title="Force test">
  <p class="title" tabindex="-1" bind:this={heading}>{title}</p>
  <p class="sr-only" role="status">{announcement}</p>

  {#if summary && verdict}
    <div class={["verdict", verdict.level]}>
      <p class="word">
        {#if verdict.level === "bad"}<OctagonX size={22} strokeWidth={2.25} />{:else if verdict.level === "warn"}<TriangleAlert size={22} strokeWidth={2.25} />{:else}<CircleCheck size={22} strokeWidth={2.25} />{/if}
        {verdict.word}
      </p>
      <p>{verdict.text}</p>
    </div>
    <button class="btn back" onclick={() => (showSetup = !showSetup)}>{showSetup ? "Show the result" : "Back to the setup"}</button>
    <dl>
      <div><dt>{summary.tooWarm ? "Would hold cool" : "Holds"}</dt><dd>{factor >= 100 ? "100×+" : `${factor.toFixed(1)}×`}<small>this load</small></dd></div>
      <div><dt>Bends</dt><dd>{movementText(summary.maxDeflection.value)}</dd></div>
      <div><dt>Highest stress</dt><dd>{summary.maxStress.value.toPrecision(3)} MPa</dd></div>
      <div><dt>Printed weight</dt><dd>{summary.weight.toFixed(1)} g</dd></div>
    </dl>
    {#if verdict.noForecast}
      <p class="how">Sag over time is not shown, because {verdict.noForecast}</p>
    {:else}
      <SagChart sag={summary.sag} bind:moment />
    {/if}
    {#if summary.warnings.length > 0}
      <h3>Keep in mind</h3>
      <ul>
        {#each summary.warnings as warning (warning)}<li>{warning}</li>{/each}
      </ul>
    {/if}
    <p class="small">{SMALL_PRINT}</p>
  {:else if status.state === "running" || status.state === "done"}
    <div class="running">
      <span>Testing… {status.state === "running" ? Math.round(status.progress * 100) : 100}%</span>
      <progress max="1" value={status.state === "running" ? status.progress : 1} aria-label="Force test progress"></progress>
    </div>
  {:else}
    {#if status.state === "failed"}<p class="failed" role="alert">{status.message}</p>{/if}
    <p class="how">{sentence}</p>
    <button class="btn primary run" disabled={!canRun} onclick={run}>Run the test</button>
  {/if}
  {#if test.problem}<p class="failed" role="alert">{test.problem}</p>{/if}
</Section>

<style>
  .title { font-size: 20px; font-weight: 650; line-height: 1.15; letter-spacing: -0.01em; overflow-wrap: anywhere; margin-bottom: 10px; }
  .how { color: var(--ink-soft); }
  .run { width: 100%; min-height: 44px; margin-top: 12px; font-size: 14px; }
  .run:disabled { opacity: 0.55; cursor: not-allowed; }
  .back { width: 100%; min-height: 36px; margin-top: 14px; }
  .failed { margin: 8px 0; color: var(--bad); font-weight: 550; overflow-wrap: anywhere; }

  .running { display: flex; flex-direction: column; gap: 8px; font-weight: 600; }
  progress { width: 100%; height: 14px; appearance: none; border: var(--rule); background: var(--paper-raised); }
  progress::-webkit-progress-bar { background: var(--paper-raised); }
  progress::-webkit-progress-value { background: var(--accent); }
  progress::-moz-progress-bar { background: var(--accent); }

  .verdict { padding-left: 12px; border-left: 6px solid var(--state); }
  .good { --state: var(--ok); }
  .warn { --state: var(--bauhaus-yellow); }
  .bad { --state: var(--bad); }
  .word { display: flex; align-items: center; gap: 8px; font-size: 19px; font-weight: 650; line-height: 1.3; }
  .word :global(svg) { flex: none; color: var(--state); }

  dl { display: grid; grid-template-columns: 1fr 1fr; gap: 10px 14px; margin: 14px 0 16px; }
  dt { color: var(--ink-soft); font-size: 12px; }
  dd { font-size: 18px; font-weight: 650; letter-spacing: -0.01em; white-space: nowrap; }
  dd small { margin-left: 4px; font-size: 12px; font-weight: 450; letter-spacing: 0; }

  h3 { margin-top: 14px; font-size: 13px; font-weight: 650; }
  ul { margin-top: 4px; padding-left: 16px; }
  li { margin-top: 4px; font-size: 12px; }
  .small { margin-top: 12px; color: var(--ink-soft); font-size: 11px; }
</style>
