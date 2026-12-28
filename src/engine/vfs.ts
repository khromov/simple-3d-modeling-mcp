/** Where things are in OpenSCAD's virtual filesystem (POSIX paths, also on Windows). */

import { win32 } from "node:path";

/** Inline code has no folder of its own on this computer. */
export const MAIN_VFS_PATH = "/work/input.scad";

/** Maps a host path to a path inside the WASM filesystem (POSIX). */
export function toVfsPath(hostPath: string, platform: NodeJS.Platform = process.platform): string {
  if (platform !== "win32") return hostPath;
  const parsed = win32.parse(hostPath);
  const drive = parsed.root.replace(/[:\\/]/g, "") || "root";
  const rest = hostPath.slice(parsed.root.length).split("\\").join("/");
  return `/${drive}/${rest}`;
}
