<script lang="ts">
  import Appearance from "./components/Appearance.svelte";
  import Code from "./components/Code.svelte";
  import Dimensions from "./components/Dimensions.svelte";
  import Export from "./components/Export.svelte";
  import History from "./components/History.svelte";
  import Loading from "./components/Loading.svelte";
  import Section from "./components/Section.svelte";
  import Sidebar from "./components/Sidebar.svelte";
  import Together from "./components/Together.svelte";
  import TopBar from "./components/TopBar.svelte";
  import type { Mode } from "./components/ModeSwitch.svelte";
  import Viewport from "./components/Viewport.svelte";
  import { ViewerConnection } from "./lib/connection.svelte.js";
  import { modelTitle } from "./lib/format.js";
  import { decodeViewerMesh, type ViewerMesh } from "./lib/mesh.js";
  import type { ShownObject } from "./lib/objects.js";
  import type { ModelUpdate } from "./lib/protocol.js";
  import { untrack } from "svelte";
  import type { Material, StressSetup } from "../../src/lab/types.js";
  import { getMaterials, getSetup } from "./lib/api.js";

  const THEME_KEY = "viewer-theme";
  const PAGE_TITLE = document.title;

  /** The theme picked with the toggle, else the OS preference. */
  function initialDark(): boolean {
    try {
      const saved = localStorage.getItem(THEME_KEY);
      if (saved) return saved === "dark";
    } catch {
      // Storage can be unavailable; fall back to the OS preference.
    }
    return matchMedia("(prefers-color-scheme: dark)").matches;
  }

  let model = $state.raw<{ info: ModelUpdate; mesh: ViewerMesh; objects: ShownObject[] } | null>(null);
  let hiddenObjects = $state.raw<ReadonlySet<string>>(new Set());
  function toggleObject(name: string) {
    const next = new Set(hiddenObjects);
    if (!next.delete(name)) next.add(name);
    hiddenObjects = next;
  }
  let dark = $state(initialDark());
  let modelColor = $state("#ff8c00");

  function toggleTheme() {
    dark = !dark;
    try {
      localStorage.setItem(THEME_KEY, dark ? "dark" : "light");
    } catch {
      // Not remembered, but the toggle still works.
    }
  }

  // Only the most recent update is shown, even if an older mesh download finishes later.
  let latestUpdate = 0;
  async function showUpdate(info: ModelUpdate) {
    const request = ++latestUpdate;
    try {
      const load = async (path: string) => {
        const res = await fetch(path);
        if (!res.ok) throw new Error(`${path}: ${res.status}`);
        return decodeViewerMesh(await res.arrayBuffer());
      };
      const [mesh, ...meshes] = await Promise.all([`/mesh/${info.version}`, ...info.objects.map((_, i) => `/mesh/${info.version}/${i}`)].map(load));
      if (request === latestUpdate) model = { info, mesh, objects: info.objects.map((o, i) => ({ ...o, mesh: meshes[i] })) };
    } catch (err) {
      console.error(`Could not load model v${info.version}`, err);
    }
  }

  // The mode is in the address, so a reload stays in it.
  const modeFromUrl = (): Mode => (location.hash === "#table" ? "table" : location.hash === "#stress" ? "stress" : "model");
  let wanted = $state<Mode>(modeFromUrl());
  /** 2D designs can only be looked at; the wanted mode comes back with the next 3D model. */
  const mode = $derived<Mode>(model?.info.is2D ? "model" : wanted);
  function selectMode(next: Mode) {
    wanted = next;
    history.replaceState(null, "", next === "model" ? location.pathname : `#${next}`);
  }

  // Loaded on first use: the physics engine alone is several MB.
  let TableMode = $state.raw<typeof import("./table/TableMode.svelte").default>();
  let StressMode = $state.raw<typeof import("./stress/StressMode.svelte").default>();
  /** What the table starts with, so that its menu is complete from the first frame. */
  let start = $state.raw<{ version: number; materials: Material[]; setup: StressSetup } | null>(null);
  let failed = $state<Mode | null>(null);
  /** The view on screen. It only changes once the next one can be drawn complete. */
  let view = $state<Mode | null>(null);

  async function open(next: Mode, version: number | undefined) {
    failed = null;
    try {
      if (next === "table" && version !== undefined) {
        const [module, { materials }, setup] = await Promise.all([import("./table/TableMode.svelte"), getMaterials(), getSetup(version)]);
        TableMode = module.default;
        start = { version, materials, setup };
      } else if (next === "stress") {
        const [module] = await Promise.all([import("./stress/StressMode.svelte"), getMaterials()]);
        StressMode = module.default;
      }
    } catch (e) {
      console.error(`Could not open the ${next} mode`, e);
      if (mode === next) failed = next;
    }
    if (mode === next) view = next;
  }
  $effect(() => {
    const next = mode;
    if (next === untrack(() => view)) return;
    // Opened at this address: without a model there is only the model view, which says so.
    const expected = connection.known ? connection.history.length > 0 : connection.status !== "disconnected";
    if (next === "model" || (!model && !expected)) view = "model";
    else if (model) void open(next, untrack(() => model?.info.version));
  });

  const connection = new ViewerConnection(showUpdate, selectMode);
  $effect(() => {
    connection.connect();
    return () => connection.close();
  });

  $effect(() => {
    document.documentElement.dataset.theme = dark ? "dark" : "light";
  });
  $effect(() => {
    document.title = model ? `${modelTitle(model.info)} — ${PAGE_TITLE}` : PAGE_TITLE;
  });
</script>

<div class="app">
  <TopBar status={connection.status} {dark} {mode} flat={model?.info.is2D ?? false} onselectmode={selectMode} ontoggletheme={toggleTheme} />

  <main>
    {#if view === null || (failed && failed === view)}
      <!-- Only when the page is opened or reloaded in a mode: otherwise the view before it stays until this one is ready. -->
      {#if failed}
        <Loading failed title={failed === "table" ? "The table could not be loaded" : "The force test could not be loaded"} detail="Reload the page to try again." />
      {:else}
        <Loading title={mode === "table" ? "Setting the table…" : "Loading the force test…"} />
      {/if}
      <Sidebar><span></span></Sidebar>
    {:else if view === "table" && model && TableMode && start}
      <TableMode {model} {dark} {modelColor} {connection} {start} />
    {:else if view === "stress" && model && StressMode}
      <StressMode {model} {dark} {modelColor} {connection} />
    {:else}
      <Viewport mesh={model?.mesh ?? null} objects={model?.objects.filter((o) => !hiddenObjects.has(o.name)) ?? []} {dark} {modelColor} />

      <Sidebar>
        <Section title="Model">
          {#snippet aside()}
            {#if model}
              <span class="tag">v{model.info.version}</span>
              <span class="tag">{model.info.is2D ? "2D" : "3D"}</span>
            {/if}
          {/snippet}
          {#if model}
            <p class="title">{model.info.title}</p>
            {#if model.info.is2D}<p class="meta">Flat shape, shown 1 mm thick</p>{/if}
          {:else}
            <p class="title none">No model yet</p>
          {/if}
        </Section>
        {#if model && model.objects.length > 0}
          <Together objects={model.objects} hidden={hiddenObjects} ontoggle={toggleObject} />
        {/if}
        <Dimensions model={model?.info ?? null} />
        <History entries={connection.history} active={model?.info.version} onselect={(version) => connection.requestModel(version)} />
        <Code version={model?.info.version} title={model?.info.title} />
        <Appearance bind:color={modelColor} />
        {#if model}
          <Export version={model.info.version} />
        {/if}
      </Sidebar>
    {/if}
  </main>
</div>

<style>
  .app { display: flex; flex-direction: column; height: 100%; }
  main { flex: 1; display: flex; min-height: 0; }

  .title { font-size: 22px; font-weight: 650; line-height: 1.15; letter-spacing: -0.01em; overflow-wrap: anywhere; }
  .title.none { color: var(--ink-faint); }
  .meta { margin-top: 4px; color: var(--ink-soft); font-size: 12px; }

  /* Narrow windows: the viewport on top, the sidebar below it, and the page scrolls. */
  @media (max-width: 760px) {
    :global(body) { overflow: auto; }
    .app { height: auto; }
    main { flex-direction: column; }
    main > :global(.viewport) { flex: none; height: 62vh; }
  }
</style>
