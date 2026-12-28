/**
 * Turns tool input (inline code or a .scad path) into a PreparedSource,
 * collecting the files it references so the WASM engine can mirror them into
 * its virtual filesystem and so cache keys change when a dependency changes.
 */

import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, extname, isAbsolute, join, posix, resolve } from "node:path";
import { UserError } from "../errors.js";
import type { EngineLog, Params, ParamValue, PreparedSource, SourceFile } from "./types.js";
import { MAIN_VFS_PATH, toVfsPath } from "./vfs.js";

const MAX_MAIN_BYTES = 8 * 1024 * 1024;
const MAX_DEP_FILES = 500;
const MAX_DEP_BYTES = 64 * 1024 * 1024;
/** How often a model is evaluated again because it asked for more files. */
const MAX_ROUNDS = 5;

export interface SourceInput {
  code?: string;
  file?: string;
}

export function expandHome(p: string): string {
  if (p === "~") return homedir();
  if (p.startsWith("~/") || p.startsWith("~\\")) return join(homedir(), p.slice(2));
  return p;
}

/** Resolve a user-supplied .scad path; must be absolute (or ~-relative). */
export function resolveScadPath(file: string): string {
  const expanded = expandHome(file.trim());
  if (!isAbsolute(expanded)) {
    throw new UserError(`"${file}" is not an absolute path. Pass the full path to the .scad file.`);
  }
  if (extname(expanded).toLowerCase() !== ".scad") {
    throw new UserError(`"${file}" is not a .scad file.`);
  }
  return resolve(expanded);
}

/** `params` and `names` can name files to import that the code itself does not. */
export function prepareSource(input: SourceInput, params?: Params, names: string[] = []): PreparedSource {
  const hasCode = typeof input.code === "string" && input.code.trim().length > 0;
  const hasFile = typeof input.file === "string" && input.file.trim().length > 0;
  if (hasCode && hasFile) throw new UserError("Provide either `code` or `file`, not both.");
  if (!hasCode && !hasFile) throw new UserError("Provide OpenSCAD source via `code`, or a .scad path via `file`.");

  let code: string;
  let path: string | undefined;
  if (hasFile) {
    path = resolveScadPath(input.file!);
    let size: number;
    try {
      size = statSync(path).size;
    } catch {
      throw new UserError(`File not found: ${path}`);
    }
    if (size > MAX_MAIN_BYTES) throw new UserError(`${path} is too large (${size} bytes).`);
    code = readFileSync(path, "utf8");
  } else {
    code = input.code!;
  }

  const deps = collectDependencies(code, path, [...modelFiles(params), ...names]);
  const hash = createHash("sha256");
  hash.update(path ?? "<inline>").update("\0").update(code);
  for (const d of deps) hash.update("\0").update(d.path).update("\0").update(d.mount).update("\0").update(d.data);
  return { code, path, deps, hash: hash.digest("hex") };
}

const INCLUDE_RE = /\b(?:include|use)\s*<([^>\n]+)>/g;
/** The first string in a call, whatever its extension: surface() reads any text file. */
const FILE_ARG_RE = /\b(?:import|surface)\s*\([^()"]*"([^"\n]+)"/g;
/** A string that names a model or image, wherever it is: import() can get it through a variable, a list or a module. */
const FILE_NAME_RE = /"([^"\n]{1,1024}\.(?:stl|off|obj|3mf|amf|svg|dxf|nef3|json|png|dat|txt|csv))"/gi;
/** What OpenSCAD says when import() or surface() finds no file. It says nothing about .off, .amf and .json. */
const MISSING_RE = /(?:Can't open (?:import |DXF )?file|Could not read file|The file) '(.+?)'(?:, import\(\)|\.$| couldn't be opened)/;

const unescape = (literal: string) => literal.replace(/\\(.)/g, "$1");
const isScad = (path: string) => path.toLowerCase().endsWith(".scad");

/** The strings in variable overrides that look like files to import. */
function modelFiles(params: Params = {}): string[] {
  const strings = (v: ParamValue): string[] => (typeof v === "string" ? [v] : Array.isArray(v) ? v.flatMap(strings) : []);
  return Object.values(params).flatMap(strings).filter((s) => `"${s}"`.match(FILE_NAME_RE));
}

/** A folder with OpenSCAD code: on this computer (none for inline code), and where OpenSCAD sees it. */
interface Folder {
  host?: string;
  vfs: string;
}

/** Path on this computer of a file that code in `folder` refers to. */
function hostPath(ref: string, folder: Folder): string | undefined {
  const expanded = expandHome(ref);
  if (isAbsolute(expanded)) return resolve(expanded);
  return folder.host === undefined ? undefined : resolve(folder.host, expanded);
}

const folderOf = (mainPath: string | undefined): Folder =>
  mainPath ? { host: dirname(mainPath), vfs: posix.dirname(toVfsPath(mainPath)) } : { vfs: posix.dirname(MAIN_VFS_PATH) };

/**
 * Finds files referenced by include/use/import/surface, resolving relative
 * paths against the referencing file's folder. Library references that do
 * not exist next to the file (e.g. <BOSL2/std.scad>) are left to OpenSCAD's
 * library search path.
 *
 * import() looks next to the file that calls it, which need not be the one
 * that names the file, and then next to the main file. So a name is tried in
 * the folder of every file with code, and each file found is mounted exactly
 * where OpenSCAD looks for it: import("C:/parts/a.stl") is a relative path to
 * OpenSCAD, which runs as on Linux.
 */
export function collectDependencies(code: string, mainPath?: string, names: string[] = []): SourceFile[] {
  const out: SourceFile[] = [];
  const mounted = new Set<string>(mainPath ? [toVfsPath(mainPath)] : []);
  const read = new Map<string, Uint8Array | undefined>();
  let total = 0;

  const readHost = (path: string): Uint8Array | undefined => {
    if (read.has(path)) return read.get(path);
    read.set(path, undefined); // until it turns out to be a file that can be read
    let data: Buffer;
    try {
      const st = statSync(path);
      if (!st.isFile()) return undefined;
      total += st.size;
      if (total <= MAX_DEP_BYTES) data = readFileSync(path);
      else throw tooMuch();
    } catch (e) {
      if (e instanceof UserError) throw e;
      return undefined;
    }
    const bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    read.set(path, bytes);
    return bytes;
  };

  /** Mounts a file; undefined when it does not exist or is there already. */
  const mount = (path: string, at: string): Uint8Array | undefined => {
    if (mounted.has(at)) return undefined;
    const data = readHost(path);
    if (!data) return undefined;
    if (out.length >= MAX_DEP_FILES) throw tooMuch();
    mounted.add(at);
    out.push({ path, mount: at, data });
    return data;
  };

  const imports = new Set(names);
  const main = folderOf(mainPath);
  const folders = new Map<string, Folder>([[main.vfs, main]]);

  const visit = (text: string, folder: Folder) => {
    for (const re of [FILE_ARG_RE, FILE_NAME_RE]) for (const m of text.matchAll(re)) imports.add(unescape(m[1]));
    for (const m of text.matchAll(INCLUDE_RE)) {
      const path = hostPath(m[1].trim(), folder);
      const data = path && mount(path, toVfsPath(path)); // mountedCode() has OpenSCAD look there
      if (!data) continue;
      const next = folderOf(path);
      folders.set(next.vfs, next);
      visit(new TextDecoder().decode(data), next);
    }
  };
  visit(code, main);

  for (const name of imports) {
    for (const folder of folders.values()) {
      const path = hostPath(name, folder);
      if (path) mount(path, name.startsWith("/") ? posix.normalize(name) : posix.join(folder.vfs, name));
    }
  }
  return out;
}

const tooMuch = () => new UserError(`Too many or too large referenced files (limit ${MAX_DEP_FILES} files / ${MAX_DEP_BYTES >> 20} MB).`);

/**
 * The code as OpenSCAD gets it: an include or use that only makes sense on this
 * computer (<~/lib.scad>, <C:\parts\lib.scad>) points at the mounted file.
 */
export function mountedCode(code: string, path: string | undefined, deps: SourceFile[]): string {
  const folder = folderOf(path);
  const known = new Set(deps.map((d) => d.path));
  return code.replace(INCLUDE_RE, (match, raw: string) => {
    const ref = raw.trim();
    const full = hostPath(ref, folder);
    if (!full || !known.has(full) || posix.resolve(folder.vfs, ref) === toVfsPath(full)) return match;
    return match.replace(raw, () => toVfsPath(full));
  });
}

/** Names of the files that OpenSCAD looked for in vain, relative to each folder with code that they could be meant from. */
function missingFiles(log: EngineLog, src: PreparedSource): string[] {
  const folders = [folderOf(src.path), ...src.deps.filter((d) => isScad(d.path)).map((d) => folderOf(d.path))];
  return [...log.errors, ...log.warnings].flatMap((line) => {
    const path = MISSING_RE.exec(line)?.[1];
    if (!path) return [];
    const names = folders.map((f) => posix.join(f.vfs, "/")).filter((dir) => path.startsWith(dir)).map((dir) => path.slice(dir.length));
    return names.length > 0 ? names : [path];
  });
}

/**
 * Prepares a source and evaluates it. File names that the code puts together, such as str("part", i, ".stl"),
 * are only known once OpenSCAD has asked for them: then it is evaluated again with those files.
 */
export async function evaluateSource<T>(
  input: SourceInput,
  params: Params | undefined,
  evaluate: (src: PreparedSource) => Promise<T>,
  logOf: (result: T) => EngineLog,
): Promise<{ src: PreparedSource; result: T }> {
  let src = prepareSource(input, params);
  let result = await evaluate(src);
  const names: string[] = [];
  for (let round = 1; round < MAX_ROUNDS; round++) {
    const missing = missingFiles(logOf(result), src);
    if (missing.length === 0) break;
    names.push(...missing);
    const next = prepareSource(input, params, names);
    if (next.deps.length <= src.deps.length) break; // they do not exist
    src = next;
    result = await evaluate(src);
  }
  return { src, result };
}
