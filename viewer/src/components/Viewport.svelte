<script lang="ts">
  import type { ViewerMesh } from "../lib/mesh.js";
  import type { ShownObject } from "../lib/objects.js";
  import { ViewerScene } from "../lib/scene.js";
  import Controls from "./Controls.svelte";
  import Logo from "./Logo.svelte";

  interface Props {
    /** The model to show; null until the first one arrives. */
    mesh: ViewerMesh | null;
    /** Other objects shown with it. */
    objects: Pick<ShownObject, "mesh">[];
    dark: boolean;
    modelColor?: string;
    /** Start with the model turning. */
    spin?: boolean;
    /** Scrolling only zooms after a click, until the pointer leaves, and a swipe up or down scrolls the page: for a view inside a page that scrolls. */
    clickToZoom?: boolean;
    /** The view cannot draw any more, and has to be made anew. */
    oncontextlost?: () => void;
  }

  let { mesh, objects, dark, modelColor = "#ff8c00", spin = false, clickToZoom = false, oncontextlost }: Props = $props();

  let edges = $state(true);
  let wireframe = $state(false);
  // svelte-ignore state_referenced_locally (only how it starts)
  let autoRotate = $state(spin);
  let grid = $state(true);
  let helpOpen = $state(false);
  let clicked = $state(false);

  const scene = new ViewerScene({ onAutoRotateStop: () => (autoRotate = false), onContextLost: () => oncontextlost?.() });
  $effect(() => () => scene.dispose());

  $effect(() => scene.setTheme(dark));
  $effect(() => scene.setModelColor(modelColor));
  $effect(() => scene.setEdges(edges));
  $effect(() => scene.setWireframe(wireframe));
  $effect(() => scene.setAutoRotate(autoRotate));
  $effect(() => scene.setGrid(grid));
  $effect(() => scene.setZoom(!clickToZoom || clicked));
  $effect(() => scene.setSwipeScrolls(clickToZoom));
  $effect(() => {
    if (mesh) scene.load(mesh);
  });
  $effect(() => scene.setObjects(mesh ? objects.map((o) => o.mesh) : []));
</script>

<!-- svelte-ignore a11y_no_static_element_interactions (only tells scrolling the page from zooming) -->
<div class="viewport" onpointerdown={() => (clicked = true)} onpointerleave={() => (clicked = false)} {@attach (container) => scene.mount(container)}>
  <!-- Registration marks in the corners, as on a drawing sheet. -->
  <span class="mark tl" aria-hidden="true"></span>
  <span class="mark tr" aria-hidden="true"></span>
  <span class="mark bl" aria-hidden="true"></span>
  <span class="mark br" aria-hidden="true"></span>

  <!-- Top-right annotations, like the legend of a drawing: which arrow is which axis, and how to move. -->
  <div class="legend">
    {#if mesh && grid}
      <ul class="axes" aria-label="Axis colours">
        {#each ["x", "y", "z"] as axis (axis)}
          <li class={axis}>
            <svg width="24" height="10" viewBox="0 0 24 10" aria-hidden="true">
              <rect y="3.5" width="16" height="3" fill="currentColor" />
              <polygon points="15,0 24,5 15,10" fill="currentColor" />
            </svg>
            {axis.toUpperCase()}
          </li>
        {/each}
      </ul>
    {/if}
    <!-- The controls, folded into a "?" box: a click opens it, another click closes it. -->
    <div class={["help", { open: helpOpen }]}>
      <div class="hints" id="view-help" aria-hidden={!helpOpen}>
        <ul class="mouse">
          <li><kbd>Drag</kbd> rotate</li>
          <li>{#if clickToZoom}<kbd>Click</kbd> and{" "}{/if}<kbd>Scroll</kbd> zoom</li>
          <li><kbd>Right-drag</kbd> or <kbd>Middle-drag</kbd> pan</li>
        </ul>
        <ul class="touch">
          <li><kbd>Drag</kbd> rotate</li>
          <li><kbd>Pinch</kbd> zoom</li>
          <li><kbd>Two fingers</kbd> pan</li>
        </ul>
      </div>
      <button
        class="toggle"
        aria-label="View controls"
        aria-expanded={helpOpen}
        aria-controls="view-help"
        onclick={() => (helpOpen = !helpOpen)}
        onkeydown={(e) => {
          if (e.key === "Escape") helpOpen = false;
        }}
      >?</button>
    </div>
  </div>

  {#if mesh}
    <Controls bind:edges bind:wireframe bind:autoRotate bind:grid onreset={() => scene.resetView()} />
  {:else}
    <div class="empty">
      <Logo size={72} />
      <p class="title">Waiting for a model</p>
      <p>Render something from your AI assistant and it appears here.</p>
    </div>
  {/if}
</div>

<style>
  .viewport {
    flex: 1;
    position: relative;
    /* So that it can become smaller again than the canvas in it. */
    min-width: 0;
    min-height: 0;
    /* The canvas is transparent: this is the paper the model is drawn on. */
    background: radial-gradient(ellipse at 50% 45%, transparent 45%, var(--vignette)), var(--paper);
  }

  .mark { position: absolute; width: 18px; height: 18px; pointer-events: none; border: 0 solid var(--ink); }
  .tl { top: 12px; left: 12px; border-width: 2px 0 0 2px; }
  .tr { top: 12px; right: 12px; border-width: 2px 2px 0 0; }
  .bl { bottom: 12px; left: 12px; border-width: 0 0 2px 2px; }
  .br { bottom: 12px; right: 12px; border-width: 0 2px 2px 0; }

  .legend {
    position: absolute;
    top: 22px;
    right: 40px;
    left: 40px;
    display: flex;
    flex-direction: column;
    align-items: flex-end;
    gap: 10px;
    pointer-events: none;
  }
  .help {
    display: flex;
    align-items: stretch;
    background: var(--paper-raised);
    border: var(--rule);
    box-shadow: 2px 2px 0 var(--shadow);
    pointer-events: auto;
  }
  /* Folded to nothing until the "?" is clicked. */
  .hints {
    max-width: 0;
    overflow: hidden;
    opacity: 0;
    transition: max-width 220ms ease, opacity 160ms ease;
  }
  .open .hints { max-width: 560px; opacity: 1; }
  .hints ul {
    display: flex;
    align-items: center;
    gap: 14px;
    height: 100%;
    padding: 0 12px;
    list-style: none;
    color: var(--ink-soft);
    font-size: 12px;
    white-space: nowrap;
  }
  /* Mouse controls, or the touch gestures on a touch screen. */
  .hints .touch { display: none; }
  @media (pointer: coarse) {
    .hints .mouse { display: none; }
    .hints .touch { display: flex; }
  }
  /* One line is too long here, as in the view in the chat. */
  @media (max-width: 620px) {
    .help { max-width: 100%; }
    .hints { transition: none; }
    .open .hints ul { flex-wrap: wrap; gap: 6px 14px; padding: 6px 12px; line-height: 1.8; white-space: normal; }
    kbd { white-space: nowrap; }
  }
  .toggle {
    flex: none;
    width: 28px;
    height: 28px;
    border: 0;
    background: none;
    font-weight: 700;
    font-size: 15px;
    line-height: 1;
    cursor: pointer;
  }
  .toggle:hover { background: var(--paper-sunk); }
  .open .toggle { background: var(--ink); color: var(--paper); }
  .toggle:focus-visible { outline-offset: 3px; }
  kbd {
    margin-right: 3px;
    padding: 1px 5px;
    border: 1.5px solid var(--ink-faint);
    border-bottom-width: 3px;
    font: 500 10px var(--font-mono);
    text-transform: uppercase;
    color: var(--ink);
  }

  .axes { display: flex; gap: 14px; list-style: none; font: 500 11px var(--font-mono); }
  .axes li { display: flex; align-items: center; gap: 5px; }
  .x svg { color: var(--axis-x); }
  .y svg { color: var(--axis-y); }
  .z svg { color: var(--axis-z); }

  .empty {
    position: absolute;
    inset: 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 6px;
    padding: 24px;
    text-align: center;
    color: var(--ink-soft);
  }
  .empty .title { margin-top: 18px; color: var(--ink); font-size: 22px; font-weight: 650; letter-spacing: -0.01em; }
</style>
