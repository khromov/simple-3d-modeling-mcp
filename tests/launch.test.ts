import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { launch } from "../src/launch.js";

describe("launch", () => {
  const dir = mkdtempSync(join(tmpdir(), "s3d-launch-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const run = (script: string, os: NodeJS.Platform) => launch(process.execPath, ["-e", script], os);

  it("does not wait for a slicer to be closed, and leaves it running however much it logs", async () => {
    const done = join(dir, "done");
    // 2 MB of output, then a last sign of life after launch() has answered.
    const slicer = join(dir, "slicer.cjs");
    writeFileSync(slicer, 'process.stderr.write("x".repeat(2e6)); setTimeout(() => require("node:fs").writeFileSync(__dirname + "/done", ""), 2500);');
    await launch(process.execPath, [slicer], "linux");
    expect(existsSync(done)).toBe(false);
    await expect.poll(() => existsSync(done), { timeout: 10_000 }).toBe(true);
  });

  it("says when a program is missing or stops with an error", async () => {
    await expect(launch(join(dir, "no-such-slicer"), [], "linux")).rejects.toThrow(/ENOENT|not found/);
    for (const os of ["linux", "darwin", "win32"] as const) await expect(run("process.exit(3)", os)).rejects.toThrow(/exit code 3/);
  });

  it("goes by the exit code of a launcher, however long it takes", async () => {
    await expect(run("setTimeout(() => process.exit(1), 1500)", "darwin")).rejects.toThrow(/exit code 1/);
    await expect(run("process.exit(0)", "darwin")).resolves.toBeUndefined();
  });
});
