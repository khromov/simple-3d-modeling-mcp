<script lang="ts">
  import Info from "@lucide/svelte/icons/info";
  import LoaderCircle from "@lucide/svelte/icons/loader-circle";
  import TriangleAlert from "@lucide/svelte/icons/triangle-alert";
  import { untrack } from "svelte";
  import { prefersReducedMotion } from "svelte/motion";
  import { fade } from "svelte/transition";
  import type { Material, PrintSettings, StressSetup } from "../../../src/lab/types.js";
  import Loading from "../components/Loading.svelte";
  import PrintForm from "../components/PrintForm.svelte";
  import Section from "../components/Section.svelte";
  import Sidebar from "../components/Sidebar.svelte";
  import { getMaterials, getSetup, putSetup } from "../lib/api.js";
  import type { ViewerConnection } from "../lib/connection.svelte.js";
  import type { ViewerMesh } from "../lib/mesh.js";
  import type { ShownObject } from "../lib/objects.js";
  import type { ModelUpdate } from "../lib/protocol.js";
  import { SetupSync } from "../stress/setup-sync.js";
  import { MAX_THINGS } from "../../../src/physics/table-contents.js";
  import AddThings from "./AddThings.svelte";
  import { EMPTY, TablePlay, type Print, type Snapshot, type Tool } from "./play.js";
  import PushTest from "./PushTest.svelte";
  import { formatGrams, formatNewtons } from "./pushing.js";
  import TableToolbar from "./TableToolbar.svelte";
  import ThingList from "./ThingList.svelte";

  interface Props {
    model: { info: ModelUpdate; mesh: ViewerMesh; objects: ShownObject[] };
    dark: boolean;
    modelColor: string;
    connection: ViewerConnection;
    /** Loaded before the mode opens, so that the menu does not fill in bit by bit. */
    start: { version: number; materials: Material[]; setup: StressSetup };
  }

  let { model, dark, modelColor, connection, start }: Props = $props();

  let table = $state.raw<Snapshot>(EMPTY);
  let label = $state<HTMLElement>();
  const play = new TablePlay(
    (snapshot) => (table = snapshot),
    (at) => {
      if (!label) return;
      label.hidden = at === null;
      if (at) label.style.transform = `translate(${Math.round(at.x)}px, ${Math.round(at.y)}px) translate(-50%, -190%)`;
    },
    (change) => connection.changeTable(change),
    (version) => connection.history.find((h) => h.version === version)?.title ?? `Version ${version}`,
  );
  $effect(() => () => play.dispose());
  $effect(() => play.stage.setTheme(dark));
  $effect(() => play.stage.setModelColor(modelColor));

  // svelte-ignore state_referenced_locally
  let materials = $state.raw<Material[]>(start.materials);
  /** The force test's setup: its print settings are the table's too. */
  // svelte-ignore state_referenced_locally
  let setup = $state.raw<StressSetup | null>(start.setup);
  let failure = $state<string | null>(null);

  const printOf = (settings: PrintSettings): Print => ({
    settings,
    friction: (materials.find((m) => m.id === settings.material) ?? materials[0])?.frictionOnWood ?? 0.3,
  });

  /** The version `setup` belongs to. */
  // svelte-ignore state_referenced_locally
  let setupOf = start.version;
  let sync = syncFor(setupOf);
  // svelte-ignore state_referenced_locally
  sync.load(start.setup);

  /** Keeps `setup` in step with the server's, which also sends back every change made here. */
  function syncFor(version: number): SetupSync {
    const own = new SetupSync(
      (edited) => putSetup(version, edited),
      (next, error) => {
        if (own !== sync) return; // another version is shown by now
        const changed = JSON.stringify(setup?.print) !== JSON.stringify(next.print);
        setup = next;
        failure = error && `The print settings could not be saved. ${error}`;
        if (changed) void play.setPrint(printOf(next.print));
      },
    );
    return own;
  }

  let latest = 0;
  async function follow({ info, mesh, objects }: Props["model"]) {
    const request = ++latest;
    try {
      const [known, stored] = await Promise.all([materials.length ? materials : getMaterials().then((r) => r.materials), getSetup(info.version)]);
      if (request !== latest) return;
      materials = known;
      if (info.version !== setupOf) {
        setup = stored;
        setupOf = info.version;
        sync = syncFor(setupOf);
      }
      sync.load(stored);
      failure = null;
      // Not always the stored one: a change made here can still be on its way to the server.
      const { print } = setup ?? stored;
      await play.follow({ version: info.version, title: info.title, mesh, objects, revision: info.objectsRevision }, printOf(print));
    } catch (e) {
      if (request === latest) failure = e instanceof Error ? e.message : String(e);
    }
  }
  // Before the first version: it brings along what is on the table in other pages.
  $effect(() => {
    const contents = connection.table;
    untrack(() => void play.arrange(contents));
  });
  $effect(() => {
    const shown = model;
    untrack(() => void follow(shown));
  });

  // Print settings changed elsewhere: by the AI, or in another window.
  $effect(() => {
    const message = connection.stressSetup;
    if (!message || message.version !== model.info.version) return;
    untrack(() => {
      // While another version is being loaded, the message can be older than what is on its way.
      if (setupOf === message.version) sync.receive(message.setup);
    });
  });

  function changePrint(print: PrintSettings) {
    if (setup) sync.edit({ ...setup, print });
  }

  const HINTS: Record<Tool, string> = {
    grab: "Drag something to lift it, let go to drop or throw it. Drag beside it to look around.",
    slide: "Drag something across the table. Drag beside it to look around.",
    push: "Press and hold on the side of something: the push grows until it gives way.",
  };

  const chosen = $derived(table.things.find((t) => t.id === table.selected));
  const fallen = $derived(table.things.filter((t) => t.fallen).length);
  const printed = $derived(table.things.find((t) => t.version === model.info.version)?.printed);
  const problem = $derived(failure ?? table.problem);
</script>

<div class="viewport" role="group" aria-label="Wooden table" {@attach (container) => play.stage.mount(container)}>
  <span class="mark tl" aria-hidden="true"></span>
  <span class="mark tr" aria-hidden="true"></span>
  <span class="mark bl" aria-hidden="true"></span>
  <span class="mark br" aria-hidden="true"></span>

  <!-- Next to the arrow; the sidebar has the same number in words. -->
  <div class="force" bind:this={label} hidden aria-hidden="true">{table.push ? formatNewtons(table.push.newtons) : ""}{table.push?.motion ? ` · ${table.push.motion}` : ""}</div>

  {#if table.ready}
    <div class="notes">
      <p class="hint">{HINTS[table.tool]}</p>
      <div role="status">
        {#if table.working}<p class="note"><LoaderCircle class="spin" size={15} strokeWidth={2.5} />{table.working}</p>{/if}
        {#if problem}<p class="note bad"><TriangleAlert size={15} strokeWidth={2.25} />{problem}</p>{/if}
      </div>
    </div>
    <TableToolbar
      tool={table.tool}
      {fallen}
      ontool={(tool) => play.setTool(tool)}
      onbringback={() => play.bringBack()}
      onresetobjects={() => play.resetObjects()}
      onresetview={() => play.stage.resetView()}
    />
  {:else}
    <!-- Until the model is on the table and the camera has found it. -->
    <div class="cover" out:fade={{ duration: prefersReducedMotion.current ? 0 : 220 }}>
      {#if problem && !table.working}
        <Loading failed title="The model could not be put on the table" detail={problem} />
      {:else}
        <Loading title="Setting the table…" detail={table.working} />
      {/if}
    </div>
  {/if}
</div>

<Sidebar>
  <Section title="Model">
    {#snippet aside()}<span class="tag">v{model.info.version}</span>{/snippet}
    <p class="title">{model.info.title}</p>
    <p class="meta">{printed !== undefined ? `Weighs ${formatGrams(printed)} printed` : table.working ? "On its way to the table…" : "Not on the table"}</p>
    {#if table.missingWalls.length > 0}
      <p class="rough bad"><TriangleAlert size={15} strokeWidth={2.25} />Some walls of {table.missingWalls.join(", ")} are too thin for the simulation. Things can pass through them.</p>
    {/if}
    {#if table.filledCorners.length > 0}
      <p class="rough"><Info size={15} strokeWidth={2.25} />The walls of {table.filledCorners.join(", ")} are thin, so inner corners are filled in here. Things may fit worse than in real life.</p>
    {/if}
  </Section>
  <ThingList
    things={table.things}
    arriving={!table.ready && !problem ? model.info.title : null}
    selected={table.selected}
    onselect={(id) => play.select(id)}
    onturn={(id) => play.turn(id)}
    ondrop={(id) => play.drop(id)}
    onduplicate={(id) => play.duplicate(id)}
    onremove={(id) => play.remove(id)}
    onstartover={() => play.startOver()}
  />
  <AddThings
    history={connection.history}
    current={model.info.version}
    full={table.things.length >= MAX_THINGS}
    onversion={(version) => play.addCopy(version)}
    onobject={(kind) => play.addObject(kind)}
  />
  <PushTest things={table.things} {chosen} push={table.push} onpush={(from, height) => chosen && play.pushFrom(chosen.id, from, height)} />
  <Section title="Print">
    {#if setup && materials.length > 0}
      <PrintForm print={setup.print} {materials} onchange={changePrint} />
    {/if}
  </Section>
</Sidebar>

<style>
  .viewport {
    flex: 1;
    position: relative;
    min-width: 0;
    overflow: hidden;
    /* The canvas is transparent: the table stands on the same paper as the model view. */
    background: radial-gradient(ellipse at 50% 45%, transparent 45%, var(--vignette)), var(--paper);
  }

  .mark { position: absolute; width: 18px; height: 18px; pointer-events: none; border: 0 solid var(--ink); }
  .tl { top: 12px; left: 12px; border-width: 2px 0 0 2px; }
  .tr { top: 12px; right: 12px; border-width: 2px 2px 0 0; }
  .bl { bottom: 12px; left: 12px; border-width: 0 0 2px 2px; }
  .br { bottom: 12px; right: 12px; border-width: 0 2px 2px 0; }

  .cover { position: absolute; inset: 0; z-index: 1; display: flex; }
  .notes { position: absolute; top: 24px; left: 24px; right: 24px; display: flex; flex-direction: column; align-items: flex-start; gap: 8px; pointer-events: none; }
  .hint, .note {
    display: flex;
    align-items: center;
    gap: 8px;
    width: fit-content;
    max-width: 440px;
    padding: 5px 10px;
    background: var(--paper-raised);
    border: var(--rule);
    font-size: 12px;
  }
  .hint { padding: 3px 9px; border: 0; color: var(--ink-soft); }
  .note + .note { margin-top: 6px; }
  .bad { color: var(--bad); font-weight: 550; }
  .notes :global(svg) { flex: none; }
  .notes :global(.spin) { animation: spin 0.8s linear infinite; }
  @keyframes spin { to { transform: rotate(360deg); } }

  .force {
    position: absolute;
    top: 0;
    left: 0;
    padding: 3px 8px;
    background: var(--ink);
    color: var(--paper);
    font: 500 14px var(--font-mono);
    white-space: nowrap;
    pointer-events: none;
  }
  .force[hidden] { display: none; }

  .title { font-size: 22px; font-weight: 650; line-height: 1.15; letter-spacing: -0.01em; overflow-wrap: anywhere; }
  .meta { margin-top: 4px; color: var(--ink-soft); }
  .rough { display: flex; gap: 8px; margin-top: 10px; font-size: 12px; font-weight: 450; color: var(--ink); }
  .rough :global(svg) { flex: none; margin-top: 1px; }
  .rough.bad :global(svg) { color: var(--bad); }
</style>
