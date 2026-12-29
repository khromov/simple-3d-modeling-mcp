/**
 * BOSL2's reference, read from the doc comments in the bundled library itself:
 * it needs no network and always describes the version that models run with.
 *
 * The comments follow openscad_docsgen's format. A block starts with
 * "// Module: name()" and goes on to the first line that is not a comment; the
 * headings in it ("// Usage:", "// Arguments:") have their text indented below.
 */

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { UserError } from "./errors.js";
import { bundledLibraries, LIBRARIES_DIR } from "./paths.js";

const LIBRARY = "BOSL2";
/** Characters of examples shown unless all are asked for. A few entries have 30,000 or more. */
const MAX_EXAMPLE_CHARS = 1500;
const MAX_RESULTS = 20;

interface Block {
  heading: string;
  /** The rest of the heading's line. */
  title: string;
  lines: string[];
}

export interface DocEntry {
  kind: string;
  /** Without "()", as it is looked up. */
  name: string;
  /** With "()" where the library writes it so. */
  label: string;
  aliases: string[];
  synopsis: string;
  blocks: Block[];
  file: DocFile;
}

export interface DocFile {
  name: string;
  summary: string;
  /** The include lines that a model needs to use it. */
  includes: string[];
  entries: DocEntry[];
}

const HEADING = /^\/\/ ([A-Z][A-Za-z&]*(?: [A-Z][A-Za-z]*){0,2})(?:\([^)]*\))?: *(.*)$/;
const ENTRY_KINDS = new Set(["Module", "Function", "Function&Module", "Constant", "Section", "Subsection"]);
/** Pictures and what the library's own website needs. */
const LEFT_OUT = new Set(["Figure", "Figures", "SynTags", "Synopsis", "Aliases", "Alias"]);

/** Left out of a search that has other words: "how do I make a worm gear". */
const FILLERS = new Set("a an and can do does for from how i in is it make my of on or that the to use what which with".split(" "));

const isExample = (b: Block) => b.heading === "Example" || b.heading === "Examples";
const isProse = (e: DocEntry) => e.kind === "Section" || e.kind === "Subsection";
const bare = (name: string) => name.trim().replace(/\(.*$/s, "").trim();

/** Links lead to pages of the library's wiki. Their text is what can be looked up here. */
function unlink(line: string): string {
  return line
    .replace(/\{\{([^}]+)\}\}/g, "$1")
    .replace(/\[([^\]]+)\]\((?:[\w-]+\.scad(?:#[\w-]*)?|#[\w-]+|Tutorial-[\w-]+)\)/g, "$1");
}

/** Removes blank lines at both ends, and all but one between paragraphs. */
function tidy(lines: string[]): string[] {
  const out: string[] = [];
  for (const line of lines) if (line !== "" || (out.length > 0 && out.at(-1) !== "")) out.push(line);
  if (out.at(-1) === "") out.pop();
  return out;
}

export function parseDocFile(name: string, source: string): DocFile {
  const file: DocFile = { name, summary: "", includes: [], entries: [] };
  let blocks: Block[] | undefined;
  for (const raw of source.split(/\r?\n/)) {
    const line = raw.trimEnd();
    // "///" is for comments that are not documentation, but some lines of it have a slash too many: "///   text".
    if (!line.startsWith("//") || (line.startsWith("///") && !(blocks && /^\/\/\/ {2,}\S/.test(line)))) {
      blocks = undefined;
      continue;
    }
    const [, heading, title = ""] = HEADING.exec(line) ?? [];
    if (heading === "LibFile" || (heading && ENTRY_KINDS.has(heading))) {
      blocks = [{ heading, title, lines: [] }];
      if (heading !== "LibFile") file.entries.push({ kind: heading, name: bare(title), label: title, aliases: [], synopsis: "", blocks, file });
    } else if (heading === "FileSummary" && blocks) {
      file.summary = title;
    } else if (heading && blocks) {
      blocks.push({ heading, title, lines: [] });
    } else if (blocks) {
      const text = line.replace(/^\/{2,3} ?/, "");
      if (blocks[0].heading === "LibFile" && /^\s*include </.test(text)) file.includes.push(text.trim());
      // A dot on its own line is the format's paragraph break.
      blocks.at(-1)!.lines.push(text.trim() === "." ? "" : text);
    }
  }
  if (file.includes.length === 0) file.includes.push(`include <${LIBRARY}/std.scad>`);
  for (const e of file.entries) {
    for (const b of e.blocks) {
      b.lines = tidy(isExample(b) ? b.lines : b.lines.map(unlink));
      if (!isExample(b)) b.title = unlink(b.title);
      if (b.heading === "Synopsis") e.synopsis = b.title;
      if (b.heading === "Aliases" || b.heading === "Alias") e.aliases = b.title.split(",").map(bare).filter(Boolean);
    }
  }
  // Most sections are only a heading for the entries below them.
  file.entries = file.entries.filter((e) => !isProse(e) || e.blocks.some((b) => b.lines.length > 0 && !LEFT_OUT.has(b.heading)));
  return file;
}

const showBlock = (b: Block) => [`${b.heading}:${b.title ? ` ${b.title}` : ""}`, ...b.lines].join("\n");

function showEntry(e: DocEntry, allExamples: boolean): string {
  const [head, ...rest] = e.blocks;
  const parts = [
    [
      `${e.label} — ${e.kind} in ${LIBRARY}/${e.file.name}${e.aliases.length > 0 ? `, also called ${e.aliases.join(", ")}` : ""}`,
      ...(e.synopsis ? [e.synopsis] : []),
      ...e.file.includes.map((line) => `  ${line}`),
    ].join("\n"),
  ];
  if (head.lines.length > 0) parts.push(head.lines.join("\n"));

  const examples: string[] = [];
  let left = 0;
  let budget = allExamples ? Infinity : MAX_EXAMPLE_CHARS;
  for (const b of rest) {
    if (LEFT_OUT.has(b.heading)) continue;
    if (isExample(b)) {
      const example = showBlock(b);
      if (example.length > budget) {
        left++;
        continue;
      }
      budget -= example.length;
      examples.push(example);
    } else if (b.heading === "Continues") {
      if (b.lines.length > 0) parts.push(b.lines.join("\n")); // the text goes on after a picture
    } else if (b.heading === "Arguments") {
      parts.push(showBlock({ ...b, lines: b.lines.map((l) => (l.trim() === "---" ? "  --- pass the ones below by name (name=value) ---" : l)) }));
    } else if (b.title || b.lines.length > 0) {
      parts.push(showBlock(b));
    }
  }
  parts.push(...examples);
  if (left > 0) parts.push(`(${left} more example${left === 1 ? "" : "s"}: call again with examples: true.)`);
  return parts.join("\n\n");
}

const listEntry = (e: DocEntry, withFile: boolean) =>
  `- ${isProse(e) ? `"${e.label}" (explanation)` : e.label}${e.synopsis ? ` — ${e.synopsis}` : ""}${withFile ? ` [${e.file.name}]` : ""}`;

/** Text an entry is searched by, with what a word found in it is worth. */
function searchText(e: DocEntry): { text: string; worth: number }[] {
  const of = (...headings: string[]) => e.blocks.filter((b) => headings.includes(b.heading)).map(showBlock).join("\n");
  return [
    { text: [e.name, ...e.aliases].join(" "), worth: 8 },
    { text: e.synopsis, worth: 4 },
    { text: `${of("Topics")} ${e.file.name} ${e.file.summary}`, worth: 2 },
    { text: e.blocks.filter((b) => !isExample(b) && !LEFT_OUT.has(b.heading)).map(showBlock).join("\n"), worth: 1 },
  ].map(({ text, worth }) => ({ text: text.toLowerCase(), worth }));
}

export class LibraryDocs {
  readonly entries: DocEntry[];
  private readonly files: DocFile[];
  private index: { entry: DocEntry; texts: ReturnType<typeof searchText> }[] | undefined;

  constructor(files: DocFile[]) {
    this.files = files.filter((f) => f.entries.length > 0);
    this.entries = this.files.flatMap((f) => f.entries);
  }

  /** The documentation of what has this name, else what a file contains, else what matches the words. */
  lookup(query: string, opts: { examples?: boolean } = {}): string {
    const exact = this.find(bare(query) || query.trim());
    if (exact.length > 0) return exact.map((e) => showEntry(e, opts.examples ?? false)).join("\n\n----\n\n");

    const fileName = /([\w-]+\.scad)\b/i.exec(query)?.[1].toLowerCase();
    const file = this.files.find((f) => f.name.toLowerCase() === fileName);
    if (file) {
      return [`${LIBRARY}/${file.name}${file.summary ? `: ${file.summary}` : ""}`, file.includes.map((l) => `  ${l}`).join("\n"), file.entries.map((e) => listEntry(e, false)).join("\n")].join("\n\n");
    }
    return fileName ? this.listFiles() : this.search(query); // std.scad, say, only includes other files
  }

  private listFiles(): string {
    return [`Files of ${LIBRARY}. Look one up by its name to see what is in it:`, this.files.map((f) => `- ${f.name}${f.summary ? `: ${f.summary}` : ""}`).join("\n")].join("\n\n");
  }

  /** "up" and "UP" are two things in BOSL2, so case only counts for nothing when nothing has the name as written. */
  private find(name: string): DocEntry[] {
    const named = (same: (a: string) => boolean) => [
      ...this.entries.filter((e) => same(e.name)),
      ...this.entries.filter((e) => !same(e.name) && e.aliases.some(same)),
    ];
    const asWritten = named((a) => a === name);
    return asWritten.length > 0 ? asWritten : named((a) => a.toLowerCase() === name.toLowerCase());
  }

  private search(query: string): string {
    const asked = [...new Set(query.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w && w !== LIBRARY.toLowerCase()))];
    const telling = asked.filter((w) => !FILLERS.has(w));
    const words = telling.length > 0 ? telling : asked;
    if (words.length === 0) return this.listFiles();

    this.index ??= this.entries.map((entry) => ({ entry, texts: searchText(entry) }));
    // From the start of a word, so that "how" does not find "show". "gears" also finds "gear", but "boss" not "bosl".
    const patterns = words.map((w) => new RegExp(`(?<![a-z0-9])${w.length > 3 ? w.replace(/(?<![isu])s$/, "") : w}`));
    const found = this.index.map(({ entry, texts }) => ({ entry, worths: patterns.map((p) => texts.find(({ text }) => p.test(text))?.worth ?? 0) }));
    // A word that is in most entries ("shape", "point") says less about what is wanted than a rare one.
    const rarity = words.map((_, i) => Math.log((found.length + 1) / (found.filter((f) => f.worths[i] > 0).length + 1)));
    const hits = found
      .map(({ entry, worths }) => ({ entry, all: worths.every((v) => v > 0), score: worths.reduce((sum, v, i) => sum + v * rarity[i], 0) }))
      .filter((h) => h.score > 0);
    if (hits.length === 0) return `Nothing in ${LIBRARY} matches "${query}". Try other words, or "${LIBRARY}" for a list of its files.`;

    const complete = hits.filter((h) => h.all);
    // The only entry with all the words can be about something else: "M3 screw" is in knuckle_hinge(), but
    // screw() has the M3 only in its examples. So what scores higher than all of those is listed too, after them.
    const least = Math.max(0, ...complete.map((h) => h.score));
    const best = hits.filter((h) => h.all || h.score > least).sort((a, b) => Number(b.all) - Number(a.all) || b.score - a.score || a.entry.name.length - b.entry.name.length);
    const lines = [
      `${LIBRARY}'s documentation has no entry called "${query}". ${complete.length > 0 ? "Matches" : "Nothing matches all of the words either. Closest"}, best first:`,
      best.slice(0, MAX_RESULTS).map((h) => listEntry(h.entry, true)).join("\n"),
    ];
    if (best.length > MAX_RESULTS) lines.push(`(${best.length - MAX_RESULTS} more. Add a word to narrow it down.)`);
    lines.push("Look one up by its name for its arguments and examples.");
    return lines.join("\n\n");
  }
}

let docs: LibraryDocs | undefined;

/** The bundled library's reference. Reading it takes some tens of milliseconds, so only the first lookup does. */
export function bundledLibraryDocs(): LibraryDocs {
  if (!bundledLibraries().includes(LIBRARY)) throw new UserError(`${LIBRARY} is not bundled with this server.`);
  const dir = join(LIBRARIES_DIR, LIBRARY);
  return (docs ??= new LibraryDocs(
    readdirSync(dir)
      .filter((f) => f.endsWith(".scad"))
      .sort()
      .map((f) => parseDocFile(f, readFileSync(join(dir, f), "utf8"))),
  ));
}
