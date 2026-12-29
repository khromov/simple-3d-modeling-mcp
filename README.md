# Sketchpad 3D

[![npm version](https://img.shields.io/npm/v/sketchpad-3d-model-mcp)](https://www.npmjs.com/package/sketchpad-3d-model-mcp)
[![npm provenance](https://img.shields.io/badge/npm-provenance-blue)](https://www.npmjs.com/package/sketchpad-3d-model-mcp#provenance)
[![CI](https://github.com/khromov/sketchpad-3d-model-mcp/actions/workflows/ci.yml/badge.svg)](https://github.com/khromov/sketchpad-3d-model-mcp/actions/workflows/ci.yml)
[![OpenSSF Scorecard](https://api.scorecard.dev/projects/github.com/khromov/sketchpad-3d-model-mcp/badge)](https://scorecard.dev/viewer/?uri=github.com/khromov/sketchpad-3d-model-mcp)
[![CodeQL](https://github.com/khromov/sketchpad-3d-model-mcp/actions/workflows/codeql.yml/badge.svg)](https://github.com/khromov/sketchpad-3d-model-mcp/actions/workflows/codeql.yml)
[![License: GPL-2.0](https://img.shields.io/badge/License-GPL--2.0-green.svg)](https://opensource.org/licenses/GPL-2.0)

[![Install with Claude Desktop](https://img.shields.io/badge/Install%20with-Claude%20Desktop-orange?style=for-the-badge&logo=claude)](https://github.com/khromov/sketchpad-3d-model-mcp/releases/latest/download/sketchpad-3d.mcpb)

An MCP (Model Context Protocol) server that lets anyone create, iterate on, and export 3D models through natural conversation with an LLM. Works with **any MCP-compatible client** — Claude, ChatGPT, Codex, and more. **Zero setup** — OpenSCAD is bundled via WebAssembly, together with the BOSL2 library and fonts.

[![Sketchpad 3D trailer: a prompt becomes a phone stand, which is changed, tested and printed](https://khromov.github.io/sketchpad-3d-model-mcp/trailer.jpg)](https://khromov.github.io/sketchpad-3d-model-mcp/trailer.mp4)

[▶ Watch the trailer](https://khromov.github.io/sketchpad-3d-model-mcp/trailer.mp4) (40 seconds, with music)

Published on npm as `sketchpad-3d-model-mcp` (formerly `@khromov/simple-3d-modeling-mcp`). Based on [mazzanfar/simple-3d-modeling-mcp](https://github.com/mazzanfar/simple-3d-modeling-mcp).

## Features

- **Zero setup** — `npx sketchpad-3d-model-mcp` and go. No OpenSCAD install, no PATH configuration.
- **Fast** — uses OpenSCAD's Manifold geometry backend; booleans that took over a minute with CGAL finish in well under a second. Repeat renders of the same code are cached.
- **Previews the model can reason about** — every render returns the image *and* the model's size, bounds, volume, triangle count, `echo()` output and warnings, so the AI can check “is it really 80 mm wide?”.
- **Real error messages** — OpenSCAD's own errors (with line numbers) plus hints, so the AI can fix its code.
- **Multi-view grids** — labelled front / right / top (orthographic) + perspective views in one image.
- **Turntable animations** — 360° animated previews for the user.
- **Colours** — `color()` shows up in previews, the viewer and 3MF exports. Previews also show transparency, as in `color("red", 0.3)`.
- **Will it hold?** — simulate a load on the printed part: where it bends, whether it breaks, and how much it sags after months or years. Knows PLA, PETG, ABS, ASA, PC and nylon, walls, infill and print direction.
- **Will it stand?** — put the model on a simulated wooden table to see if it stands, tips, slides or falls. Play with it by hand, together with a phone, a mug, a book or a 1 kg weight.
- **Does it fit?** — the AI can put other objects with your model, like a phone inside the case it designs, and measures whether they collide.
- **BOSL2 and `text()`** — `include <BOSL2/std.scad>` and `text("…")` work out of the box, and the AI can look up every BOSL2 module offline.
- **3D in the chat** — clients that support [MCP Apps](https://modelcontextprotocol.io/extensions/apps) show each model right in the conversation, to rotate and zoom.
- **Live browser viewer** — rotate/zoom/pan, model history, dimensions, STL/3MF download, open in your slicer. Runs locally, works offline.
- **Real files** — export STL, 3MF, OBJ, OFF or CSG (and SVG/DXF for 2D designs) to a folder you choose; save and render `.scad` files with relative `include`/`use`.

## Quick Start

This server speaks the standard [Model Context Protocol](https://modelcontextprotocol.io) over **stdio**, so it works with any MCP-compatible client.

### Claude Desktop

**Easiest:** download [sketchpad-3d.mcpb](https://github.com/khromov/sketchpad-3d-model-mcp/releases/latest/download/sketchpad-3d.mcpb) and double-click it. The extension settings let you pick the export folder or turn off the automatic browser viewer.

Or add it to `claude_desktop_config.json` manually:

```json
{
  "mcpServers": {
    "sketchpad-3d": {
      "command": "npx",
      "args": ["-y", "sketchpad-3d-model-mcp"]
    }
  }
}
```

### Claude Code

```bash
claude mcp add sketchpad-3d -- npx -y sketchpad-3d-model-mcp
```

### ChatGPT Desktop (macOS)

Go to **Settings → MCP Servers → Add Server**, then enter:

- **Name:** `sketchpad-3d`
- **Command:** `npx -y sketchpad-3d-model-mcp`

### OpenAI Codex CLI

```bash
codex mcp add sketchpad-3d -- npx -y sketchpad-3d-model-mcp
```

### Other MCP Clients (Cursor, Windsurf, etc.)

Any client that supports MCP over stdio can use this server:

```bash
npx -y sketchpad-3d-model-mcp
```

Requires Node.js 22, 24 or 26 (LTS), or Bun 1.5.0 or newer. To run it on Bun, use `bunx --bun sketchpad-3d-model-mcp` instead of the `npx` command.

## Tools

| Tool | Description |
|------|-------------|
| `render` | Render code or a `.scad` file to a PNG preview, with size/bounds/volume, `echo()` output and warnings. Views: `front`, `back`, `left`, `right`, `top`, `bottom`, `iso`, rotation angles, or an OpenSCAD camera string. |
| `render_multiview` | Labelled grid of views (default: front, right, top in orthographic + perspective) |
| `render_turntable` | 360° turntable animation (animated PNG) |
| `export` | Export to STL, 3MF (with colours), OBJ, OFF, SVG, DXF or CSG on disk. Never overwrites unless asked. |
| `show_with_model` | Shows other OpenSCAD objects together with the model, such as a phone in its case or a box with its lid and what goes into it, and checks whether they fit. Each can move with the model or be a separate thing on the viewer's table, also several of a kind. |
| `physics_test` | Puts the model on a simulated table: does it stand, how far can it be tilted, how hard can it be pushed, how does it land when dropped |
| `stress_test` | Simulates a load on the 3D-printed part: safety factor, bending, sag over days to years, and a picture of the bent part |
| `stress_setup` | Reads the force test the user set up in the viewer, the last result, and the supported plastics. Also lists the earlier versions of the model and reads the code of one, to go back to it. |
| `validate` | Fast check for syntax errors, failed `assert()`s and unknown variables |
| `open_viewer` | Open the interactive 3D viewer in the browser, also from clients that show the model in the chat |
| `switch_viewer_tab` | Switch the viewer to its Model, Try it or Stress tab. It never changes tabs on its own. |
| `save_scad_file` | Save OpenSCAD source to a `.scad` file |
| `read_scad_file` | Read a `.scad` file |
| `library_docs` | Looks up BOSL2 offline: usage, arguments and examples of a module, a search by words, or what is in a file |
| `list_libraries` | Bundled libraries (BOSL2) |
| `cheatsheet` | OpenSCAD + BOSL2 quick reference (also available as the `openscad://cheatsheet` resource) |
| `get_version` | Engine, OpenSCAD version, backend and settings |

All model tools accept either `code` or `file` (an absolute path to a `.scad` file; relative `include`/`use`/`import` paths resolve from its folder), plus `params` for variable overrides (like OpenSCAD's `-D`), e.g. `{"width": 40, "size": [10, 20, 5]}`.

A model can `include` or `import()` files from anywhere on disk, except hidden ones: a file, or a folder on the way to it, whose name starts with a dot (`.env`, `~/.ssh/…`). The way is counted from the folder of the `.scad` file, so a project that is itself inside a hidden folder works when rendered with `file`.

A render response looks like this (plus the image):

```text
Size: 80 × 45 × 62.5 mm (X × Y × Z)
Bounds: X -40 … 40 · Y -22.5 … 22.5 · Z 0 … 62.5
Volume: 41.27 cm³ · Surface: 210.33 cm² · 1,536 triangles

Geometry evaluated in 0.31s.

ECHO output:
"lip height", 12

Interactive viewer: http://localhost:51386
```

When the model is made of several solids that are not joined to each other, the response says how many.

In a client that shows the model in the chat, the last line says so and gives the browser viewer's address as well.

## 3D in the Chat

Clients that support [MCP Apps](https://modelcontextprotocol.io/extensions/apps), such as Claude Desktop, VS Code, Cursor and Goose ([which clients do](https://modelcontextprotocol.io/extensions/client-matrix)), show the result of `render`, `render_multiview`, `render_turntable` and `show_with_model` as a 3D model in the conversation:

- **Look around** — rotate (drag), zoom (click, then scroll), pan, edges, wireframe, grid, auto-rotate and full screen, in the client's light or dark theme
- **No browser window** — the browser viewer stays closed until you ask for it, or press the button in the corner of the view. It has the history, the code, downloads, slicers and the [Physics Lab](#physics-lab).
- **Old conversations** — models are kept in memory, the last 30 of them. After that, or after a restart, the view shows the picture of the model instead.

There is nothing to set up: the server goes by what the client says it supports. Other clients, Claude Code in the terminal among them, get the browser viewer as before.

## Live Browser Viewer

On the first render an interactive viewer opens in your browser, unless the client shows the model in the chat (set `OPENSCAD_AUTO_OPEN_VIEWER=false` to only print its URL):

- **Live updates** — refreshes on every render; your camera position is kept while you iterate
- **History** — every version, named after the render's `title`
- **Dimensions** — size, true volume and triangle count
- **Code** — the OpenSCAD source of each version, read-only, with syntax highlighting, `-D` overrides, copy and a full-screen view
- **Colours** — `color()` is shown; preset swatches or a colour picker set the colour of uncoloured parts
- **Export** — download STL or 3MF, or open the model in Bambu Studio, OrcaSlicer, PrusaSlicer, Cura or Creality Print (sent as a 3MF, so Bambu Studio 2.5+ maps its colours to filaments)
- **Controls** — rotate (drag), zoom (scroll), pan (right- or middle-drag), edges, wireframe, auto-rotate, grid
- **Themes** — a light "drawing on paper" theme and a dark blueprint theme; follows your OS setting until you pick one

The viewer listens on `127.0.0.1` only and rejects requests from other web pages (Host and Origin checks).

## Physics Lab

The viewer has three modes, switched at the top: **Model**, **Try it** and **Stress**. The AI can run the same tests itself with `physics_test` and `stress_test`. The page stays on the mode you are in, unless you ask the AI to show you another one. Both modes share the print settings (plastic, walls, top/bottom layers, infill, print direction).

### Try it

A rigid-body simulation ([Rapier](https://rapier.rs)) of your model on a wooden table. Weight, balance and inertia are those of the printed part, walls and infill included.

- **Lift, throw, slide** the model, drop it from 20 cm, or knock it off the edge
- **Copies and other versions** from the history, plus a phone, mug, book and 1 kg weight
- **Push** with a measured force and see at how many newtons it slides or tips

One render is one rigid body here, even when its parts do not touch. To try how things go together, ask the AI for separate objects: it adds them with `show_with_model`, for example a box, its lid and six batteries in one go. A phone in its case moves with the case and adds its weight, while loose objects can be picked up one by one; those without a place of their own are put on a free spot beside the model. **Reset objects** stands everything up again where it started.

With the viewer open in several browsers, they all have the same things on the table: what is added, copied or removed in one shows up in the others. Moving things does not, as each browser runs its own simulation.

Holes and inner corners are slightly filled in for contacts (about 1 mm, more in awkward spots), so playing on the table does not tell you whether two parts fit together. `show_with_model` does: it compares the exact shapes. Friction (0.3 for plastic on wood) and bounciness are typical values, and it does not tell you whether a part survives a fall.

### Stress

A finite element simulation of the printed part. Pick what the part is attached to (floor, ceiling, a wall, or a spot you click), click where something presses or hangs on it, run the test, and see the bent part, its weakest spot and a chart of how it sags while the load stays on.

- The part is split into small cells: solid walls and top/bottom layers, softer infill, and weaker bonds between layers
- Material data comes from data sheets and papers on printed specimens; `src/lab/materials.ts` lists the source of every number and marks the estimates
- Long-term sag is extrapolated from creep tests that lasted hours to weeks
- Slits and gaps stay open even when they are narrower than the cells, but their sides cannot push against each other as they would in reality

**Treat the results as estimates.** Real prints vary with temperature, cooling, moisture and age. The simulation assumes small movements, does not cover flexible plastics such as TPU, and is least certain at sharp inner corners and right at supports. Test the real part before trusting it with anything valuable, and never rely on it where someone could get hurt.

## Exports

`export` writes to the `path` you give (absolute, or `~/…`), or to the export folder (default: `~/Downloads`, configurable). A `path` that is a folder (`~/Desktop/`) gets the file under its default name. If a file already exists, a numbered name is used unless `overwrite: true`. The format can come from the path's extension (`~/Desktop/stand.3mf`). Exports reuse the geometry from the last render of the same code, so they are near-instant.

## Engine

OpenSCAD runs as its official WebAssembly build (a pinned nightly snapshot) with Manifold, BOSL2 and DejaVu fonts (Liberation Sans maps to DejaVu Sans). Each job runs in a worker thread with a timeout, and previews come from the built-in renderer. An installed OpenSCAD is never used. `get_version` shows the OpenSCAD version and settings.

## Configuration

| Variable | Description | Default |
|----------|-------------|---------|
| `OPENSCAD_OUTPUT_DIR` | Folder for exports and relative `save_scad_file` paths | `~/Downloads` |
| `OPENSCAD_AUTO_OPEN_VIEWER` | Open the browser viewer on the first render. Clients that show the model in the chat never open it by themselves. | `true` |
| `OPENSCAD_TIMEOUT` | Seconds before a single OpenSCAD run is stopped | `120` |

## Compatibility Notes

| Client | Inline Image Previews | Export / Validate / Viewer |
|--------|----------------------|---------------------------|
| Claude Desktop | Yes | Yes |
| Claude Code | Yes | Yes |
| ChatGPT Desktop | Yes | Yes |
| OpenAI Codex CLI | Depends on terminal | Yes |
| Cursor / Windsurf | Yes | Yes |

> **Tip:** even if a client doesn't render inline images, the AI still gets the dimensions, and the browser viewer (`open_viewer`) works everywhere.

## Example Conversation

> **You:** Make me a phone stand that holds the phone at 60 degrees
>
> **AI:** *calls render* — Here's a phone stand with a 60° viewing angle. It's 80 × 70 × 62 mm with a 12 mm lip. The 3D viewer is open in your browser too. Want me to adjust anything?
>
> **You:** Make it thicker and add a cable slot in the back
>
> **AI:** *modifies code, calls render_multiview* — Updated: walls are now 4 mm and there's a 12 mm cable slot, visible in the back view.
>
> **You:** Perfect! Export it for my Bambu printer
>
> **AI:** *calls export(format="3mf", title="phone stand")* — Saved to ~/Downloads/phone-stand.3mf (42 KB). You can also open it in Bambu Studio from the viewer.

## Development

```bash
npm install
npm run build        # fetches bundled assets (OpenSCAD WASM, fonts, BOSL2), builds the viewer page and compiles TypeScript
npm test             # unit, engine, renderer, viewer and MCP-level tests
npm run test:parity  # the same MCP session on Node and on Bun, with every response and exported file compared (needs Bun)
npm run typecheck    # sources, tests and the viewer (svelte-check)
npm run dev          # watch mode
npm run dev:viewer   # viewer UI with hot reload, against sample models
npm run build:mcpb   # Claude Desktop extension bundle
```

`npm run assets` populates `assets/` (git-ignored): OpenSCAD's WebAssembly build and BOSL2, both downloaded at pinned versions and verified against SHA-256 checksums, DejaVu fonts from the `dejavu-fonts-ttf` package, and the Rapier physics engine from `@dimforge/rapier3d-simd-compat`.

The browser viewer is a Vite + Svelte 5 app in `viewer/` (an npm workspace). `npm run build` bundles it, three.js included, into `dist/viewer-ui`, which the server serves locally. The view for the chat is built from the same components into a single file, `dist/inline-view/inline.html`.

### Dev container

`.devcontainer/devcontainer.json` sets up Node 22, Bun (for the `bun --bun vitest run` suite CI also runs) and Claude Code on Debian, with the Svelte, Vitest and OpenSCAD VS Code extensions. Open the repository in VS Code and choose **Reopen in Container**, or use the [devcontainer CLI](https://github.com/devcontainers/cli):

```bash
devcontainer up --workspace-folder .
devcontainer exec --workspace-folder . npm test
```

Creating the container runs `npm ci && npm run build`, which needs network to download the OpenSCAD WASM build and BOSL2. After that `npm test`, `npm run typecheck`, `npm run build:mcpb`, `npm run dev:viewer` and the MCP server (`node dist/index.js`) work as-is.

- VS Code forwards port 5173 (`npm run dev:viewer`). The devcontainer CLI forwards no ports, so open it from inside the container or use VS Code.
- The live viewer started by the MCP server listens on a random `127.0.0.1` port, and no browser opens by itself inside the container. VS Code offers to forward the port when it appears. The viewer only accepts a `localhost` or `127.0.0.1` Host on that same port number, so it works when VS Code forwards it to the same local port, but not on a different local port or on a Codespaces `*.app.github.dev` URL. The `npm run dev:viewer` page also needs a `localhost` URL, though any port works.
- Exports go to `~/Downloads` inside the container. Set `OPENSCAD_OUTPUT_DIR` to a folder under `/workspaces` to see them on the host.

### Releasing

Releases are automated with [release-please](https://github.com/googleapis/release-please). Use [Conventional Commits](https://www.conventionalcommits.org/) (`feat:`, `fix:`, `feat!:` …) on `main`; release-please keeps a release PR open with the next version and changelog. Merging it tags the release, publishes to npm with [trusted publishing](https://docs.npmjs.com/trusted-publishers) (OIDC, with provenance — no npm token is stored), and attaches `sketchpad-3d.mcpb` and its build provenance to the GitHub release.

## Security

See [SECURITY.md](SECURITY.md) for how to report a vulnerability and how to check that a download was built from this repository.

## License

GPL-2.0 (required by the bundled OpenSCAD). Bundled third-party assets keep their own licenses, included alongside them: OpenSCAD's WebAssembly build (GPL, see [openscad/openscad](https://github.com/openscad/openscad)), BOSL2 (BSD-2-Clause), DejaVu fonts (Bitstream Vera / public domain), Rapier (Apache-2.0). The viewer page bundles three.js and Svelte (MIT), Rapier (Apache-2.0), Lucide icons (ISC) and the Jost and IBM Plex Mono fonts (OFL-1.1); their license texts ship in `dist/viewer-ui/THIRD-PARTY-LICENSES.md`. Those of the view for the chat are in `dist/inline-view/THIRD-PARTY-LICENSES.md`.

## Credits

This project is based on [mazzanfar/simple-3d-modeling-mcp](https://github.com/mazzanfar/simple-3d-modeling-mcp).
