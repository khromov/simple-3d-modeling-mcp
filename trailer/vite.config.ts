import { defineConfig } from "vite";

export default defineConfig({
  // The table's wood comes from the viewer and the track from the repository's root.
  server: { fs: { allow: [".."] }, port: 5330 },
  // One copy of three.js, also for the viewer's modules.
  resolve: { dedupe: ["three"] },
});
