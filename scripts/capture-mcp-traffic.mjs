#!/usr/bin/env node
/**
 * Records the JSON-RPC traffic of the built server over real stdio, so two
 * builds (e.g. before/after an MCP library change) can be compared with diff.
 *
 * Usage: node scripts/capture-mcp-traffic.mjs <out.json> [server entry, default dist/index.js] [--runtime <node or bun>]
 *
 * --runtime is the executable that runs the server (default: the one running
 * this script). scripts/check-runtime-parity.mjs uses it to compare Node and Bun.
 *
 * Every request is sent raw (no MCP client library) and every line the server
 * writes is recorded, along with the files it exported. Volatile values are
 * masked: the temp export folder, viewer port, evaluation time and preview ids. Binary
 * payloads are replaced by a digest; for PNG, 3MF and gzip it covers the uncompressed
 * content, because two zlib builds pack the same pixels into different bytes.
 * open_viewer runs with a stand-in for the browser, except on Windows, where
 * `start` cannot be replaced and the tool is skipped.
 *
 * Each call also has an expected outcome (result, isError result, JSON-RPC
 * error, or no reply). The script exits with 1 when an outcome differs, a
 * tool the server lists is never called successfully, a request goes unanswered, the server prints non-JSON to stdout or anything after its last reply, or a server
 * process exits non-zero, so CI also runs it as a stdio
 * smoke test (on Node, on Bun, and against the bundled .mcpb). It stops at the
 * first unanswered request instead of waiting out every timeout.
 */

import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { crc32, gunzipSync, inflateSync } from "node:zlib";
import AdmZip from "adm-zip";

const { values: options, positionals } = parseArgs({ allowPositionals: true, options: { runtime: { type: "string" } } });
const [outFile, entry = "dist/index.js"] = positionals;
const runtime = options.runtime ?? process.execPath;
if (!outFile) {
  console.error("Usage: node scripts/capture-mcp-traffic.mjs <out.json> [server entry] [--runtime <node or bun>]");
  process.exit(2);
}

const REQUEST_TIMEOUT_MS = 120_000;
const QUIET_MS = 150; // how long to listen for stray messages after a notification
const LONG_TEXT = 1500;

const CAN_FAKE_BROWSER = process.platform !== "win32";

const sha = (buf) => createHash("sha256").update(buf).digest("hex").slice(0, 16);

// ---------------------------------------------------------------------------
// Digests of binary content
// ---------------------------------------------------------------------------

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/**
 * Hashes every chunk of a PNG or APNG, with the image data inflated. The scanlines stay filtered.
 * The checksums cover the compressed bytes, so they are verified instead of hashed.
 */
function pngDigest(bytes) {
  const hash = createHash("sha256");
  let size = "";
  let frames = 0;
  for (let off = PNG_SIGNATURE.length; off < bytes.length; ) {
    const length = bytes.readUInt32BE(off);
    const type = bytes.toString("latin1", off + 4, off + 8);
    const data = bytes.subarray(off + 8, off + 8 + length);
    if (bytes.readUInt32BE(off + 8 + length) !== crc32(bytes.subarray(off + 4, off + 8 + length))) throw new Error(`the ${type} chunk of a PNG has a wrong checksum`);
    hash.update(type);
    if (type === "IDAT" || type === "fdAT") {
      // The server writes one chunk per frame; fdAT starts with a 4-byte sequence number.
      const start = type === "fdAT" ? 4 : 0;
      hash.update(data.subarray(0, start)).update(inflateSync(data.subarray(start)));
      frames++;
    } else {
      if (type === "IHDR") size = `${data.readUInt32BE(0)}x${data.readUInt32BE(4)}`;
      hash.update(data);
    }
    off += 12 + length;
  }
  return `png ${size}, ${frames} frame(s), content sha256:${hash.digest("hex").slice(0, 16)}`;
}

function digest(bytes) {
  if (bytes.subarray(0, 8).equals(PNG_SIGNATURE)) return `<${pngDigest(bytes)}, packed into ${bytes.length} bytes>`;
  if (bytes.toString("latin1", 0, 4) === "PK\x03\x04") {
    const entries = new AdmZip(bytes).getEntries().map((e) => `${e.entryName} ${e.header.size} bytes sha256:${sha(e.getData())}`);
    return `<zip of ${entries.join(", ")}, packed into ${bytes.length} bytes>`;
  }
  if (bytes[0] === 0x1f && bytes[1] === 0x8b) return `<gzip of ${sha(gunzipSync(bytes))}, packed into ${bytes.length} bytes>`;
  return `<${bytes.length} bytes sha256:${sha(bytes)}>`;
}

/** Digest of every file below `dir`, by relative path with forward slashes. */
function digestFiles(dir) {
  const files = readdirSync(dir, { recursive: true })
    .filter((f) => statSync(join(dir, f)).isFile())
    .map((f) => [f.replaceAll("\\", "/"), digest(readFileSync(join(dir, f)))]);
  return Object.fromEntries(files.sort(([a], [b]) => (a < b ? -1 : 1)));
}

/** A folder with stand-ins for the commands that open a browser; they write the URL to `opened` instead. */
function fakeBrowser(dir) {
  const bin = join(dir, "bin");
  const opened = join(dir, "opened.txt");
  mkdirSync(bin);
  for (const name of ["open", "xdg-open"]) writeFileSync(join(bin, name), `#!/bin/sh\nprintf '%s' "$1" > '${opened}'\n`, { mode: 0o755 });
  return {
    bin,
    /** The URL the server opened, or "" if it opens none within 5 seconds. */
    async openedUrl() {
      for (let i = 0; i < 100; i++) {
        const url = existsSync(opened) ? readFileSync(opened, "utf8") : "";
        if (url) return url;
        await sleep(50);
      }
      return "";
    },
  };
}

// ---------------------------------------------------------------------------
// One server process = one MCP session
// ---------------------------------------------------------------------------

function startSession(outDir, browser) {
  // Not the user's home, where the models for the view in the chat are kept.
  const home = join(outDir, "..", "home");
  const env = { ...process.env, HOME: home, USERPROFILE: home, OPENSCAD_AUTO_OPEN_VIEWER: "false", OPENSCAD_OUTPUT_DIR: outDir };
  if (browser) env.PATH = `${browser.bin}${delimiter}${env.PATH}`;
  const child = spawn(runtime, [resolve(entry)], { env, stdio: ["pipe", "pipe", "pipe"] });
  child.stdin.on("error", () => {}); // EPIPE after a crash shows up as a missing response instead
  const inbox = [];
  const waiters = [];
  const stderr = [];
  const stdout = createInterface({ input: child.stdout });
  const stdoutClosed = new Promise((r) => stdout.on("close", r));
  stdout.on("line", (line) => {
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      msg = { __unparseable_stdout_line: line };
    }
    inbox.push(msg);
    for (const w of [...waiters]) w();
  });
  createInterface({ input: child.stderr }).on("line", (line) => stderr.push(line));
  let hasExited = false;
  const exited = new Promise((r) =>
    child.on("exit", (code, signal) => {
      hasExited = true;
      r({ code, signal });
      for (const w of [...waiters]) w();
    }).on("error", (e) => {
      // The runtime could not be started, so "exit" never comes.
      stderr.push(String(e));
      hasExited = true;
      r({ code: null, signal: null });
      for (const w of [...waiters]) w();
    }),
  );

  /** Collect everything received until `done(inbox)` is true, the server exits, or the timeout hits. */
  const until = (done, timeoutMs) =>
    new Promise((res) => {
      const finish = () => {
        clearTimeout(timer);
        waiters.splice(waiters.indexOf(check), 1);
        res(inbox.splice(0));
      };
      const check = () => (done(inbox) || hasExited) && finish();
      const timer = setTimeout(finish, timeoutMs);
      waiters.push(check);
      check();
    });

  const answered = (box, id) => box.some((m) => m.id === id && !("method" in m));
  /** Waits for the response to `id`; throws if the server exits or the timeout hits first. */
  const awaitResponse = async (id, what) => {
    const received = await until((box) => answered(box, id), REQUEST_TIMEOUT_MS);
    if (!answered(received, id)) {
      throw new Error(`no response to ${what} (${hasExited ? "server exited" : `timed out after ${REQUEST_TIMEOUT_MS / 1000}s`})`);
    }
    return received;
  };

  return {
    async request(id, method, params) {
      const msg = { jsonrpc: "2.0", id, method, ...(params !== undefined ? { params } : {}) };
      child.stdin.write(JSON.stringify(msg) + "\n");
      return { send: msg, receive: await awaitResponse(id, method) };
    },
    async notify(method, params) {
      const msg = { jsonrpc: "2.0", method, ...(params !== undefined ? { params } : {}) };
      child.stdin.write(JSON.stringify(msg) + "\n");
      return { send: msg, receive: await until(() => false, QUIET_MS) };
    },
    async raw(line) {
      child.stdin.write(line + "\n");
      return { send: line, receive: await until((box) => box.length > 0, 2000) };
    },
    /** Ends the session. `unread` is what the server wrote after the last reply. */
    async close() {
      child.stdin.end();
      const timer = setTimeout(() => child.kill("SIGKILL"), 5000);
      const exit = await exited;
      clearTimeout(timer);
      await stdoutClosed;
      return { exit, stderr, unread: inbox.splice(0) };
    },
  };
}

// ---------------------------------------------------------------------------
// Normalisation
// ---------------------------------------------------------------------------

function makeNormalizer(outDir) {
  const real = realpathSync(outDir);
  const dirs = [...new Set([real, outDir])].sort((a, b) => b.length - a.length);
  const urls = dirs.map((d) => pathToFileURL(d).href);

  const str = (s) => {
    for (const u of urls) s = s.split(u).join("file://<OUT>");
    for (const d of dirs) s = s.split(d).join("<OUT>");
    return s
      .replace(/http:\/\/(localhost|127\.0\.0\.1):\d+/g, "http://$1:<PORT>")
      .replace(/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}(?=\/\d+\.\d+$)/, "<RUN>")
      .replace(/evaluated in \d+(\.\d+)?s/g, "evaluated in <T>s")
      .replace(/\bin \d+(\.\d+)? ?ms\b/g, "in <T>ms")
      .replace(/ mm in \d+(\.\d+)? s\./g, " mm in <T> s.");
  };

  const walk = (v, key) => {
    if (typeof v === "string") {
      if ((key === "data" || key === "blob") && v.length > 64) {
        return digest(Buffer.from(v, "base64"));
      }
      const s = str(v);
      return s.length > LONG_TEXT ? `<text ${s.length} chars sha256:${sha(s)}> ${s.slice(0, 200)}…` : s;
    }
    if (Array.isArray(v)) return v.map((x) => walk(x, key));
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x, k)]));
    return v;
  };
  return walk;
}

// ---------------------------------------------------------------------------
// Scenario
// ---------------------------------------------------------------------------

const CLIENT = { name: "traffic-capture", version: "1.0.0" };
const init = (protocolVersion, capabilities = {}) => ["initialize", { protocolVersion, capabilities, clientInfo: CLIENT }];

/** Returns the problems that don't belong to a single call. */
async function mainSession(s, rec, { browser }) {
  let id = 0;
  const listed = new Set();
  const succeeded = new Set();
  const req = async (label, method, params, expect = "result", check) => rec(label, await s.request(++id, method, params), expect, check);
  const call = (label, name, args, expect = "result", check) =>
    req(`tools/call ${name}: ${label}`, "tools/call", { name, ...(args !== undefined ? { arguments: args } : {}) }, expect, (r) => {
      if (!r.result.isError) succeeded.add(name);
      return check?.(r);
    });

  await req("initialize", ...init("2025-06-18"), "result", (r) =>
    r.result.serverInfo?.name === "sketchpad-3d-model-mcp" ? undefined : `unexpected serverInfo ${JSON.stringify(r.result.serverInfo)}`,
  );
  rec("notifications/initialized", await s.notify("notifications/initialized"), "none");
  await req("ping", "ping");
  await req("tools/list", "tools/list", undefined, "result", (r) => {
    for (const t of r.result.tools ?? []) listed.add(t.name);
    return ["render", "export", "validate"].every((n) => listed.has(n)) ? undefined : "tools/list is missing core tools";
  });
  await req("resources/list", "resources/list");
  await req("resources/templates/list", "resources/templates/list");
  await req("resources/read cheatsheet", "resources/read", { uri: "openscad://cheatsheet" });
  await req("resources/read unknown", "resources/read", { uri: "openscad://nope" }, "error");
  await req("prompts/list (no prompts)", "prompts/list", undefined, "error");
  await req("logging/setLevel (no logging capability)", "logging/setLevel", { level: "info" }, "error");
  // The SDK answered with "method not found"; tmcp with a null result. Clients only call it when `completions` is advertised.
  await req("completion/complete (unsupported)", "completion/complete", { ref: { type: "ref/resource", uri: "openscad://cheatsheet" }, argument: { name: "x", value: "" } }, "any");
  await req("unknown method", "does/not/exist", undefined, "error");

  // Simple informational tools
  await call("ok", "get_version");
  await call("ok", "list_libraries");
  await call("by name", "library_docs", { query: "threaded_rod" });
  await call("by words", "library_docs", { query: "snap fit" });
  await call("no query (schema)", "library_docs", {}, "isError");
  await call("ok", "cheatsheet");

  // validate
  await call("ok with echo", "validate", { code: 'echo("ok"); cube(1);' });
  await call("assert failure", "validate", { code: 'assert(false, "too thin");' }, "isError");

  // render
  await call("ok", "render", { code: '// Test block\necho("w", 40);\ncube([40, 20, 10]);', width: 320, height: 240 });
  await call("cached", "render", { code: '// Test block\necho("w", 40);\ncube([40, 20, 10]);', width: 320, height: 240, view: "top" });
  await call("orthographic + params", "render", { code: "cube([w, 5, 5]);", params: { w: 12 }, projection: "orthographic", width: 128, height: 128, title: "param cube" });
  await call("BOSL2, fonts and curves", "render", { code: 'include <BOSL2/std.scad>\ncuboid([30, 20, 8], rounding=3, $fn=24) attach(TOP) linear_extrude(2) text("Ag", size=9, halign="center", valign="center");\nright(25) color("teal") sphere(d=12, $fn=40);', width: 320, height: 240 });
  await call("syntax error", "render", { code: "cube([10, 10, 10);" }, "isError");
  await call("empty geometry", "render", { code: "difference() { cube(5); cube(10); }" }, "isError");
  await call("invalid view", "render", { code: "cube(1);", view: "sideways" }, "isError");
  await call("no source", "render", {}, "isError");
  await call("width out of range (schema)", "render", { code: "cube(1);", width: 100000 }, "isError");
  await call("wrong type (schema)", "render", { code: 42 }, "isError");
  await call("no arguments object", "render", undefined, "isError");

  // render_multiview / render_turntable
  await call("default views", "render_multiview", { code: "cube([10, 20, 30]);", width: 128, height: 128 });
  await call("custom views", "render_multiview", { code: "cube(1);", views: ["iso", "bottom"], width: 128, height: 128 });
  await call("bad view enum (schema)", "render_multiview", { code: "cube(1);", views: ["sideways"] }, "isError");
  await call("4 frames", "render_turntable", { code: "cube(5);", frames: 4, width: 128, height: 128 });

  // physics lab: loads Rapier from assets/ and runs the solver in its worker, both of which depend on the package layout
  const shelf = "cube([60, 20, 5]);";
  await call("no model yet or 2D", "show_with_model", { objects: [{ name: "Pen", code: "cylinder(d=8, h=100);" }], width: 256, height: 256 }, "any");
  await call("shelf for objects", "render", { code: shelf, width: 256, height: 256 });
  await call("fits", "show_with_model", { objects: [{ name: "Pen", code: "cylinder(d=8, h=100);", position: [20, 10, 5], weight_g: 9 }], width: 256, height: 256 });
  await call("too thin for the table", "show_with_model", { objects: [{ name: "Wire", code: "cube([30, 0.001, 0.001]);", position: [0, 0, 20], weight_g: 1, moves_with_model: false }], width: 256, height: 256 });
  await call("collides", "show_with_model", { objects: [{ name: "Pen", code: "cylinder(d=8, h=100);", position: [20, 10, 2] }], width: 256, height: 256 });
  await call("box, lid and copies in one call", "show_with_model", {
    code: "difference() { cube([60, 40, 20]); translate([2, 2, 2]) cube([56, 36, 20]); }", title: "Box",
    objects: [{ name: "Lid", code: "cube([60, 40, 2]);", position: [0, 0, 20.2], moves_with_model: false }, { name: "Die", code: "cube(10);", count: 3 }], width: 256, height: 256,
  });
  await call("copies that move with the model", "show_with_model", { objects: [{ name: "Die", code: "cube(10);", count: 3, moves_with_model: true }] }, "isError");
  await call("broken object", "show_with_model", { objects: [{ name: "Pen", code: "cylinder(d=8" }] }, "isError");
  await call("stand", "physics_test", { code: shelf, test: "stand", width: 256, height: 256 });
  await call("drop", "physics_test", { code: shelf, test: "drop", height_mm: 50, width: 256, height: 256 });
  await call("2D design", "physics_test", { code: "square(10);", test: "stand" }, "isError");
  const held = [{ at: { side: "left" }, kind: "fixed" }];
  await call("shelf", "stress_test", { code: shelf, supports: held, loads: [{ at: { side: "right" }, force: [0, 0, -5] }], quality: "fast", width: 256, height: 256 });
  await call("place off the model", "stress_test", { code: shelf, supports: held, loads: [{ at: { point: [0, 0, 500] }, force: [0, 0, -5] }], quality: "fast" }, "isError");
  await call("unknown plastic (schema)", "stress_test", { code: shelf, print: { material: "wood" } }, "isError");
  await call("after a test", "stress_setup");
  await call("earlier version", "stress_setup", { version: 1 });
  await call("no such version", "stress_setup", { version: 999 }, "isError");
  await call("no arguments object", "stress_setup", undefined);
  await call("no page open", "switch_viewer_tab", { tab: "stress" });
  await call("unknown tab (schema)", "switch_viewer_tab", { tab: "table" }, "isError");

  // export
  await call("3mf with title", "export", { code: 'color("red") cube(10);', format: "3mf", title: "Red cube" });
  await call("3mf again (numbered name)", "export", { code: 'color("red") cube(10);', format: "3mf", title: "Red cube" });
  await call("stl inferred from path, embedded", "export", { code: "cube(2);", path: "nested/part.stl", embed: true });
  await call("into a folder", "export", { code: "cube(2);", path: "nested/", title: "in folder" });
  await call("obj", "export", { code: "cube(2);", format: "obj", title: "obj part" });
  await call("format/path mismatch", "export", { code: "cube(1);", path: "x.3mf", format: "stl" }, "isError");
  await call("off with colours", "export", { code: 'color("teal") sphere(d=10, $fn=24);', format: "off", title: "ball" });
  await call("csg", "export", { code: "rotate([0, 0, 30]) cube(2);", format: "csg", title: "tree" });
  await call("dxf 2D", "export", { code: "circle(d=10, $fn=24);", format: "dxf", title: "disc" });
  await call("svg 2D", "export", { code: "square([20, 10]);", format: "svg", title: "plate" });
  await call("2D as stl", "export", { code: "square([20, 10]);", format: "stl" }, "isError");
  await call("unsupported format (schema)", "export", { code: "cube(1);", format: "step" }, "isError");

  // .scad files
  await call("lib", "save_scad_file", { path: "proj/parts/lib.scad", code: "module part(s) { cube(s); }\n" });
  await call("main", "save_scad_file", { path: "proj/main.scad", code: "use <parts/lib.scad>\npart(6);\n" });
  await call("exists", "save_scad_file", { path: "proj/main.scad", code: "cube(1);" }, "isError");
  await call("wrong extension", "save_scad_file", { path: "x.sh", code: "rm -rf /" }, "isError");
  await call("missing code (schema)", "save_scad_file", { path: "y.scad" }, "isError");
  await call("ok", "read_scad_file", { path: "<OUT>/proj/main.scad" });
  await call("missing file", "read_scad_file", { path: "<OUT>/proj/nope.scad" }, "isError");
  await call("render from file with relative use", "render", { file: "<OUT>/proj/main.scad", width: 64, height: 64 });

  // open_viewer
  const issues = [];
  if (browser) {
    let reply = "";
    await call("ok", "open_viewer", undefined, "result", (r) => void (reply = r.result.content[0].text));
    const url = await browser.openedUrl();
    if (!url || !reply.includes(url)) issues.push(`open_viewer opened "${url}" in the browser, but replied "${reply}"`);
  } else {
    listed.delete("open_viewer"); // it would open a real browser
  }

  // errors
  await call("unknown tool", "no_such_tool", {}, "isError");
  await req("tools/call without params", "tools/call", undefined, "error");

  const missed = [...listed].filter((name) => !succeeded.has(name));
  if (missed.length) issues.push(`no successful call to ${missed.join(", ")}: add one to mainSession()`);
  return issues;
}

/** A client that shows models in the chat (MCP Apps): what the view in it asks for. */
const inlineView = { preview: undefined };

/** The view can talk to another copy of the server than the one that made the model. */
async function otherProcessSession(s, rec, { browser }) {
  rec("initialize", await s.request(1, ...init("2025-11-25", { extensions: { "io.modelcontextprotocol/ui": { mimeTypes: ["text/html;profile=mcp-app"] } } })));
  rec("tools/call read_preview_mesh: made by another process", await s.request(2, "tools/call", { name: "read_preview_mesh", arguments: { preview: inlineView.preview, offset: 0 } }), "result");
  if (!browser) return []; // it would open a real browser
  // The process that made the model has ended, so this one opens its own viewer.
  const opened = await s.request(3, "tools/call", { name: "open_preview_viewer", arguments: { viewer: "http://localhost:1" } });
  rec("tools/call open_preview_viewer", opened);
  const url = await browser.openedUrl(), reply = opened.receive.find((m) => m.id === 3)?.result?.content?.[0].text;
  return url && reply?.includes(url) ? [] : [`open_preview_viewer opened "${url}" in the browser, but replied "${reply}"`];
}

async function inlineViewSession(s, rec) {
  const issues = [];
  let id = 0;
  const req = async (label, method, params, expect, check) => {
    const exchange = await s.request(++id, method, params);
    rec(label, exchange, expect, check);
    return exchange.receive.find((m) => m.id === id)?.result;
  };
  await req("initialize", ...init("2025-11-25", { extensions: { "io.modelcontextprotocol/ui": { mimeTypes: ["text/html;profile=mcp-app"] } } }));
  const list = await req("tools/list", "tools/list");
  const uri = list?.tools.find((t) => t.name === "render")?._meta?.ui?.resourceUri;
  if (!list?.tools.some((t) => t.name === "read_preview_mesh")) issues.push("the view's own tool is not listed");
  await req("resources/list", "resources/list");
  await req("resources/read the view", "resources/read", { uri }, "result", (r) => (r.result.contents[0].text.includes("<script type=\"module\">") ? undefined : "the view has no script in it"));
  const render = await req("tools/call render", "tools/call", { name: "render", arguments: { code: "cube([40, 20, 10]);", width: 64, height: 64 } });
  const preview = render?._meta?.["sketchpad-3d/preview"]?.id;
  await req("tools/call read_preview_mesh", "tools/call", { name: "read_preview_mesh", arguments: { preview, offset: 0 } });
  inlineView.preview = preview;
  await req("tools/call read_preview_mesh: unknown", "tools/call", { name: "read_preview_mesh", arguments: { preview: "old", offset: 0 } }, "isError");
  return issues;
}

async function main() {
  const tempDir = mkdtempSync(join(tmpdir(), "mcp-traffic-"));
  const outDir = join(tempDir, "out");
  mkdirSync(outDir);
  const normalize = makeNormalizer(outDir);
  const problems = [];
  const transcript = { entry, problems, sessions: [] };

  /** Returns why an exchange doesn't match `expect` ("result" | "isError" | "error" | "none" | "any"), or undefined. */
  const mismatch = (ex, expect) => {
    if (expect === "any") return undefined;
    if (expect === "none") return ex.receive.length ? `expected no reply, got ${ex.receive.length} message(s)` : undefined;
    const r = ex.receive.find((m) => m.id === ex.send.id && !("method" in m));
    const got = r?.error ? "JSON-RPC error" : r?.result?.isError ? "isError result" : r ? "result" : "no response";
    const want = { result: "result", isError: "isError result", error: "JSON-RPC error" }[expect];
    return got === want ? undefined : `expected ${want}, got ${got}`;
  };

  /** Runs one session; returns false if it had to be aborted (no point starting more). */
  const run = async (name, scenario) => {
    const browser = CAN_FAKE_BROWSER ? fakeBrowser(mkdtempSync(join(tempDir, "browser-"))) : undefined; // sessions run at the same time
    const s = startSession(outDir, browser);
    const exchanges = [];
    // "<OUT>" in arguments is a placeholder for the temp folder
    const fill = (v) => JSON.parse(JSON.stringify(v).split("<OUT>").join(outDir.replace(/\\/g, "\\\\")));
    const wrapped = {
      request: (id, method, params) => s.request(id, method, params === undefined ? undefined : fill(params)),
      notify: s.notify,
      raw: s.raw,
    };
    const rec = (label, ex, expect = "result", check) => {
      exchanges.push({ label, send: normalize(ex.send), receive: normalize(ex.receive) });
      const issues = [];
      for (const m of ex.receive) if ("__unparseable_stdout_line" in m) issues.push(`non-JSON on stdout: ${m.__unparseable_stdout_line.slice(0, 120)}`);
      const wrong = mismatch(ex, expect);
      if (wrong) issues.push(wrong);
      const response = typeof ex.send === "object" ? ex.receive.find((m) => m.id === ex.send.id && !("method" in m)) : undefined;
      const checked = !wrong && check && response?.result ? check(response) : undefined;
      if (checked) issues.push(checked);
      for (const issue of issues) problems.push(`[${name}] ${label}: ${issue}`);
      const last = ex.receive.at(-1);
      process.stderr.write(`[${name}] ${label}${last?.error ? " → JSON-RPC error" : last?.result?.isError ? " → isError" : ""}${issues.length ? `  ✗ ${issues.join("; ")}` : ""}\n`);
    };
    let completed = true;
    try {
      const issues = (await scenario(wrapped, rec, { browser })) ?? [];
      problems.push(...issues.map((issue) => `[${name}] ${issue}`));
    } catch (e) {
      problems.push(`[${name}] aborted: ${e.message}`);
      process.stderr.write(`[${name}] ✗ aborted: ${e.message}\n`);
      completed = false;
    }
    const { exit, stderr, unread } = await s.close();
    if (unread.length) problems.push(`[${name}] unexpected output after the last reply: ${JSON.stringify(unread).slice(0, 200)}`);
    if (exit.code !== 0) problems.push(`[${name}] server exited with ${JSON.stringify(exit)}`);
    transcript.sessions.push({ name, exchanges, exit, stderr: normalize(stderr) });
    return completed;
  };

  try {
    const sessions = [
      ["main", mainSession],
      ...["2025-11-25", "2025-03-26", "2024-11-05", "1999-01-01"].map((v) => [
        `negotiate ${v}`,
        async (s, rec) => rec("initialize", await s.request(1, ...init(v))),
      ]),
      // The SDK accepted any string here; tmcp rejects a malformed version.
      ["negotiate garbage", async (s, rec) => rec("initialize", await s.request(1, ...init("garbage")), "any")],
      ["inline view", inlineViewSession],
      ["inline view in another process", otherProcessSession],
      ["before initialize", async (s, rec) => rec("tools/list before initialize", await s.request(1, "tools/list"))],
      [
        "malformed input",
        async (s, rec) => {
          rec("initialize", await s.request(1, ...init("2025-06-18")));
          rec("invalid JSON line", await s.raw("{not json"), "none");
          rec("request without jsonrpc field", await s.raw(JSON.stringify({ id: 2, method: "ping" })), "any");
          rec("ping still works", await s.request(3, "ping"));
        },
      ],
    ];
    const inTurn = async (list) => {
      for (const [name, scenario] of list) if (!(await run(name, scenario))) break;
    };
    // The short sessions mostly wait for replies that must not come, so they run next to the main one.
    await Promise.all([inTurn(sessions.slice(0, 1)), inTurn(sessions.slice(1))]);
    const order = sessions.map(([name]) => name);
    transcript.sessions.sort((a, b) => order.indexOf(a.name) - order.indexOf(b.name));
    transcript.files = digestFiles(outDir);
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }

  writeFileSync(outFile, JSON.stringify(transcript, null, 2) + "\n");
  console.error(`Wrote ${outFile}`);
  if (problems.length) {
    console.error(`\n${problems.length} problem(s):\n${problems.join("\n")}`);
    process.exit(1);
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
