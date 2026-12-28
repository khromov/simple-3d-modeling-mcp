import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { encodePng } from "../src/rendering/png.js";

// Tests what scripts/check-runtime-parity.mjs and scripts/capture-mcp-traffic.mjs
// report. The real comparison runs in CI, which has both runtimes and a built server.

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
    problems: [] as string[],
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
    const logged = (message: string) => `An unexpected error occurred while executing "tools/call" JSON-RPC method: TypeError: ${message}`;
    expect(compare(capture({ stderr: [logged("V8"), "    at foo (a.js:1:2) {", "  code: 1", "}"] }), capture({ stderr: [logged("JSC"), " code: 1,", "", "      at foo (a.js:1:2)", ""] })).status).toBe(0);
  });

  it.each<[string, Options, Options, string]>([
    ["text", {}, { text: "Size: 1 × 1 × 2 mm" }, "content › 1 › text"],
    ["pixels", {}, { image: "<png 8x8, 1 frame(s), content sha256:bb, packed into 90 bytes>" }, "content › 0 › data"],
    ["the size of an uncompressed export", { text: "Exported STL to <OUT>/a.stl (0.7 KB)." }, { text: "Exported STL to <OUT>/a.stl (0.8 KB)." }, "text"],
    ["an error the server words itself", { error: { code: -32602, message: "a" } }, { error: { code: -32602, message: "b" } }, "error › message"],
    ["the error code", { error: { code: -32603, message: "a" } }, { error: { code: -32602, message: "a" } }, "error › code"],
    ["an error on one side only", {}, { error: { code: -32603, message: "a" } }, "(missing)"],
    ["the server's own log", {}, { stderr: ["[sketchpad-3d-model-mcp] fatal: x"] }, "stderr"],
    ["a warning of the runtime", {}, { stderr: ["warn: node:zlib is not fully supported"] }, "stderr"],
    ["the exit code", {}, { exitCode: 1 }, "exit › code"],
    ["an exported file", { files: { "a.stl": "<684 bytes sha256:aa>" } }, { files: { "a.stl": "<684 bytes sha256:bb>" } }, "files › a.stl"],
    ["a file that only one exported", { files: { "a.stl": "<684 bytes sha256:aa>" } }, {}, "files › a.stl"],
  ])("reports a difference in %s", (_what, a, b, where) => {
    const { status, output } = compare(capture(a), capture(b));
    expect(status).toBe(1);
    expect(output).toContain(where);
  });

  it("fails when a capture failed, even if both are the same", () => {
    const failed = { ...capture(), problems: ["[main] aborted: server exited"] };
    const { status, output } = compare(failed, failed);
    expect(status).toBe(1);
    expect(output).toContain("[main] aborted: server exited");
  });

  it("reports a call or session that only one capture has", () => {
    const full = capture();
    const noCalls = { ...full, sessions: [{ ...full.sessions[0], exchanges: [] }] };
    expect(compare(full, noCalls).output).toContain("1. render");
    expect(compare(noCalls, full).status).toBe(1);
    expect(compare(full, { ...full, sessions: [] }).status).toBe(1);
  });
});

describe("traffic capture", () => {
  it("fails on a PNG with a wrong checksum and on output after the last reply", () => {
    const png = encodePng(new Uint8Array(8 * 8 * 4), 8, 8);
    png[8 + 8 + 13] ^= 0xff; // the checksum of the first chunk
    const server = join(dir, "server.mjs");
    writeFileSync(
      server,
      `import { createInterface } from "node:readline";
      createInterface({ input: process.stdin })
        .on("line", (line) => console.log(JSON.stringify({ jsonrpc: "2.0", id: JSON.parse(line).id, result: { data: "${Buffer.from(png).toString("base64")}" } })))
        .on("close", () => console.log("bye"));`,
    );
    const { status, stderr } = spawnSync(process.execPath, ["scripts/capture-mcp-traffic.mjs", join(dir, "out.json"), server], { encoding: "utf8" });
    expect(status).toBe(1);
    expect(stderr).toContain("[main] aborted: the IHDR chunk of a PNG has a wrong checksum");
    expect(stderr).toContain("[main] unexpected output after the last reply");
  });
});
