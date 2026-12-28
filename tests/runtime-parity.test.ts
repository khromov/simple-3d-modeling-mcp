import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

// The comparison half of scripts/check-runtime-parity.mjs. The captures it
// compares are made in CI, which has both runtimes and a built server.

const dir = mkdtempSync(join(tmpdir(), "parity-test-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

interface Options {
  text?: string;
  image?: string;
  error?: { code: number; message: string };
  stderr?: string[];
  exitCode?: number;
  files?: Record<string, string>;
}

function capture({ text = "Size: 1 × 1 × 1 mm", image = "<png 8x8, 1 frame(s), content sha256:aa, packed into 90 bytes>", error, stderr = [], exitCode = 0, files = {} }: Options = {}) {
  const reply = error ? { error } : { result: { content: [{ type: "image", data: image }, { type: "text", text }] } };
  return {
    entry: "dist/index.js",
    sessions: [
      {
        name: "main",
        exchanges: [{ label: "render", send: { id: 1, method: "tools/call" }, receive: [{ jsonrpc: "2.0", id: 1, ...reply }] }],
        exit: { code: exitCode, signal: null },
        stderr,
      },
    ],
    files,
  };
}

function compare(a: unknown, b: unknown) {
  const paths = [a, b].map((value, i) => {
    const path = join(dir, `${i}.json`);
    writeFileSync(path, JSON.stringify(value));
    return path;
  });
  const { status, stdout, stderr } = spawnSync(process.execPath, ["scripts/check-runtime-parity.mjs", ...paths], { encoding: "utf8" });
  return { status, output: stdout + stderr };
}

describe("runtime parity check", () => {
  it("accepts captures that only differ in compression, exception wording and stack traces", () => {
    expect(compare(capture(), capture()).status).toBe(0);
    expect(compare(capture(), capture({ image: "<png 8x8, 1 frame(s), content sha256:aa, packed into 70 bytes>" })).status).toBe(0);
    expect(compare(capture({ text: "Exported 3MF to <OUT>/a.3mf (1.2 KB)." }), capture({ text: "Exported 3MF to <OUT>/a.3mf (1.1 KB)." })).status).toBe(0);
    expect(compare(capture({ error: { code: -32603, message: "V8" } }), capture({ error: { code: -32603, message: "JSC" } })).status).toBe(0);
    expect(compare(capture({ stderr: ["    at foo (a.js:1:2)"] }), capture({ stderr: [] })).status).toBe(0);
  });

  it.each<[string, Options, Options, string]>([
    ["text", {}, { text: "Size: 1 × 1 × 2 mm" }, "content › 1 › text"],
    ["pixels", {}, { image: "<png 8x8, 1 frame(s), content sha256:bb, packed into 90 bytes>" }, "content › 0 › data"],
    ["the size of an uncompressed export", { text: "Exported STL to <OUT>/a.stl (0.7 KB)." }, { text: "Exported STL to <OUT>/a.stl (0.8 KB)." }, "text"],
    ["an error the server words itself", { error: { code: -32602, message: "a" } }, { error: { code: -32602, message: "b" } }, "error › message"],
    ["the error code", { error: { code: -32603, message: "a" } }, { error: { code: -32602, message: "a" } }, "error › code"],
    ["an error on one side only", {}, { error: { code: -32603, message: "a" } }, "(missing)"],
    ["the server's own log", {}, { stderr: ["[sketchpad-3d-model-mcp] fatal: x"] }, "log"],
    ["the exit code", {}, { exitCode: 1 }, "exit › code"],
    ["an exported file", { files: { "a.stl": "<684 bytes sha256:aa>" } }, { files: { "a.stl": "<684 bytes sha256:bb>" } }, "files › a.stl"],
    ["a file that only one exported", { files: { "a.stl": "<684 bytes sha256:aa>" } }, {}, "files › a.stl"],
  ])("reports a difference in %s", (_what, a, b, where) => {
    const { status, output } = compare(capture(a), capture(b));
    expect(status).toBe(1);
    expect(output).toContain(where);
  });

  it("reports a call or session that only one capture has", () => {
    const full = capture();
    const noCalls = { ...full, sessions: [{ ...full.sessions[0], exchanges: [] }] };
    expect(compare(full, noCalls).output).toContain("1. render");
    expect(compare(noCalls, full).status).toBe(1);
    expect(compare(full, { ...full, sessions: [] }).status).toBe(1);
  });
});
