/** Loads the bundled Rapier (assets/rapier) on the server, on first use. The page bundles its own copy instead. */

import { existsSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { RAPIER_MODULE } from "../paths.js";
import type { Rapier } from "./world.js";

let loading: Promise<Rapier> | undefined;

export function loadRapier(): Promise<Rapier> {
  loading ??= load().catch((e) => {
    loading = undefined; // e.g. assets not fetched yet: allow another try
    throw e;
  });
  return loading;
}

async function load(): Promise<Rapier> {
  if (!existsSync(RAPIER_MODULE)) throw new Error(`Bundled physics engine not found at ${RAPIER_MODULE}. Run \`npm run assets\`.`);
  const module = (await import(/* @vite-ignore */ pathToFileURL(RAPIER_MODULE).href)) as Rapier & { init(): Promise<void> };
  await module.init();
  return module;
}
