# AGENTS.md

Guidance for AI coding agents working in this repository.

## What this is

Sketchpad 3D (`sketchpad-3d-model-mcp` on npm, formerly `@khromov/simple-3d-modeling-mcp`) is an MCP server (stdio) that lets AI assistants write OpenSCAD models, preview them, and export files. OpenSCAD runs bundled as WebAssembly (zero setup, OpenSCAD's official nightly build); an installed OpenSCAD is never used. It also ships a local browser viewer (a Vite + Svelte 5 app in `viewer/`), a 3D view that clients with MCP Apps show in the chat, and a Claude Desktop `.mcpb` bundle.

## Commands

```bash
npm install
npm run assets       # populate assets/ (OpenSCAD WASM, fonts, BOSL2) — needs network the first time
npm run build        # clean dist/, fetch assets, build the viewer page and the view for the chat (Vite → dist/viewer-ui, dist/inline-view), compile with tsc
npm run build:viewer # only the viewer page and the view for the chat
npm run dev:viewer   # viewer UI with hot reload, against a real ViewerServer seeded with sample models
npm run typecheck    # sources (tsconfig.json), tests (tsconfig.test.json), viewer (svelte-check)
npm test             # vitest; runs `npm run assets` and `npm run build:viewer` first
npx vitest run tests/rendering/software-renderer.test.ts   # a single file
FUZZ_RUNS=100000 npx vitest run tests/fuzz   # the property tests with more random inputs than the usual 200
bun --bun vitest run # the same suite on the Bun runtime (CI runs latest Bun)
npm run test:parity  # build, then run the stdio scenario on Node and on Bun and compare every response and exported file
npm run build:mcpb   # Claude Desktop extension → sketchpad-3d.mcpb
node scripts/capture-mcp-traffic.mjs out.json   # record the built server's stdio JSON-RPC traffic (diff two runs)
```

Node 22, 24 or 26, or Bun 1.5.0 or newer (see `engines`; `.nvmrc` pins Node 22). Run `npm run typecheck` and `npm test` before finishing any change. The full suite takes about 6 seconds, but `tests/package-manifest.test.ts` downloads npm 12.2.3 via `npx`, so it needs network.

## Layout

```
src/index.ts            stdio entry point: reads env config, creates the WASM engine, starts the server (tmcp StdioTransport)
src/server.ts           every MCP tool and resource (tmcp `server.tool` / `server.resource` + titles + annotations)
src/config.ts           OPENSCAD_* environment variables
src/terminal.ts         text with a link to the website's setup guide, for people who start the server in a terminal
src/launch.ts           starts a slicer or the browser without waiting for it to be closed
src/model-service.ts    evaluates models and caches meshes per (engine, source hash, params)
src/paths.ts            package root / assets / version lookup (works from src/, dist/ and the .mcpb)
src/cheatsheet.ts       cheatsheet text + SERVER_INSTRUCTIONS sent to clients
src/library-docs.ts     BOSL2 reference for library_docs, parsed from the doc comments in assets/libraries/BOSL2
src/engine/
  types.ts              Engine interface, PreparedSource, RunJob/RunResult, EngineLog
  base-engine.ts        shared computeMesh (OFF/STL, 2D fallback) / exportFormat / validate on top of run()
  wasm-engine.ts        worker pool with per-job timeouts; mounts fonts/BOSL2/user files into MEMFS
  wasm-worker.ts        runs one OpenSCAD WASM instance per job; compiles openscad.wasm once per worker (see constraints below)
  source.ts             code/file input → PreparedSource; collects include/use/import dependencies, and evaluates again with files only OpenSCAD could name
  vfs.ts                where host files are in OpenSCAD's virtual filesystem
  output.ts             classifies OpenSCAD output into errors / warnings / echo
  params.ts             `-D name=value` formatting and validation
src/lab/                physics lab, shared by the table and the force test
  types.ts              vocabulary and units (mm, kg, N, MPa, °C, hours); types only
  materials.ts          printed plastics with a source per number, default print settings, infill stiffness
  voxelize.ts           mesh → cells with wall/infill shares; mass, centre and inertia of the printed part
  faces.ts              picks surface by side, point (with radius) or box, cut to the selection
  objects.ts            other objects shown with the model (show_with_model): placing, free places beside the model, weight, exact overlap via OpenSCAD
  setup.ts / lab.ts     zod schemas and defaults / setup, running test and result per model version
  report.ts / picture.ts / colors.ts   verdict and text / PNG for the AI / colour scale (report and colors also run in the page)
src/fea/                force test solver: 8-node bricks on a voxel grid, multigrid-preconditioned CG, in a worker thread
src/physics/            table: Rapier world (world.ts, also runs in the page), collision shapes, free places (spots.ts), everyday objects, headless tests; table-contents.ts is what lies on the table in every page
src/geometry/           Mesh type, OFF/STL parsers, stats, number of separate solids, STL/OBJ/OFF/3MF writers, minimal zip
src/rendering/          camera conventions, software rasteriser, previews (single/multiview/turntable), PNG/APNG codec, bitmap font
src/viewer/             local HTTP + WebSocket viewer server (serves dist/viewer-ui, mesh/STL/3MF, slicer launch, version history); lab-routes.ts has the /lab/ endpoints
src/inline/             the 3D view in the chat (MCP Apps), server side: which clients have it, the page, the models it can load; protocol.ts is shared with the view
viewer/                 the viewer page: Vite + Svelte 5 npm workspace, built into dist/viewer-ui (three.js bundled)
  src/App.svelte        state and layout: WebSocket connection, current model, theme, model colour
  src/app.css           design tokens (light "paper" / dark "blueprint" themes), fonts, shared .btn/.tag styles
  src/components/       TopBar (status, theme toggle), Viewport (canvas + overlays), Controls (view toolbar),
                        numbered sidebar Sections (Dimensions, History, Code, Appearance, Export), CodeView, Logo
  src/table/            "Try it" mode, the table (loaded on demand): Rapier in the page, collision shapes built in a web worker;
                        presses.ts clicks buttons that are pressed while a thing is held, for which the browser sends no click
  src/stress/           Stress mode (loaded on demand): face picking, loads, bent part, sag chart
  src/lib/highlight.ts  OpenSCAD tokenizer for the read-only code view (tokens are rendered as text, never HTML)
  src/lib/scene.ts      three.js scene: model, edges, grid, axes, lights, orbit camera
  src/lib/mesh.ts       decodes the server's binary mesh (encodeViewerMesh in src/viewer/viewer-server.ts)
  src/lib/protocol.ts   WebSocket message types the server sends
  src/inline/           the view in the chat: host.ts talks to the client (postMessage), load.ts gets the meshes; reuses Viewport.svelte.
                        Built from inline.html by vite.inline.config.ts into one file
  dev/sample-server.ts  `npm run dev:viewer` backend (loaded by vite.config.ts through Vite's module runner)
scripts/fetch-assets.mjs  builds assets/ (OpenSCAD WASM, fonts, BOSL2; git-ignored, shipped in the npm package and .mcpb)
scripts/build-mcpb.sh   bundle layout: server/{dist,assets,node_modules,package.json}
scripts/capture-mcp-traffic.mjs  raw JSON-RPC capture of dist/ over stdio, volatile values masked; fails on unexpected outcomes and on tools it never calls (CI smoke test)
scripts/check-runtime-parity.mjs  runs that capture on Node and Bun and compares them; what may differ is listed in `comparable()`
mcpb/manifest.json      Claude Desktop extension manifest (tools list, user_config → env)
.github/tools/devcontainer/  the devcontainer CLI that devcontainer.yml installs, pinned by its lockfile
.devcontainer/devcontainer.json  dev container (Node 22 + Bun + Claude Code); .github/workflows/devcontainer.yml builds and tests inside it
```

Request flow: a tool handler calls `prepareSource({ code | file })`, then `ModelService.getModel()`. On a cache miss that runs `engine.computeMesh()`, which uses OpenSCAD with `--backend=manifold` writing coloured OFF, then `parseOff()`. The resulting `Mesh` feeds stats, previews, the viewer and the mesh-based exporters, so one evaluation serves render, multiview, turntable, viewer and export.

## Conventions and constraints

- **ESM + Node16 resolution**: relative imports in TypeScript use `.js` extensions. Keep `strict` type-checking clean; tests are type-checked too.
- **`src/engine/wasm-worker.ts` must not import project modules** and must use only erasable TypeScript syntax (no enums, parameter properties, namespaces). Under tests it runs directly from `.ts` via Node's type stripping, so relative `.js` imports would fail.
- **One OpenSCAD WASM instance per job.** Emscripten's `callMain` can only run once per instance. Jobs run off the main thread; never call OpenSCAD synchronously on the main thread.
- **Host files are mounted where OpenSCAD looks for them** (`collectDependencies` in `engine/source.ts`). It runs as on Linux, so `C:/x.stl` and `~/x.stl` are relative paths to it: imports are mounted at that odd path, and `mountedCode()` points include/use at the real one, because an included file has relative paths of its own. Only names written out in an `import()` or `surface()` call are found up front. For all others (variables, `str("part", i, ".stl")`, `params`) `evaluateSource()` goes by OpenSCAD's messages about missing files and evaluates again, so evaluate models through it. Each format has its own message: check `MISSING_RE` when bumping OpenSCAD. Do not guess from other strings in the code: a file that is only mentioned must not be read or count toward the limits, so comments and what is inside strings are blanked before the code is searched (`codeOnly()`). OpenSCAD looks for an imported file next to the file that calls `import()` and nowhere else; mount nothing that it would not find. **Hidden files are refused** (`isHiddenFile()`): a name, or a folder on the way from the main file's folder, that starts with a dot (for inline code: anywhere in the path). `import()` of a JSON file hands its contents to whoever wrote the model, and keys and tokens are kept in such places (`~/.ssh`, `.env`). The main `.scad` file itself may be in a hidden folder.
- **Camera math follows OpenSCAD.** The model-to-eye transform is `Rx(-rx)·Ry(-ry)·Rz(-rz)`, with Z up and the camera looking down -Z. The golden tests in `tests/rendering/` lock this down; if they fail, the renderer is wrong, not the test.
- **Colours**: OpenSCAD paints uncoloured faces `#F9D72C` and difference() cut faces `#9DCB51`. `isDefaultColor()` treats both as "no colour"; previews, stats, 3MF and the viewer depend on it. A face in a default colour can still have an alpha (`color(alpha = 0.3)`), which the previews honour.
- **Errors reach the model verbatim.** Classify OpenSCAD output in `engine/output.ts`. Throw `UserError` for bad tool input. Handlers are wrapped in `handle()` so failures (and oversized payloads) become `isError` results, never protocol errors. Add hints in `hintsFor()` (`server.ts`) rather than rewording OpenSCAD's messages.
- **Keep tool results small.** No multi-MB base64 payloads: clients built on the official MCP SDK drop stdio messages over 10 MB, and big payloads waste context. `export` writes files and returns a `resource_link`; inline embedding is opt-in (`embed`). Inline images and embedded files are capped at `MAX_INLINE_BYTES` (2 MiB); `render_turntable` streams frames into the APNG and stops as soon as it passes the cap (`TurntableTooLargeError`), so an oversized request never renders every frame. The cap exists because tmcp validates every result's base64 with a regex that overflows V8's stack at about 3.2 MiB, which would turn the result into a JSON-RPC error.
- **Physics lab**: a force test's setup lives in `Lab` (`src/lab/lab.ts`) per model version and is shared by the page and the AI; new versions start from the last edited one, and any change drops the result. `lab.setup()` gives a version its setup the first time it is read; use `existingSetup()` for the one that was edited or tested for that version. Everything is in mm/kg/s and MPa; Rapier runs in mm, so its forces are in mN. Every number in `materials.ts` needs a source, and estimates must say so in the note; strength across the layers is the lowest published value, not the data sheet's. The verdict wording and its limits live in `verdict()` in `report.ts` only.
- **Workers of the physics lab** (`src/fea/stress-worker.ts`, `src/physics/physics-worker.ts`) keep long calculations off the main thread, which serves the viewer. Tests run them from source, so they and everything they import must use erasable TypeScript only (no constructor parameter properties, no enums).
- **Objects shown with the model** live in `ModelVersion.objects`, in the model's coordinates, and carry over to new versions with `overlap` cleared so that the fit is checked again. `tableProblem` says why the table cannot take one; `show_with_model` finds out with a `place` job in the physics worker, so that the AI hears of it before the user opens Try it. Copies (`count`) are objects of their own with the same `entry`, which means the same shape, colour and weight: the page builds their collision shape once. An object that goes `anywhere` (loose, without a position, and something is in the way where it was drawn) gets a free place from `layOut()`, again for every version because a larger model can need the room; the table finds a place itself, since the user has things on it too. They must never reach `mesh`, the exports or the force test. On the table, held ones are joined to the model (`src/physics/combine.ts`), loose ones are bodies of their own.
- **What is on the table is the server's** (`src/physics/table-contents.ts`, `ViewerServer.table`): pages ask for a change (`table-change`) and every page, the one that asked included, gets the new contents and catches up in `TablePlay.arrange()`. Never add or remove things in one page only, or browsers drift apart; "Reset objects" cannot fix that. Where things lie and how they move is each page's own physics. A page without a connection applies the change to its own copy. Loose objects of `show_with_model` are not listed: they follow from the version on show, minus `removed`.
- **What the user puts on the table must not vanish without a word.** An add that fails is reported in the page that asked (`#adding` in `play.ts`). A copy of a version picked from the history stays that version: `addCopy()` compares with the version being followed (`#following`), not with the one still on the table, whose copies are about to be swapped for the next one. Two things do go by design: copies of the AI's objects when the AI replaces those, and copies of versions that drop out of the history. When the table is full, the page turns off its buttons; the server takes no more either.
- **Copies of one object** share `what` (shape and weight) in `play.ts`, so tell loose objects apart by their `looseKey()` and never by their data. Those with a place around the model go down first, as all others look for free places.
- **Code shared with the page** (`src/lab/{types,colors,report}.ts`, `src/physics/{world,spots,table-contents}.ts` and what they import) must not use Node APIs. `world.ts` takes the Rapier module as an argument: the server loads `assets/rapier`, the page bundles its own copy.
- **File safety**: `export` never overwrites unless `overwrite: true`, and the path extension must match the format. A file that must not replace another is created exclusively (`flag: "wx"`), so that a link pointing nowhere counts as taken too. An export `path` that is a folder gets the default file name inside it. `read_scad_file` and `save_scad_file` only accept `.scad`. Relative paths resolve against the export folder, never the process cwd.
- **Viewer security**: it binds to `127.0.0.1`, checks the Host header on every request and the Origin on WebSocket and POST, and serves only the files of the built page, with three.js bundled in (no CDN). The page's CSP allows scripts and styles from `'self'` only (plus `'wasm-unsafe-eval'`, which lets Rapier's WebAssembly compile but no `eval()`), so the UI must not use inline `<script>`, `<style>` or `style="…"` attributes. Keep all of this when changing the viewer.
- **3D view in the chat** ([MCP Apps](https://github.com/modelcontextprotocol/ext-apps/blob/main/specification/2026-01-26/apps.mdx)): the client loads `ui://sketchpad-3d/view.html` into a sandbox and passes it the tool's result.
  - Ask `showsInline()` in `server.ts` whether the client has it, inside the request: newer clients (Claude Desktop) send their capabilities with every request and never call `initialize`. For those clients the browser only opens through `open_viewer`. For all others nothing may change, and `read_preview_mesh` and `open_preview_viewer` must stay out of `tools/list`, or the AI would see them.
  - A tool shows its model by having `SHOWS_MODEL` as its `_meta` and by adding `preview(version)` to its result, both only for clients with the view (hence the `get _meta()`). Data for the view goes into the result's `_meta`: some clients give `structuredContent` to the AI. Meshes only go through `read_preview_mesh`, gzipped and in pieces, because clients refuse results over 1 MB. It does not wait in the queue of `handle()`: it only reads what is there already.
  - **The view can talk to another process than the AI.** Claude Desktop can run one copy of the server for the tool calls and one for the chat window, so what the view asks for must not depend on this process's memory. `PreviewStore` also keeps the models as files in the user's cache folder (each save removes the oldest beyond 30 and those older than a week), and the view's button calls `open_preview_viewer` with the address of the viewer that has the model, not `open_viewer`.
  - The page has to be one file that loads nothing: the default CSP of the spec blocks all network access, `blob:` and `data:` fonts. The build fails if something is left outside the HTML.
  - A chat can hold dozens of these views. A view loads its model once it has been on screen, and the scenes (`scene.ts`, `stress-scene.ts`, `stage.ts`) draw a frame only when something changed: whatever changes the picture has to set `#dirty`, or it does not show. Browsers keep about 16 WebGL contexts, so `ViewerScene` reports a lost one once it is on screen again, and the view makes a new scene. If anything fails, the view shows the tool's picture, so tools that show a model must keep returning one.
  - To try it, use the [basic-host](https://github.com/modelcontextprotocol/ext-apps/tree/main/examples/basic-host) of the spec. It needs an HTTP bridge to this server, and `capabilities.extensions` added to its `Client`, since it does not say that it supports MCP Apps.
- **Viewer page** (`viewer/`): an npm workspace with its own devDependencies. svelte-check reads `.svelte` files with TypeScript 7 through `@sveltejs/ts-content-mapper` (`contentMappers` in `viewer/tsconfig.json`). The three.js code lives in `src/lib/scene.ts`; components drive it through `$effect`. If you change what the server sends (`encodeViewerMesh`, `updateMessage`, `GET /source/:version`), update `src/lib/mesh.ts` / `src/lib/protocol.ts`; `tests/viewer/viewer-ui.test.ts` round-trips the mesh format. The page connects its WebSocket to `/ws` (the server accepts any path), so the dev proxy can tell it apart from Vite's own. The WebGL canvas is transparent and the page paints the paper behind it, so the grid, edge and axis colours in `scene.ts` (`THEMES`) are matched to the tokens in `src/app.css`; change them together. Icons come from `@lucide/svelte` (import each icon from `@lucide/svelte/icons/<name>`); fonts are bundled from `@fontsource` packages, since the CSP only allows the page's own origin. Colours that vary per item (swatches) are SVG `fill` attributes, not inline styles.
- The package-root lookup in `paths.ts` matches the package name with a regex; update it if the package is renamed.

## Adding or changing a tool

1. Register it in `src/server.ts` with `server.tool({ name, title, description, schema: z.object({ … }), annotations }, handle(async (args) => …))`: zod fields with bounds, and `annotations` (`readOnlyHint`, `destructiveHint`, …). Tools without inputs omit `schema`. tmcp validates arguments before the handler runs and turns failures into `isError` results. Do not use `z.tuple()`: it becomes `items: [...]`, which JSON Schema 2020-12 does not allow, and Claude drops the whole tool. For coordinates use `vec3` / `vec3Of()` from `lab/setup.ts`; `tests/tool-schemas.test.ts` checks every tool.
2. Model tools take `code` or `file` (`sourceShape`) plus `params` (`paramsSchema`), and go through `ModelService` so the cache is shared.
3. Update the `tools` list in `mcpb/manifest.json`, the Tools table in `README.md`, and the expected tool list in `tests/server.test.ts`.
4. Add MCP-level tests in `tests/server.test.ts`; they use a `@tmcp/transport-in-memory` session and the real WASM engine.
5. Add calls to `mainSession()` in `scripts/capture-mcp-traffic.mjs`, at least one of them successful, or the smoke test and the Node/Bun parity check fail. What only clients with the 3D view in the chat get is in `inlineViewSession()`. If a result contains something that changes from run to run (a duration, a port), mask it in `makeNormalizer()`.

## Tests

- `tests/helpers/meshes.ts` (`box`, `lShape`) builds meshes without OpenSCAD; use it for renderer and geometry tests.
- `tests/fuzz/` has property tests with random input ([fast-check](https://fast-check.dev/)) for what reads models, files and OpenSCAD's output. `fc.assert()` returns a promise in fast-check 5: without `await` a failing property passes. Import it as `import * as fc from "fast-check"`, which OpenSSF Scorecard's Fuzzing check looks for. A failure prints the smallest input found; add that as a normal test too when you fix it.
- WASM engine and server tests use the real bundled engine. Dispose engines and servers in `afterAll`.
- Never write to real user folders in tests. Pass a temp `outputDir` to `createServer` and an `openUrl` stub so no browser opens.
- The viewer server tests serve the built page from `dist/viewer-ui` (`pretest` builds it; build it yourself before running a single viewer test file with `npx vitest`). `tests/package-manifest.test.ts` rebuilds `dist/`, so `vitest.config.ts` puts it in its own project that runs after all the others.

## Assets and dependencies

- `assets/` is generated. OpenSCAD's official WebAssembly build (`assets/openscad/`: `openscad.mjs` glue + `openscad.wasm`) is the "web" zip from `files.openscad.org/snapshots`, pinned by snapshot date **and** SHA-256 in `scripts/fetch-assets.mjs`. Use the `-WebAssembly-web.zip`, not `-node.zip` (a CLI with host filesystem access that ignores `OPENSCADPATH`). Snapshots are pruned after some months, so bump the pin when it disappears. The newest day's snapshot can still be rebuilt under the same name, which changes its checksum, so pin one that is a few days old; snapshots from 2026.09 on have no AMF export. BOSL2 is pinned by tag **and** SHA-256 too; when bumping either, update both values. `library_docs` reads BOSL2's doc comments, so `tests/library-docs.test.ts` fails if a new version writes them differently. Fonts come from the `dejavu-fonts-ttf` devDependency, and `assets/rapier/` (one ES module with the WASM inside) from the `@dimforge/rapier3d-simd-compat` devDependency, which stays out of `dependencies` because the npm package is 15 MB; keep its version the same in the root and `viewer/`. It is the SIMD build: about 2 to 4 times faster where a part made of many hulls touches the table, with little gain where two such parts touch each other. The Try it tab needs a browser with WebAssembly SIMD (Safari 16.4 or newer). three.js is a devDependency of the `viewer/` workspace and is bundled into `dist/viewer-ui`, not copied into `assets/`; Vite writes the license texts of everything it bundles to `dist/viewer-ui/THIRD-PARTY-LICENSES.md` (`build.license`). The script skips work when `assets/manifest.json` matches.
- Runtime dependencies end up in the `.mcpb` bundle; keep them minimal. The MCP layer is [tmcp](https://tmcp.io) (`tmcp`, `@tmcp/transport-stdio`). Capabilities are declared explicitly in `createServer`; registering a tool or resource does not add one. Tool schemas go through `ZodInputSchemaAdapter` in `server.ts` (`z.toJSONSchema` with `io: "input"`, so no `additionalProperties: false`, as the MCP SDK sent them).
- **Tool calls run one at a time, in the order they arrive**: the queue is in `handle()` (`server.ts`), because `@tmcp/transport-stdio` starts a session's requests in parallel since 0.5.2. Without it, a render can miss the save sent just before it, two exports can pick the same free file name, the viewer can end on an older model, and two OpenSCAD jobs at once sometimes crash Node 26 (SIGILL in a WASM worker; not seen on 22 and 24). So register every tool through `handle()` (`read_preview_mesh` and `open_preview_viewer` are the exceptions, see above), and inside one tool call do not start a second job in a WASM worker (OpenSCAD or Rapier) before the first is done. `ping`, `tools/list` and resources are not queued, but cancelling a tool call does not free the queue.
- `build-mcpb.sh` installs with `--omit=dev --omit=optional`: valibot (a tmcp dependency) has an optional peer on `typescript`, which npm would otherwise ship because it is also our devDependency. The `mcpb` packer is a devDependency so that the lockfile pins it with everything it depends on; do not go back to `npx @anthropic-ai/mcpb`, since the release job runs it with the right to publish. `overrides` in `package.json` replaces two of its dependencies that have security advisories (`tmp`, zod 3).

## Releases

- Use [Conventional Commits](https://www.conventionalcommits.org/) (`feat:`, `fix:`, `perf:`, `docs:`, `ci:`, `build:`, `feat!:` / `BREAKING CHANGE:`). release-please reads them on `main`.
- **Do not edit versions by hand.** release-please manages `package.json`, `package-lock.json`, `mcpb/manifest.json` (via `extra-files`), `.release-please-manifest.json` and `CHANGELOG.md`.
- Merging the release PR tags `vX.Y.Z`. `.github/workflows/release.yml` then type-checks, tests, publishes to npm with trusted publishing (OIDC, provenance, no token), and uploads the `.mcpb` and its provenance to the GitHub release. `package.json` `repository.url` must stay `git+https://github.com/khromov/sketchpad-3d-model-mcp.git`, the repository's real address, or OIDC publishing fails; the trusted publisher on npmjs.com names the repository too.
- Keep these in sync: the npm version in `release.yml` and `tests/package-manifest.test.ts` (currently 12.2.3), the Node range in `package.json` `engines` and `mcpb/manifest.json` `compatibility.runtimes.node`, and the lowest Bun version in `engines` and the `test-bun` job of `ci.yml`.
- Actions in the workflows are pinned by commit hash, with the version in a comment (`uses: actions/checkout@<sha> # v7.0.1`). Dependabot (`.github/dependabot.yml`) updates hash and comment together. Any lockfile in the repository counts for OpenSSF Scorecard's Vulnerabilities check; that is why the release job installs npm by version and not from a lockfile, which would list the advisories of everything npm bundles.
- The release job attests the `.mcpb` (`actions/attest`) and uploads the provenance as `sketchpad-3d.mcpb.intoto.jsonl`; Scorecard's Signed-Releases check goes by that file name. `SECURITY.md` says how to verify it.
- CI (`.github/workflows/ci.yml`) runs Linux/macOS/Windows × Node 22/24/26 and × latest Bun, plus the oldest supported Bun on Linux (tests via `bun --bun vitest run`), each followed by a stdio smoke test with `scripts/capture-mcp-traffic.mjs` (on the Bun jobs as part of `scripts/check-runtime-parity.mjs`, which compares Bun with Node 24), plus an `.mcpb` build whose unzipped server gets the same smoke test. The Bun job skips `tests/package-manifest.test.ts`, which would run npm itself under Bun. Workflows on PRs opened by release-please need a manual "Approve and run".
