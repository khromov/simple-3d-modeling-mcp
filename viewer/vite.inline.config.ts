import { svelte } from "@sveltejs/vite-plugin-svelte";
import { defineConfig, type Plugin } from "vite";

/**
 * Moves the script and the styles into the HTML. The page is shown inside an MCP client, in a sandbox that
 * loads nothing from elsewhere.
 */
function singleFile(): Plugin {
  return {
    name: "single-file",
    generateBundle: {
      // After Vite has listed the licenses of everything in the script.
      order: "post",
      handler(_, bundle) {
        const page = bundle["inline.html"];
        if (page?.type !== "asset") this.error("There is no inline.html");
        let html = String(page.source);
        for (const [name, file] of Object.entries(bundle)) {
          if (file === page || name.endsWith(".md")) continue;
          const link = html.indexOf(`/${name}"`);
          if (link < 0) this.error(`${name} is not linked from inline.html, so it would be missing in the client`);
          const content =
            file.type === "chunk"
              // These would end or confuse an inline script. Code only has them inside strings, where \x3C is a "<" too.
              ? `<script type="module">${file.code.replace(/<(?=\/script|!--)/gi, "\\x3C")}</script>`
              : `<style>${file.source}</style>`;
          const end = file.type === "chunk" ? "</script>" : ">";
          html = html.slice(0, html.lastIndexOf("<", link)) + content + html.slice(html.indexOf(end, link) + end.length);
          delete bundle[name];
        }
        page.source = html;
      },
    },
  };
}

/** The 3D view in the chat, for MCP clients that support MCP Apps. The viewer for the browser is in vite.config.ts. */
export default defineConfig({
  plugins: [svelte({ configFile: false }), singleFile()],
  publicDir: false,
  build: {
    outDir: "../dist/inline-view",
    emptyOutDir: true,
    modulePreload: false,
    assetsInlineLimit: Number.MAX_SAFE_INTEGER,
    chunkSizeWarningLimit: 5000,
    reportCompressedSize: false,
    license: { fileName: "THIRD-PARTY-LICENSES.md" },
    rolldownOptions: { input: "inline.html", output: { codeSplitting: false, comments: { legal: true } } },
  },
});
