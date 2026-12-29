#!/usr/bin/env node
/**
 * Checks that the built server behaves the same on Node and on Bun: it runs the
 * scenario of capture-mcp-traffic.mjs against both and compares every response,
 * every exported file and every exit code.
 *
 * Usage: node scripts/check-runtime-parity.mjs                  compare this Node with the `bun` on the PATH
 *        node scripts/check-runtime-parity.mjs <a.json> <b.json>  compare two finished captures
 *
 * Exits with 1 when the two differ, or when either capture fails its own checks.
 * What may differ is listed in `comparable()` below, with the reason for each.
 */

import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);
const CAPTURE = fileURLToPath(new URL("capture-mcp-traffic.mjs", import.meta.url));
const MAX_REPORTED = 40;

// ---------------------------------------------------------------------------
// Comparison
// ---------------------------------------------------------------------------

/**
 * stderr without the stack traces of the exceptions that tmcp logs. Each runtime
 * formats those its own way, but always indented, and words its own TypeErrors.
 */
function withoutStackTraces(lines) {
  return lines
    .filter((line) => !/^(\s|\}?$)/.test(line))
    .map((line) => line.replace(/( JSON-RPC method: TypeError: ).*/, "$1<exception>"));
}

/** The part of a capture that has to be the same on every runtime. */
function comparable(capture) {
  const text = (s) =>
    s
      // Node and Bun bundle different zlib builds, which pack the same content into different sizes.
      .replace(/, packed into \d+ bytes>/g, ">")
      .replace(/(Exported 3MF to .*) \(\d+(\.\d+)? [KM]B\)/g, "$1");
  const walk = (v) => {
    if (typeof v === "string") return text(v);
    if (Array.isArray(v)) return v.map(walk);
    // The packed size of a model for the view in the chat; what is packed in it is compared.
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, k === "total" ? "<size>" : walk(x)]));
    return v;
  };
  // An internal error carries the message of the JavaScript exception, which V8 and JavaScriptCore word differently.
  const message = (m) => (m.error?.code === -32603 ? { ...m, error: { ...m.error, message: "<exception>" } } : m);

  return {
    sessions: Object.fromEntries(
      capture.sessions.map((s) => [
        s.name,
        {
          exchanges: Object.fromEntries(s.exchanges.map((e, i) => [`${i + 1}. ${e.label}`, { send: walk(e.send), receive: walk(e.receive.map(message)) }])),
          exit: s.exit,
          stderr: withoutStackTraces(s.stderr),
        },
      ]),
    ),
    files: walk(capture.files),
  };
}

/** Every leaf where `a` and `b` differ, as { path, a, b }. */
function differences(a, b, path = []) {
  if (Object.is(a, b)) return [];
  const isNode = (v) => v !== null && typeof v === "object";
  if (!isNode(a) || !isNode(b) || Array.isArray(a) !== Array.isArray(b)) return [{ path, a, b }];
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].flatMap((key) => differences(a[key], b[key], [...path, key]));
}

/** Both values around the first character that differs. */
function excerpts(a, b) {
  const [x, y] = [a, b].map((v) => (v === undefined ? "(missing)" : JSON.stringify(v)));
  let at = 0;
  while (at < x.length && x[at] === y[at]) at++;
  const start = Math.max(0, at - 60);
  return [x, y].map((s) => `${start ? "…" : ""}${s.slice(start, at + 160)}${s.length > at + 160 ? "…" : ""}`);
}

/** Prints how the captures differ. Returns whether they are the same. */
function compare(first, second) {
  const found = differences(comparable(first.capture), comparable(second.capture));
  const calls = first.capture.sessions.reduce((n, s) => n + s.exchanges.length, 0);
  const files = Object.keys(first.capture.files).length;
  if (!found.length) {
    console.log(`✓ ${first.name} and ${second.name} gave the same results: ${calls} exchanges, ${files} exported files.`);
    return true;
  }
  console.error(`✗ ${first.name} and ${second.name} differ in ${found.length} place(s):`);
  for (const { path, a, b } of found.slice(0, MAX_REPORTED)) {
    const [x, y] = excerpts(a, b);
    console.error(`\n${path.join(" › ")}\n  ${first.name}: ${x}\n  ${second.name}: ${y}`);
  }
  if (found.length > MAX_REPORTED) console.error(`\n…and ${found.length - MAX_REPORTED} more.`);
  return false;
}

// ---------------------------------------------------------------------------
// Captures
// ---------------------------------------------------------------------------

/** "Node 24.1.0" or "Bun 1.5.0", asked from the executable itself. */
async function describeRuntime(executable) {
  const { stdout } = await run(executable, ["-p", "process.versions.bun ? 'Bun ' + process.versions.bun : 'Node ' + process.versions.node"]);
  return stdout.trim();
}

/** Records the scenario with the server on `executable`. The capture itself always runs on this Node. */
async function capture(executable, name, outFile) {
  try {
    await run(process.execPath, [CAPTURE, outFile, "--runtime", executable], { maxBuffer: 64 * 1024 * 1024 });
  } catch (e) {
    console.error(`✗ The capture on ${name} failed:\n${e.stderr || e}\n`);
    return undefined;
  }
  return { name, capture: JSON.parse(readFileSync(outFile, "utf8")) };
}

async function main() {
  const args = process.argv.slice(2);
  if (args.length === 2) {
    const [first, second] = args.map((file) => ({ name: file, capture: JSON.parse(readFileSync(file, "utf8")) }));
    const failed = [first, second].filter(({ capture }) => capture.problems.length);
    for (const { name, capture } of failed) console.error(`✗ The capture in ${name} failed:\n${capture.problems.join("\n")}\n`);
    return compare(first, second) && !failed.length;
  }
  if (args.length) {
    console.error("Usage: node scripts/check-runtime-parity.mjs [<a.json> <b.json>]");
    process.exit(2);
  }

  const node = await describeRuntime(process.execPath);
  const bun = await describeRuntime("bun").catch((e) => {
    throw new Error(`Could not run "bun", which has to be installed and on the PATH (${e.message})`);
  });
  if (!node.startsWith("Node") || !bun.startsWith("Bun")) throw new Error(`Expected Node and Bun, got ${node} and ${bun}. Run this script with node.`);

  const dir = mkdtempSync(join(tmpdir(), "mcp-parity-"));
  const files = [join(dir, "node.json"), join(dir, "bun.json")];
  const captures = await Promise.all([capture(process.execPath, node, files[0]), capture("bun", bun, files[1])]);
  const same = captures.every(Boolean) && compare(...captures);
  if (same) rmSync(dir, { recursive: true, force: true });
  else console.error(`\nThe captures are in ${dir}`);
  return same;
}

main().then(
  (same) => process.exit(same ? 0 : 1),
  (e) => {
    console.error(e.message);
    process.exit(1);
  },
);
