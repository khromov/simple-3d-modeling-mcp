/**
 * Turns tool input (inline code or a .scad path) into a PreparedSource,
 * collecting the files it references so the WASM engine can mirror them into
 * its virtual filesystem and so cache keys change when a dependency changes.
 */

import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, extname, isAbsolute, join, posix, relative, resolve } from "node:path";
import { UserError } from "../errors.js";
import type { EngineLog, PreparedSource, SourceFile } from "./types.js";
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

/** `missing`: paths where OpenSCAD looked for a file to import in vain, see {@link evaluateSource}. */
export function prepareSource(input: SourceInput, missing: string[] = []): PreparedSource {
  const hasCode = typeof input.code === "string" && input.code.trim().length > 0;
  const hasFile = typeof input.file === "string" && input.file.trim().length > 0;
  if (hasCode && hasFile) throw new UserError("Provide either `code` or `file`, not both.");
  if (!hasCode && !hasFile) throw new UserError("Provide OpenSCAD source via `code`, or a .scad path via `file`.");

  let code: string;
  let path: string | undefined;
  if (hasFile) {
    path = resolveScadPath(input.file!);
    let size: number;
    let isFile: boolean;
    try {
      const stat = statSync(path);
      size = stat.size;
      isFile = stat.isFile();
    } catch {
      throw new UserError(`File not found: ${path}`);
    }
    if (!isFile) throw new UserError(`${path} is a folder, not a .scad file.`);
    if (size > MAX_MAIN_BYTES) throw new UserError(`${path} is too large (${size} bytes).`);
    try {
      code = readFileSync(path, "utf8");
    } catch (e) {
      throw new UserError(`Could not read ${path}: ${(e as Error).message}`); // no permission, mostly
    }
  } else {
    code = input.code!;
  }

  const deps = collectDependencies(code, path, missing);
  const hash = createHash("sha256");
  hash.update(path ?? "<inline>").update("\0").update(code);
  for (const d of deps) hash.update("\0").update(d.path).update("\0").update(d.mount).update("\0").update(d.data);
  return { code, path, deps, hash: hash.digest("hex") };
}

const INCLUDE_RE = /\b(?:include|use)\s*<([^>\n]+)>/g;
/**
 * The first string in a call, in code that {@link codeOnly} has blanked: what is before it in the call, and
 * the string. A name that comes from elsewhere is left to evaluateSource().
 */
const FILE_ARG_RE = /\b(?:import|surface)\s*\(([^()"]*)"([^"\n]+)"/g;
/** The name of the argument that a string is the value of, at the end of what is before the string. */
const ARG_NAME_RE = /([A-Za-z_$][\w$]*)\s*=\s*$/;
/** What is not code: a comment, a string, or the file that include or use names (in <a//b.scad> no comment starts). */
const NOT_CODE_RE = /\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$)|"(?:\\[\s\S]|[^"\\])*"?|\b(?:include|use)\s*<[^>\n]*>?/g;

const blank = (text: string) => text.replace(/[^\n]/g, " ");

/**
 * The code with its comments and the insides of its strings blanked out, and all else where it was. An
 * import() that is commented out, or that a string quotes, names no file that the model asks for.
 */
export function codeOnly(code: string): string {
  return code.replace(NOT_CODE_RE, (found) =>
    found[0] === "/" ? blank(found)
    : found[0] === '"' && found.length > 1 ? `"${blank(found.slice(1, -1))}"`
    : found,
  );
}

/** What OpenSCAD says when there is no file where it looks: each format has words of its own. */
const MISSING_RE =
  /(?:Can't open (?:import |DXF )?file|Could not read file|The file|OFF File line 0, File error line '' importing file) '(.+?)'(?:, import\(\)|\.$|!? in file | couldn't be opened)/;

/** The path of a file to import that OpenSCAD did not find, if that is what a line of its output says. */
export const missingFile = (line: string): string | undefined => MISSING_RE.exec(line)?.[1];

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

/**
 * True for a hidden file: its name, or a folder on the way to it, starts with a dot. Keys, tokens and
 * settings are kept there (~/.ssh, ~/.aws, .env), and import() of a JSON file hands what is in it to
 * whoever wrote the model. The way starts at the folder of the main file, so a project that is itself
 * in a hidden folder works; inline code has no folder, so there it is the whole path.
 */
export function isHiddenFile(path: string, mainFolder: string | undefined): boolean {
  const way = mainFolder === undefined ? path : relative(mainFolder, path);
  return way.split(/[\\/]/).some((part) => part.startsWith(".") && part !== "." && part !== "..");
}

const hiddenFile = (path: string, inline: boolean) =>
  new UserError(
    `${path} is a hidden file: its name, or a folder on the way to it, starts with a dot. A model cannot include or import hidden files.` +
      (inline ? " If the project itself is in a hidden folder, render its .scad file with `file`." : ""),
  );

const folderOf = (mainPath: string | undefined): Folder =>
  mainPath ? { host: dirname(mainPath), vfs: posix.dirname(toVfsPath(mainPath)) } : { vfs: posix.dirname(MAIN_VFS_PATH) };

/**
 * Finds files referenced by include/use/import/surface, resolving relative
 * paths against the referencing file's folder. Library references that do
 * not exist next to the file (e.g. <BOSL2/std.scad>) are left to OpenSCAD's
 * library search path.
 *
 * Each file is mounted exactly where OpenSCAD looks for it. It runs as on
 * Linux, so to it import("C:/parts/a.stl") is a relative path.
 *
 * A hidden file is refused, see {@link isHiddenFile}.
 */
export function collectDependencies(code: string, mainPath?: string, missing: string[] = []): SourceFile[] {
  const out: SourceFile[] = [];
  const mounted = new Set<string>(mainPath ? [toVfsPath(mainPath)] : []);
  const read = new Map<string, Uint8Array | undefined>();
  const mainFolder = mainPath ? dirname(mainPath) : undefined;
  let total = 0;

  const readHost = (path: string): Uint8Array | undefined => {
    if (read.has(path)) return read.get(path);
    read.set(path, undefined); // until it turns out to be a file that can be read
    let data: Buffer;
    try {
      const st = statSync(path);
      if (!st.isFile()) return undefined;
      if (isHiddenFile(path, mainFolder)) throw hiddenFile(path, mainFolder === undefined);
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

  /** Mounts a file. Returns what is in it, or undefined when it does not exist. */
  const mount = (path: string, at: string): Uint8Array | undefined => {
    const data = readHost(path);
    if (!data || mounted.has(at)) return data;
    if (out.length >= MAX_DEP_FILES) throw tooMuch();
    mounted.add(at);
    out.push({ path, mount: at, data });
    return data;
  };

  /** Mounts the file that import() in a file of `folder` means by `name`. */
  const mountImport = (name: string, folder: Folder): void => {
    const path = hostPath(name, folder);
    if (path !== undefined) mount(path, name.startsWith("/") ? posix.normalize(name) : posix.join(folder.vfs, name));
  };

  const main = folderOf(mainPath);
  const folders = new Map<string, Folder>([[main.vfs, main]]);

  const visit = (text: string, folder: Folder) => {
    const bare = codeOnly(text);
    for (const m of bare.matchAll(FILE_ARG_RE)) {
      // import(layer = "top", file = name): that string is not the file.
      const arg = ARG_NAME_RE.exec(m[1]);
      if (arg && arg[1] !== "file") continue;
      const end = m.index + m[0].length - 1;
      const name = text.slice(end - m[2].length, end).replace(/\\(.)/g, "$1"); // "C:\\parts"
      // OpenSCAD looks next to the file that calls import(), and nowhere else.
      mountImport(name, folder);
    }
    for (const m of bare.matchAll(INCLUDE_RE)) {
      const path = hostPath(m[1].trim(), folder);
      if (!path || mounted.has(toVfsPath(path))) continue;
      const data = mount(path, toVfsPath(path)); // mountedCode() has OpenSCAD look there
      if (!data) continue;
      const next = folderOf(path);
      folders.set(next.vfs, next);
      visit(new TextDecoder().decode(data), next);
    }
  };
  visit(code, main);

  for (const path of missing) {
    // The path starts with the folder of the file that calls import(), unless the code gave an absolute one.
    const tries = [...folders.values()].flatMap((folder) => {
      const dir = posix.join(folder.vfs, "/");
      const name = path.startsWith(dir) ? path.slice(dir.length) : path;
      return name.startsWith("/") ? [] : [{ name, folder }];
    });
    if (tries.length === 0) mountImport(path, main);
    else for (const t of tries) mountImport(t.name, t.folder);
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
  let out = "";
  let done = 0;
  for (const m of codeOnly(code).matchAll(INCLUDE_RE)) {
    const ref = m[1].trim();
    const full = hostPath(ref, folder);
    if (!full || !known.has(full) || posix.resolve(folder.vfs, ref) === toVfsPath(full)) continue;
    const start = m.index + m[0].indexOf("<") + 1;
    out += code.slice(done, start) + toVfsPath(full);
    done = start + m[1].length;
  }
  return out + code.slice(done);
}

/**
 * Prepares a source and evaluates it. When the code imports a file by a name that it does not write out in the
 * call, such as a variable or str("part", i, ".stl"), only OpenSCAD knows which file that is. It says where it
 * looked for it, and then the source is evaluated again with that file.
 */
export async function evaluateSource<T>(
  input: SourceInput,
  evaluate: (src: PreparedSource) => Promise<T>,
  logOf: (result: T) => EngineLog,
): Promise<{ src: PreparedSource; result: T }> {
  let src = prepareSource(input);
  let result = await evaluate(src);
  const missing: string[] = [];
  for (let round = 1; round < MAX_ROUNDS; round++) {
    const log = logOf(result);
    const paths = [...log.errors, ...log.warnings].flatMap((line) => missingFile(line) ?? []);
    if (paths.length === 0) break;
    missing.push(...paths);
    const next = prepareSource(input, missing);
    if (next.deps.length <= src.deps.length) break; // they do not exist
    src = next;
    result = await evaluate(src);
  }
  return { src, result };
}
