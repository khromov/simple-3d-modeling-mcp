<script lang="ts">
  import ExternalLink from "@lucide/svelte/icons/external-link";
  import Maximize2 from "@lucide/svelte/icons/maximize-2";
  import Minimize2 from "@lucide/svelte/icons/minimize-2";
  import { onMount } from "svelte";
  import { PREVIEW_META, VIEWER_TOOL, type Preview } from "../../../src/inline/protocol.js";
  import Loading from "../components/Loading.svelte";
  import Viewport from "../components/Viewport.svelte";
  import { formatLength } from "../lib/format.js";
  import type { ViewerMesh } from "../lib/mesh.js";
  import { Host, type HostContext, type ToolResult } from "./host.js";
  import { loadMeshes } from "./load.js";

  /** The tool's picture stands in when loading the model takes longer than this. */
  const PATIENCE_MS = 1500;
  const ICON = { size: 16, strokeWidth: 2.25 };

  let context = $state.raw<HostContext>({});
  let connected = $state(false);
  let result = $state.raw<ToolResult | null>(null);
  let cancelled = $state(false);
  let meshes = $state.raw<ViewerMesh[] | null>(null);
  /** Why there is only a picture. */
  let problem = $state<string | null>(null);
  let slow = $state(false);
  /** Counts up to draw the model in a new viewport, after the browser took the WebGL context of the last one. */
  let viewport = $state(0);
  let height = $state(0);

  const preview = $derived(result?._meta?.[PREVIEW_META] as Preview | undefined);
  const picture = $derived.by(() => {
    const image = result?.content?.find((c) => c.type === "image");
    return image && `data:${image.mimeType};base64,${image.data}`;
  });
  const size = $derived(preview?.size.slice(0, preview.is2D ? 2 : 3).map(formatLength).join(" × "));
  const dark = $derived(context.theme ? context.theme === "dark" : matchMedia("(prefers-color-scheme: dark)").matches);
  const fullscreen = $derived(context.displayMode === "fullscreen");
  /** The client has set the height, and the view fills it. */
  const fill = $derived(fullscreen || context.containerDimensions?.height !== undefined);
  const inset = $derived(context.safeAreaInsets);
  const sizeLabel = $derived(fullscreen ? "Leave full screen" : "Full screen");

  const host = new Host((message) => parent.postMessage(message, "*"), {
    oncontext: (next) => (context = next),
    onresult: (next) => void show(next),
    oncancelled: () => (cancelled = true),
    onteardown: () => (meshes = null), // gives the WebGL context back
  });

  /** Settles once the view has been on screen. A chat can hold dozens: those that nobody scrolls to load no model and take no graphics memory. */
  let wasSeen: () => void;
  const seen = new Promise<void>((resolve) => (wasSeen = resolve));
  function watchForSight(main: HTMLElement) {
    const observer = new IntersectionObserver((entries) => {
      if (!entries.some((e) => e.isIntersecting)) return;
      observer.disconnect();
      wasSeen();
    });
    observer.observe(main);
    return () => observer.disconnect();
  }

  onMount(() => {
    const receive = (e: MessageEvent) => {
      if (e.source === parent) host.receive(e.data);
    };
    addEventListener("message", receive);
    host.connect().then(
      () => (connected = true),
      (e) => console.error("The client did not accept the view", e),
    );
    return () => removeEventListener("message", receive);
  });

  async function show(next: ToolResult) {
    result = next;
    meshes = problem = null;
    slow = false;
    if (next.isError) return;
    if (!preview || !host.canCallTools) {
      problem = "Shown as a picture: this client cannot load the 3D model.";
      return;
    }
    const patience = setTimeout(() => (slow = true), PATIENCE_MS);
    try {
      await seen;
      if (result !== next) return;
      const loaded = await loadMeshes(host, preview);
      if (result === next) meshes = loaded;
    } catch (e) {
      if (result === next) problem = (e as Error).message;
    } finally {
      clearTimeout(patience);
    }
  }

  function drawingFailed(e: unknown) {
    console.error("Could not draw the model", e);
    meshes = null;
    problem = "Shown as a picture: 3D graphics (WebGL) are not available here.";
  }

  $effect(() => {
    document.documentElement.dataset.theme = dark ? "dark" : "light";
  });
  $effect(() => {
    if (connected && !fill) host.resize(innerWidth, height);
  });
</script>

<main {@attach watchForSight} class={{ fill }} bind:offsetHeight={height} style:max-height={fill ? null : `${context.containerDimensions?.maxHeight ?? 6000}px`}>
  {#if cancelled || result?.isError}
    <p class="nothing">{cancelled ? "Stopped before the model was done." : "No preview: this version could not be made. The AI has the details."}</p>
  {:else}
    <div
      class="sheet"
      style:padding-top="{inset?.top ?? 0}px"
      style:padding-right="{inset?.right ?? 0}px"
      style:padding-bottom="{inset?.bottom ?? 0}px"
      style:padding-left="{inset?.left ?? 0}px"
    >
      {#if preview}
        <header>
          <h1>{preview.title}</h1>
          <p>{size} mm</p>
          <p class="objects">{preview.objects.length > 0 ? `· with ${preview.objects.join(", ")}` : ""}</p>
          {#if host.canCallTools && meshes}
            <button
              onclick={() => host.callTool(VIEWER_TOOL, { viewer: preview.viewer }).catch((e) => console.error("Could not open the viewer", e))}
              aria-label="Open the viewer in the browser"
              title="Open the viewer in the browser: history, Try it, Stress and slicers"
            >
              <ExternalLink {...ICON} />
            </button>
          {/if}
          {#if fullscreen || context.availableDisplayModes?.includes("fullscreen")}
            <button
              onclick={() => host.setDisplayMode(fullscreen ? "inline" : "fullscreen").catch((e) => console.error("Could not change the size", e))}
              aria-label={sizeLabel}
              title={sizeLabel}
            >
              {#if fullscreen}<Minimize2 {...ICON} />{:else}<Maximize2 {...ICON} />{/if}
            </button>
          {/if}
        </header>
      {/if}

      {#if meshes}
        <svelte:boundary onerror={drawingFailed}>
          {#key viewport}
            <Viewport mesh={meshes[0]} objects={meshes.slice(1).map((mesh) => ({ mesh }))} {dark} spin={preview?.spin} clickToZoom={!fullscreen} oncontextlost={() => viewport++} />
          {/key}
        </svelte:boundary>
      {:else if picture && (problem || slow)}
        <figure>
          <img src={picture} alt="Preview of {preview?.title ?? 'the model'}" />
          <figcaption role="status">{problem ?? "Loading the 3D model…"}</figcaption>
        </figure>
      {:else}
        <Loading title={problem ? "No preview" : result ? "Loading the model…" : "Building the model…"} detail={problem} failed={problem !== null} />
      {/if}
    </div>
  {/if}
</main>

<style>
  main { overflow: hidden; }
  main.fill, .fill .sheet { height: 100vh; }

  .sheet { display: flex; flex-direction: column; height: clamp(320px, 62vw, 480px); max-height: inherit; }

  header {
    display: flex;
    align-items: center;
    gap: 10px;
    min-height: 40px;
    padding: 0 6px 0 14px;
    background: var(--paper-raised);
    border-bottom: var(--rule);
  }
  h1 { flex: 0 1 auto; font-size: 15px; font-weight: 650; }
  header p { flex: none; color: var(--ink-soft); font: 500 12px var(--font-mono); }
  header .objects { flex: 1 1 0; }
  h1, header p { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  button {
    flex: none;
    display: grid;
    place-items: center;
    width: 32px;
    height: 32px;
    border: 0;
    background: none;
    cursor: pointer;
  }
  button:hover { background: var(--paper-sunk); }

  figure { flex: 1; min-height: 0; display: flex; flex-direction: column; background: var(--paper); }
  img { flex: 1; min-height: 0; width: 100%; object-fit: contain; }
  figcaption { padding: 6px 14px 8px; color: var(--ink-soft); font-size: 12px; }

  .nothing { padding: 12px 14px; color: var(--ink-soft); }
</style>
