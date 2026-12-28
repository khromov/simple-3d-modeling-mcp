/**
 * Classifies OpenSCAD console output into errors / warnings / echo lines.
 */

import type { EngineLog } from "./types.js";

/**
 * What OpenSCAD found out about the finished object, on the lines after "Top level object is a". An echoed
 * string of several lines may well have such a line too ("Status: ok"), so these do not end an echo.
 */
const OBJECT_FACTS = /^(Convex|Facets|Vertices|Volumes|Status|Genus|Contours|Simple|Halfedges|Edges|Halffacets):/;

/** Informational lines OpenSCAD prints on every run; never shown to the model. */
const NOISE = [
  /^Could not initialize localization/,
  /^Fontconfig (error|warning)/,
  /^Geometries in cache/,
  /^Geometry cache size/,
  /^CGAL (Polyhedrons in cache|cache size)/,
  /^Total rendering time/,
  /^Top level object is a/,
  OBJECT_FACTS,
  /^Rendering (finished|Polygon Mesh)/,
  /^(Parsing|Compiling) design/,
  /^Normalized tree/,
  /^Saved backup/,
  // Only ever follows the parser error itself. Newer OpenSCAD builds prefix it with "ERROR:".
  /^(ERROR: )?Can't parse file/,
  /^\[out\]\s*$/,
];

/** Lines that mean the run failed; older OpenSCAD builds print them without "ERROR:". */
const FATAL = [
  /^Current top level object is empty\./,
  /^Current top level object is not a (2D|3D) object\./,
];

/** Lines that start a new log entry, and so never continue an echoed string. */
const ENTRY_START = /^\s*(ECHO|ERROR|WARNING|TRACE|DEPRECATED):/;

/**
 * True when `text` has a string that is still open. OpenSCAD prints an echoed string as it is, with no
 * escapes, so this counts quotes: a string with quotes of its own can get it wrong, either way.
 */
function endsInString(text: string): boolean {
  let quotes = 0;
  for (let i = 0; i < text.length; i++) if (text[i] === '"') quotes++;
  return quotes % 2 === 1;
}

/**
 * `succeeded`: OpenSCAD exited with 0 and wrote its output. A line that merely mentions an error is a
 * warning then, e.g. "CGAL error: assertion violation!" before minkowski() falls back to a slower method.
 * "ERROR:" lines stay errors all the same: a failed assert() exits with 0 and writes the geometry before it.
 */
export function parseLog(lines: string[], succeeded = false): EngineLog {
  const log: EngineLog = { errors: [], warnings: [], echo: [] };
  // OpenSCAD prints a newline inside an echoed string as a real line break, so
  // the rest of the string arrives as the following lines.
  let echoOpen = false;
  /** The line before this one was an echo, or part of one. */
  let afterEcho = false;
  const continueEcho = (raw: string) => {
    const last = log.echo.length - 1;
    log.echo[last] += "\n" + raw.replace(/\r$/, "");
    echoOpen = endsInString(log.echo[last]);
    afterEcho = true;
  };
  /** True when the string that is open at line `at` is closed there or further on, before OpenSCAD starts a new entry. */
  const closesLater = (at: number): boolean => {
    for (let j = at; j < lines.length && !ENTRY_START.test(lines[j]); j++) if (endsInString(lines[j])) return true;
    return false;
  };
  /** Empty lines since the echo, which belong to its string if the string goes on after them. */
  let blanks = 0;
  for (const [at, raw] of lines.entries()) {
    const line = raw.trim();
    const noise = NOISE.some((re) => re.test(line));
    const fatal = FATAL.some((re) => re.test(line));
    // What OpenSCAD prints itself ends an echo, also one whose quotes do not add up: echo("5\" wide") stays
    // open to the end. A string of several lines can have such a line of its own, though ("Rendering finished
    // parts first"): then a later line closes it, which OpenSCAD's own lines never do.
    const own = ENTRY_START.test(raw) || ((fatal || (noise && !OBJECT_FACTS.test(line))) && !(echoOpen && closesLater(at)));
    if (echoOpen && !own) {
      continueEcho(raw);
      continue;
    }
    const followsEcho = afterEcho;
    echoOpen = false;
    if (!line) {
      if (followsEcho) blanks++;
      continue;
    }
    afterEcho = false;
    const skipped = blanks;
    blanks = 0;
    if (line.startsWith("ECHO:")) {
      const text = line.slice(5).trim();
      log.echo.push(text);
      echoOpen = endsInString(text);
      afterEcho = true;
    } else if (noise) {
      continue;
    } else if (/^(([A-Z]+-)?ERROR|TRACE):/.test(line) || /parser error/i.test(line)) {
      log.errors.push(line);
    } else if (/^(WARNING|DEPRECATED):/.test(line)) {
      log.warnings.push(line);
    } else if (fatal) {
      log.errors.push(line);
    } else if (/\berror\b/i.test(line)) {
      (succeeded ? log.warnings : log.errors).push(line);
    } else if (/\bwarning\b/i.test(line)) {
      log.warnings.push(line);
    } else if (followsEcho) {
      // Nothing that OpenSCAD prints: the rest of a string whose first line had a quote in it.
      log.echo[log.echo.length - 1] += "\n".repeat(skipped);
      continueEcho(raw);
    }
  }
  return log;
}

/** Replace internal virtual paths in messages with something meaningful. */
export function rewritePaths(log: EngineLog, replacements: Array<[string, string]>): EngineLog {
  if (replacements.length === 0) return log;
  const fix = (s: string) => replacements.reduce((acc, [from, to]) => acc.split(from).join(to), s);
  return { errors: log.errors.map(fix), warnings: log.warnings.map(fix), echo: log.echo.map(fix) };
}

export function emptyLog(): EngineLog {
  return { errors: [], warnings: [], echo: [] };
}

export function mergeLogs(...logs: EngineLog[]): EngineLog {
  const out = emptyLog();
  for (const l of logs) {
    for (const k of ["errors", "warnings", "echo"] as const) {
      for (const line of l[k]) if (!out[k].includes(line)) out[k].push(line);
    }
  }
  return out;
}

/** Human/LLM-readable rendering of a log, used in tool responses. */
export function formatLog(log: EngineLog, opts: { maxLines?: number } = {}): string {
  const max = opts.maxLines ?? 40;
  const sections: string[] = [];
  const add = (title: string, lines: string[]) => {
    if (lines.length === 0) return;
    const shown = lines.slice(0, max);
    const more = lines.length > max ? `\n… ${lines.length - max} more` : "";
    sections.push(`${title}:\n${shown.join("\n")}${more}`);
  };
  add("Errors", log.errors);
  add("Warnings", log.warnings);
  add("ECHO output", log.echo);
  return sections.join("\n\n");
}
