<script lang="ts">
  import LoaderCircle from "@lucide/svelte/icons/loader-circle";
  import TriangleAlert from "@lucide/svelte/icons/triangle-alert";

  interface Props {
    title: string;
    /** What is happening, in a line under the title. */
    detail?: string | null;
    /** It went wrong: `detail` says why. */
    failed?: boolean;
  }

  let { title, detail, failed = false }: Props = $props();
</script>

<!-- Fills its container, on the same paper as the views it stands in for. -->
<div class="loading" role="status">
  {#if failed}<TriangleAlert size={34} strokeWidth={1.75} />{:else}<LoaderCircle class="spin" size={34} strokeWidth={1.75} />{/if}
  <p class="title">{title}</p>
  {#if detail}<p>{detail}</p>{/if}
</div>

<style>
  .loading {
    flex: 1;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 6px;
    padding: 24px;
    background: radial-gradient(ellipse at 50% 45%, transparent 45%, var(--vignette)), var(--paper);
    color: var(--ink-soft);
    text-align: center;
  }
  .title { margin-top: 10px; color: var(--ink); font-size: 20px; font-weight: 650; letter-spacing: -0.01em; }
  .loading :global(.spin) { animation: spin 0.9s linear infinite; }
  @keyframes spin { to { transform: rotate(360deg); } }
</style>
