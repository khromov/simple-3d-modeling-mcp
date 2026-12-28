/** Starts other programs for the user: a slicer, or the browser. */

import { spawn } from "node:child_process";
import { platform } from "node:os";

/** A program that is still running after this long has started. */
const STARTED_AFTER_MS = 1000;

/**
 * Starts a program, and rejects when that fails. macOS and Windows use launchers (`open`, `start`) that
 * return at once and say with their exit code whether it worked. Elsewhere the command can be the slicer or
 * browser itself, which runs until the user closes it: it is on its own from the start, so that neither its
 * output nor the end of this server can stop it.
 */
export function launch(cmd: string, args: string[], os: NodeJS.Platform = platform()): Promise<void> {
  const viaLauncher = os === "darwin" || os === "win32";
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: "ignore", detached: !viaLauncher });
    let timer: NodeJS.Timeout | undefined;
    child.on("spawn", () => {
      child.unref();
      if (!viaLauncher) timer = setTimeout(resolve, STARTED_AFTER_MS);
    });
    child.on("error", reject);
    child.on("exit", (code, signal) => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else reject(new Error(`${cmd} stopped with ${signal ?? `exit code ${code}`}`));
    });
  });
}
