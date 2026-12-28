<script lang="ts">
  import type { Snippet } from "svelte";

  let { children }: { children: Snippet } = $props();
</script>

<!-- The numbered column of Sections next to the viewport, in every mode. -->
<aside>
  {@render children()}
</aside>

<style>
  aside {
    counter-reset: section;
    width: 336px;
    flex: none;
    display: flex;
    flex-direction: column;
    border-left: var(--rule);
    overflow-y: auto;
  }
  /* The last section sits on the bottom edge: no rule needed under it. */
  aside > :global(:last-child) { border-bottom: 0; }

  /* Narrow windows: below the viewport, and the page scrolls (see App.svelte). */
  @media (max-width: 760px) {
    aside { width: auto; border-left: 0; border-top: var(--rule); overflow: visible; }
  }
</style>
