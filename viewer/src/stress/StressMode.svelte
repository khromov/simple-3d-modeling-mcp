<script lang="ts">
  import type { ViewerConnection } from "../lib/connection.svelte.js";
  import type { ViewerMesh } from "../lib/mesh.js";
  import type { ModelUpdate } from "../lib/protocol.js";
  import ForceTest from "./ForceTest.svelte";
  import { StressScene } from "./stress-scene.js";

  interface Props {
    model: { info: ModelUpdate; mesh: ViewerMesh };
    dark: boolean;
    modelColor: string;
    connection: ViewerConnection;
  }

  let { model, dark, modelColor, connection }: Props = $props();

  // One scene for all versions, so the camera stays where it is while the AI improves the part.
  const scene = new StressScene();
  $effect(() => () => scene.dispose());
  $effect(() => scene.setTheme(dark));
  $effect(() => scene.setModelColor(modelColor));
</script>

{#key model.info.version}
  <ForceTest {model} {connection} {scene} />
{/key}
