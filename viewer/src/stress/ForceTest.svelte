<script lang="ts">
  import { untrack } from "svelte";
  import type { FaceSelector, Load, Side, Support } from "../../../src/lab/types.js";
  import { loadScale } from "../../../src/lab/colors.js";
  import PrintForm from "../components/PrintForm.svelte";
  import Section from "../components/Section.svelte";
  import Sidebar from "../components/Sidebar.svelte";
  import type { ViewerConnection } from "../lib/connection.svelte.js";
  import type { ViewerMesh } from "../lib/mesh.js";
  import type { ModelUpdate } from "../lib/protocol.js";
  import BendBar from "./BendBar.svelte";
  import Conditions from "./Conditions.svelte";
  import Legend from "./Legend.svelte";
  import LoadRow from "./LoadRow.svelte";
  import Outcome from "./Outcome.svelte";
  import PickBar from "./PickBar.svelte";
  import AddSide from "./AddSide.svelte";
  import AttachTo from "./AttachTo.svelte";
  import SupportRow from "./SupportRow.svelte";
  import { amountText, bendSteps, defaultBend, directionOf, forceAlong, G, movementText, newtonsOf, niceBelow, roomLabel, roundPoint, sagFactor, setupSentence, type Unit } from "./places.js";
  import type { Hit, PlaceKind, PlaceMark, StressScene } from "./stress-scene.js";
  import { StressTest } from "./stress-test.svelte.js";

  interface Props {
    /** Fixed for the life of this component: StressMode makes a new one per version. */
    model: { info: ModelUpdate; mesh: ViewerMesh };
    connection: ViewerConnection;
    scene: StressScene;
  }

  let { model, connection, scene }: Props = $props();

  const UNIT_KEY = "stress-unit";
  function savedUnit(): Unit {
    try {
      return localStorage.getItem(UNIT_KEY) === "N" ? "N" : "kg";
    } catch {
      return "kg";
    }
  }

  // svelte-ignore state_referenced_locally
  scene.loadModel(model.mesh);
  // svelte-ignore state_referenced_locally
  const { diagonal } = scene;

  /** Drawn bending, × real. */
  let bend = $state(1);
  /** Index into summary.sag. */
  let moment = $state(0);
  /** Look at the setup although there is a result. */
  let showSetup = $state(false);

  // svelte-ignore state_referenced_locally
  const test = new StressTest(model.info.version, connection, ({ summary }) => {
    // A part that breaks is only shown right after loading, without sag.
    bend = defaultBend(summary.safetyFactor.value < 1 ? [] : summary.sag, summary.maxDeflection.value, diagonal);
    moment = 0;
    showSetup = false;
    tool = null;
  });

  let tool = $state<PlaceKind | null>(null);
  let patch = $state(false);
  /** Width of the round patch, mm. */
  let patchWidth = $state(niceBelow(Math.max(0.2, diagonal * 0.12)));
  let unit = $state<Unit>(savedUnit());
  let highlight = $state<string | null>(null);
  let spot = $state.raw<{ x: number; y: number; usage: number; stress: number; movement: number } | null>(null);

  const setup = $derived(test.setup);
  const shown = $derived(showSetup ? null : test.result);
  const peak = $derived(shown ? 1 / shown.summary.safetyFactor.value : 0);
  const sag = $derived(shown ? sagFactor(shown.summary.sag, moment) : 1);
  const steps = $derived(shown ? bendSteps(peak > 1 ? shown.summary.maxDeflection.value : (shown.summary.sag.at(-1)?.deflection ?? 0), diagonal) : [1]);

  const marks = $derived.by<PlaceMark[]>(() => {
    const marks: PlaceMark[] = [];
    setup?.supports.forEach(({ at, kind }, i) => {
      const region = test.region(at);
      const wall = "side" in at ? at.side : undefined;
      if (region) marks.push({ id: `hold-${i}`, kind: "hold", region, wall, label: wall ? roomLabel(wall) : kind === "fixed" ? "Attached" : "Touching" });
    });
    setup?.loads.forEach((load, i) => {
      const region = test.region(load.at);
      if (region) marks.push({ id: `load-${i}`, kind: "load", region, label: amountText(load, unit), force: load.force });
    });
    return marks;
  });

  $effect(() => scene.setPlaces(marks, highlight));
  $effect(() => scene.setPicking(tool !== null));
  $effect(() => {
    // The bend goes along: the effect below stays silent when the new result is drawn with the same one.
    if (shown) scene.showField(shown.field, loadScale(1 / shown.summary.safetyFactor.value), shown.summary.safetyFactor.at, untrack(() => bend * sag));
    else scene.hideField();
  });
  $effect(() => scene.setBend(bend * sag));
  $effect(() => {
    scene.setDescription(shown ? `${model.info.title}, bent and coloured by load` : `${model.info.title} with its held and loaded faces`);
  });

  /** What a click at this spot selects, and a key that is the same for every spot that selects the same. */
  function selector(hit: Hit): { key: string; at: FaceSelector } {
    const point = roundPoint(hit.at);
    return patch ? { key: `${point.join(",")}/${patchWidth}`, at: { point, radius: patchWidth / 2 } } : { key: `triangle ${hit.triangle}`, at: { point } };
  }

  async function hover(hit: Hit | null) {
    if (shown) {
      const values = hit && scene.valuesAt(hit);
      spot = hit && values ? { x: hit.x, y: hit.y, ...values } : null;
      return;
    }
    const kind = tool;
    if (!hit || !kind) {
      test.finder.stopHover();
      scene.setPreview(null);
      return;
    }
    const { key, at } = selector(hit);
    // The circle follows the pointer at once; the exact surface comes from the server.
    if (patch) scene.setPreview({ kind, ring: { at: hit.at, normal: hit.normal, radius: patchWidth / 2 } });
    const region = await test.finder.hover(key, at);
    if (region && tool === kind) scene.setPreview({ kind, region });
  }

  /** New loads repeat the last one, which is what people expect when loading several spots. */
  function newLoad(at: FaceSelector): Load {
    const last = setup?.loads.at(-1);
    if (!last) return { at, force: [0, 0, -G] };
    const direction = directionOf(last.force, test.region(last.at));
    return { at, force: direction === "into" || direction === "out" ? [0, 0, -newtonsOf(last.force)] : last.force };
  }

  /** Asked for with the checkbox; several places in the setup count as well, e.g. from the AI. */
  let wantSeveral = $state(false);
  const several = $derived(wantSeveral || (setup?.supports.length ?? 0) > 1);

  function add(kind: PlaceKind, at: FaceSelector) {
    if (!setup) return;
    if (kind === "load") return test.change({ loads: [...setup.loads, newLoad(at)] });
    // A part that is moved to the wall no longer stands on the floor, unless the user says so.
    test.change({ supports: [...(several ? setup.supports : []), { at, kind: "fixed" }] });
  }

  function attachTo(side: Side) {
    if (!setup) return;
    const same = ({ at }: Support) => "side" in at && at.side === side;
    if (!setup.supports.some(same)) add("hold", { side });
    else if (several && setup.supports.length > 1) test.change({ supports: setup.supports.filter((s) => !same(s)) });
    setTool(null);
  }

  function setSeveral(on: boolean) {
    wantSeveral = on;
    if (!on && setup && setup.supports.length > 1) test.change({ supports: setup.supports.slice(0, 1) });
  }

  function pick(hit: Hit) {
    if (!tool || shown) return;
    add(tool, selector(hit).at);
    setTool(null);
  }

  function setTool(next: PlaceKind | null) {
    tool = next;
    if (next) showSetup = true;
    else {
      test.finder.stopHover();
      scene.setPreview(null);
    }
  }

  function setUnit(next: Unit) {
    unit = next;
    try {
      localStorage.setItem(UNIT_KEY, next);
    } catch {
      // Not remembered, but it still applies here.
    }
  }

  /** A row that is removed under the pointer never says that the pointer left. */
  function changePlace(kind: PlaceKind, index: number, next: Support | Load | null) {
    if (!next) highlight = null;
    if (kind === "hold") test.setSupport(index, next as Support | null);
    else test.setLoad(index, next as Load | null);
  }

  const setPointed = (id: string | null) => (highlight = id);

  $effect(() => {
    scene.onHover = hover;
    scene.onPick = pick;
    return () => {
      scene.onHover = scene.onPick = () => {};
    };
  });

  const percent = (usage: number) => (usage < 0.01 ? "under 1%" : `${Math.round(usage * 100)}%`);
</script>

<svelte:window
  onkeydown={(e) => {
    if (e.key === "Escape" && tool) setTool(null);
  }}
/>

<div class="viewport" {@attach (container) => scene.mount(container)}>
  <!-- Registration marks in the corners, as on a drawing sheet. -->
  <span class="mark tl" aria-hidden="true"></span>
  <span class="mark tr" aria-hidden="true"></span>
  <span class="mark bl" aria-hidden="true"></span>
  <span class="mark br" aria-hidden="true"></span>

  <div class="top">
    {#if test.result}
      <div class="views" role="group" aria-label="Show">
        <button class={{ on: !shown }} aria-pressed={!shown} onclick={() => (showSetup = true)}>Setup</button>
        <button class={{ on: shown }} aria-pressed={shown !== null} onclick={() => ((showSetup = false), setTool(null))}>Result</button>
      </div>
    {/if}
    {#if tool}
      <p class="hint" role="status">
        {tool === "hold" ? "Click where the part is attached" : "Click where something presses or hangs on the part"}
        <span>Esc to stop</span>
      </p>
    {/if}
  </div>

  {#if shown}
    <Legend {peak} />
    <BendBar {steps} bind:bend onreset={() => scene.resetView()} />
    {#if spot}
      <div
        class="spot"
        {@attach (el) => {
          // Beside the pointer, on the side with more room. A style attribute would break the page's CSP; this does not.
          const left = spot!.x > el.parentElement!.clientWidth - 190;
          el.style.transform = `translate(${spot!.x + (left ? -14 : 14)}px, ${spot!.y + 14}px)${left ? " translateX(-100%)" : ""}`;
        }}
      >
        <strong>{percent(spot.usage)}</strong> of its strength
        <span>{spot.stress.toPrecision(2)} MPa · moves {movementText(spot.movement * sag)}</span>
      </div>
    {/if}
  {:else}
    <PickBar {tool} bind:patch bind:width={patchWidth} max={Math.ceil(diagonal / 2)} onselect={setTool} onreset={() => scene.resetView()} />
  {/if}
</div>

<Sidebar>
  <Outcome {test} title={model.info.title} sentence={setup ? setupSentence(setup, unit, (at) => test.region(at)) : ""} bind:showSetup bind:moment />

  <Section title="Attached to">
    {#if setup}
      <AttachTo
        supports={setup.supports}
        {several}
        picking={tool === "hold"}
        onpick={attachTo}
        onseveral={setSeveral}
        onspot={() => setTool(tool === "hold" ? null : "hold")}
        onpreview={(wall) => !tool && !shown && scene.setPreview(wall && { kind: "hold", wall })}
      />
      <ul class="below">
        {#each setup.supports as support, i (i)}
          <SupportRow {support} {test} onpoint={(on) => setPointed(on ? `hold-${i}` : null)} onchange={(next) => changePlace("hold", i, next)} />
        {:else}
          <li class="none">Nothing yet. Pick what the part stands, hangs or is screwed on.</li>
        {/each}
      </ul>
    {/if}
  </Section>

  <Section title="Weight on it">
    {#snippet aside()}<AddSide onadd={(side) => add("load", { side })} />{/snippet}
    {#if setup}
      <button class="btn pick" aria-pressed={tool === "load"} onclick={() => setTool(tool === "load" ? null : "load")}>
        {tool === "load" ? "Now click the model" : "Click where it presses or hangs"}
      </button>
      <ul>
        {#each setup.loads as load, i (i)}
          <LoadRow {load} {test} {unit} onunit={setUnit} onpoint={(on) => setPointed(on ? `load-${i}` : null)} onchange={(next) => changePlace("load", i, next)} />
        {:else}
          <li class="none">Nothing yet, for example a book on a shelf or a coat on a hook.</li>
        {/each}
      </ul>
      <label class="check">
        <input type="checkbox" checked={setup.ownWeight} onchange={(e) => test.change({ ownWeight: e.currentTarget.checked })} />
        Include the part's own weight
      </label>
    {/if}
  </Section>

  <Section title="Print">
    {#if setup}<PrintForm print={setup.print} materials={test.materials} onchange={(print) => test.change({ print })} />{/if}
  </Section>

  <Section title="Conditions">
    {#if setup}<Conditions {setup} onchange={(part) => test.change(part)} />{/if}
  </Section>
</Sidebar>

<style>
  .viewport {
    flex: 1;
    position: relative;
    min-width: 0;
    overflow: hidden;
    background: radial-gradient(ellipse at 50% 45%, transparent 45%, var(--vignette)), var(--paper);
    touch-action: none;
  }
  .mark { position: absolute; width: 18px; height: 18px; pointer-events: none; border: 0 solid var(--ink); }
  .tl { top: 12px; left: 12px; border-width: 2px 0 0 2px; }
  .tr { top: 12px; right: 12px; border-width: 2px 2px 0 0; }
  .bl { bottom: 12px; left: 12px; border-width: 0 0 2px 2px; }
  .br { bottom: 12px; right: 12px; border-width: 0 2px 2px 0; }

  .top {
    position: absolute;
    top: 22px;
    left: 40px;
    right: 40px;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 12px;
    pointer-events: none;
  }
  .views { display: flex; border: var(--rule); background: var(--paper-raised); box-shadow: 2px 2px 0 var(--shadow); pointer-events: auto; }
  .views button { height: 32px; padding: 0 13px; border: 0; background: none; font-weight: 600; font-size: 12px; cursor: pointer; }
  .views button + button { border-left: var(--rule); }
  .views button:hover { background: var(--paper-sunk); }
  .views button.on, .views button.on:hover { background: var(--ink); color: var(--paper); }
  .hint { padding: 7px 12px; background: var(--ink); color: var(--paper); font-weight: 600; font-size: 13px; }
  .hint span { margin-left: 8px; opacity: 0.7; font-weight: 450; font-size: 12px; }

  /* Tags on the model, moved by the scene every frame. */
  .viewport :global(.scene-label) { position: absolute; top: 0; left: 0; pointer-events: none; }
  .viewport :global(.scene-label[hidden]) { display: none; }
  .viewport :global(.scene-label span) {
    position: absolute;
    bottom: 7px;
    transform: translateX(-50%);
    padding: 2px 7px;
    background: var(--paper-raised);
    border: 2px solid var(--place, var(--ink));
    font: 500 11px/1.3 var(--font-mono);
    white-space: nowrap;
  }
  .viewport :global(.scene-label.hold) { --place: var(--bauhaus-blue); }
  .viewport :global(.scene-label.load) { --place: var(--bad); }
  .viewport :global(.scene-label.spot span) { bottom: 14px; background: var(--ink); color: var(--paper); }
  .viewport :global(.scene-label.behind span) { border-style: dashed; opacity: 0.7; }
  .viewport :global(.scene-label.strong) { z-index: 1; }
  .viewport :global(.scene-label.strong span) { background: var(--ink); color: var(--paper); }

  .spot {
    position: absolute;
    top: 0;
    left: 0;
    z-index: 2;
    padding: 6px 10px 7px;
    background: var(--paper-raised);
    border: var(--rule);
    box-shadow: 2px 2px 0 var(--shadow);
    font-size: 12px;
    white-space: nowrap;
    pointer-events: none;
  }
  .spot strong { font-size: 15px; font-weight: 650; }
  .spot span { display: block; color: var(--ink-soft); font: 500 11px var(--font-mono); }

  ul { display: flex; flex-direction: column; gap: 10px; list-style: none; }
  .below { margin-top: 12px; }
  .pick { width: 100%; margin-bottom: 12px; }
  .pick[aria-pressed="true"] { background: var(--ink); color: var(--paper); }
  .none { color: var(--ink-soft); font-size: 12px; }
  .check { display: flex; align-items: center; gap: 8px; margin-top: 12px; font-size: 13px; cursor: pointer; }
  .check input { width: 16px; height: 16px; accent-color: var(--ink); }
</style>
