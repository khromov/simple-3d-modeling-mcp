import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Same npm version the release workflow publishes with.
const npm = ["--yes", "npm@12.2.3"];
const PACKAGE = "sketchpad-3d-model-mcp";
// npx is a .cmd shim on Windows, which execFile can only run through a shell.
const shell = process.platform === "win32";

interface PackResult {
  filename: string;
  files: Array<{ path: string }>;
}

/** npm 11 prints an array for `pack --json`; npm 12 an object keyed by package name. */
function firstResult(json: unknown): PackResult {
  return (Array.isArray(json) ? json[0] : Object.values(json as Record<string, PackResult>)[0]) as PackResult;
}

function npmJson(args: string[], cwd?: string): unknown {
  return JSON.parse(execFileSync("npx", [...npm, ...args, "--json"], {
    encoding: "utf8",
    shell,
    cwd,
  }));
}

describe("npm package manifest", () => {
  it("keeps the CLI bin in npm pack and publish dry runs", () => {
    execFileSync("npx", [...npm, "run", "build"], { shell });

    const packManifest = firstResult(npmJson(["pack", "--dry-run", "--ignore-scripts"]));
    const packDir = mkdtempSync(join(tmpdir(), "sketchpad-3d-model-pack-"));

    try {
      const packed = firstResult(npmJson([
        "pack",
        "--ignore-scripts",
        "--pack-destination",
        packDir,
      ]));
      const packageManifest = JSON.parse(execFileSync(
        "tar",
        ["-xOf", join(packDir, packed.filename), "package/package.json"],
        { encoding: "utf8" },
      ));

      // The publish dry run asks the registry, and refuses a version that is on it already: between two
      // releases that is the version in package.json. So it publishes what was packed, under a version
      // that no release has, and with a tag of its own as npm wants for such a version.
      execFileSync("tar", ["-xf", join(packDir, packed.filename), "-C", packDir]);
      const unpacked = join(packDir, "package");
      const manifestPath = join(unpacked, "package.json");
      writeFileSync(manifestPath, JSON.stringify({ ...JSON.parse(readFileSync(manifestPath, "utf8")), version: `${packageManifest.version}-dry-run.0` }, null, 2));
      const dryRun = ["publish", "--dry-run", "--ignore-scripts", "--tag", "dry-run"];
      const publish = spawnSync("npx", [...npm, ...dryRun, "--loglevel=warn"], { encoding: "utf8", shell, cwd: unpacked });
      const publishManifest = npmJson(dryRun, unpacked) as Record<string, PackResult>;

      expect(publish.status, publish.stderr).toBe(0);
      expect(publish.stderr).not.toContain("bin[sketchpad-3d-model-mcp]");
      expect(packageManifest.bin).toEqual({
        "sketchpad-3d-model-mcp": "dist/index.js",
      });
      expect(packManifest.files).toContainEqual(
        expect.objectContaining({ path: "dist/index.js" }),
      );
      // The WASM worker, OpenSCAD itself, the bundled fonts / BOSL2 the viewer page and the view for the chat must ship with the package.
      for (const path of ["dist/engine/wasm-worker.js", "assets/manifest.json", "assets/openscad/openscad.mjs", "assets/openscad/openscad.wasm", "assets/fonts/DejaVuSans.ttf", "assets/libraries/BOSL2/std.scad", "assets/libraries/BOSL2/LICENSE", "dist/viewer-ui/index.html", "dist/viewer-ui/THIRD-PARTY-LICENSES.md", "dist/inline-view/inline.html", "dist/inline-view/THIRD-PARTY-LICENSES.md"]) {
        expect(packManifest.files).toContainEqual(expect.objectContaining({ path }));
      }
      expect(packManifest.files.some((f) => /^dist\/viewer-ui\/assets\/.+\.js$/.test(f.path))).toBe(true);
      expect(packManifest.files.some((f) => f.path.startsWith("viewer/"))).toBe(false);
      expect(packManifest.files.some((f) => f.path.startsWith("tests/"))).toBe(false);
      expect(packageManifest.name).toBe(PACKAGE);
      expect(packageManifest.publishConfig).toEqual({ access: "public" });
      expect(packageManifest.repository.url).toBe("git+https://github.com/khromov/sketchpad-3d-model-mcp.git");
      expect(publishManifest[PACKAGE].files).toContainEqual(
        expect.objectContaining({ path: "dist/index.js" }),
      );
    } finally {
      rmSync(packDir, { recursive: true, force: true });
    }
  });
});
