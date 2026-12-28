/**
 * Locations of package files at runtime. Works from src/ (tests), dist/
 * (npm install) and server/dist/ (.mcpb bundle).
 */

import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** Matches "sketchpad-3d-model-mcp" and scoped copies (forks) such as "@someone/sketchpad-3d-model-mcp". */
const PACKAGE_NAME_RE = /^(@[^/]+\/)?sketchpad-3d-model-mcp$/;

function findPackageRoot(): string {
  let dir = dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 6; i++) {
    const candidate = join(dir, "package.json");
    if (existsSync(candidate)) {
      try {
        if (PACKAGE_NAME_RE.test(JSON.parse(readFileSync(candidate, "utf8")).name)) return dir;
      } catch {
        // keep walking
      }
    }
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  throw new Error("Could not locate the sketchpad-3d-model-mcp package root");
}

export const PACKAGE_ROOT = findPackageRoot();
const PACKAGE_JSON = JSON.parse(readFileSync(join(PACKAGE_ROOT, "package.json"), "utf8"));
export const PACKAGE_NAME: string = PACKAGE_JSON.name;
export const PACKAGE_VERSION: string = PACKAGE_JSON.version;
export const ASSETS_DIR = join(PACKAGE_ROOT, "assets");
export const FONTS_DIR = join(ASSETS_DIR, "fonts");
export const LIBRARIES_DIR = join(ASSETS_DIR, "libraries");
/** OpenSCAD's official WebAssembly build: openscad.mjs (Emscripten glue) + openscad.wasm. */
export const OPENSCAD_WASM_DIR = join(ASSETS_DIR, "openscad");
/** The physics engine: Rapier's ES module with its WebAssembly inside. */
export const RAPIER_MODULE = join(ASSETS_DIR, "rapier", "rapier.mjs");
/** The browser viewer page, built from viewer/ by Vite (`npm run build:viewer`). */
export const VIEWER_UI_DIR = join(PACKAGE_ROOT, "dist", "viewer-ui");
/** The 3D view in the chat: one HTML file, from the same build. */
export const INLINE_VIEW_FILE = join(PACKAGE_ROOT, "dist", "inline-view", "inline.html");

/** Names of libraries bundled under assets/libraries (e.g. ["BOSL2"]). */
export function bundledLibraries(): string[] {
  try {
    const manifest = JSON.parse(readFileSync(join(ASSETS_DIR, "manifest.json"), "utf8"));
    return manifest.bosl2 ? ["BOSL2"] : [];
  } catch {
    return [];
  }
}

export function bundledLibraryVersion(name: string): string | undefined {
  try {
    const manifest = JSON.parse(readFileSync(join(ASSETS_DIR, "manifest.json"), "utf8"));
    return name === "BOSL2" ? manifest.bosl2 : undefined;
  } catch {
    return undefined;
  }
}
