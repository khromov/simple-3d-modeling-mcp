import { mkdirSync, mkdtempSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, posix } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { UserError } from "../../src/errors.js";
import { formatLog, parseLog, rewritePaths } from "../../src/engine/output.js";
import { paramArgs, stableParams } from "../../src/engine/params.js";
import { codeOnly, collectDependencies, isHiddenFile, mountedCode, prepareSource, resolveScadPath } from "../../src/engine/source.js";
import { toVfsPath } from "../../src/engine/vfs.js";

describe("parseLog", () => {
  it("classifies errors, warnings, echo and drops noise", () => {
    const log = parseLog([
      "Could not initialize localization (application path is '/').",
      "ECHO: \"width\", 42",
      "WARNING: Ignoring unknown variable \"w\" in file input.scad, line 1",
      "ERROR: Assertion '(1 == 2)' failed in file input.scad, line 2",
      "TRACE: called by 'assert' in file input.scad, line 2",
      "Current top level object is empty.",
      "Geometries in cache: 1",
      "   Status:     NoError",
      "Top level object is a 3D object (manifold):",
      "",
    ]);
    expect(log.echo).toEqual(['"width", 42']);
    expect(log.warnings).toHaveLength(1);
    expect(log.errors).toEqual([
      "ERROR: Assertion '(1 == 2)' failed in file input.scad, line 2",
      "TRACE: called by 'assert' in file input.scad, line 2",
      "Current top level object is empty.",
    ]);
  });

  it("keeps echoed strings that span several lines together", () => {
    const log = parseLog([
      'ECHO: "first',
      "",
      '  second", 5',
      'ECHO: "say \\"hi',
      'there\\""',
      "WARNING: after the echo",
    ]);
    expect(log.echo).toEqual(['"first\n\n  second", 5', '"say \\"hi\nthere\\""']);
    expect(log.warnings).toEqual(["WARNING: after the echo"]);
    // A line of the string may start like one of OpenSCAD's own about the finished object.
    const report = ['ECHO: "Report', "Vertices: 8", 'Status: ok"', "Geometries in cache: 1", "Top level object is a 3D object (manifold):", "   Status:     NoError"];
    expect(parseLog(report, true)).toEqual({ errors: [], warnings: [], echo: ['"Report\nVertices: 8\nStatus: ok"'] });
  });

  it("never lets an unclosed echo string swallow the next log entry", () => {
    const log = parseLog(['ECHO: "unterminated', "ERROR: Assertion failed in file input.scad, line 3", "ECHO: 2"]);
    expect(log.echo).toEqual(['"unterminated', "2"]);
    expect(log.errors).toEqual(["ERROR: Assertion failed in file input.scad, line 3"]);
  });

  it("ends an echo at what OpenSCAD prints itself, whatever quotes its string has", () => {
    // OpenSCAD prints a string as it is: echo("5\" wide"), echo("C:\\") and echo(x = "q\"q") give these.
    const stats = ["Geometries in cache: 1", "Total rendering time: 0:00:00.002", "Top level object is a 3D object (PolySet):", "   Convex:       yes", "   Facets:         6"];
    for (const echo of ['"5" wide"', '"C:\\"', 'x = "q"q"']) {
      expect(parseLog([`ECHO: ${echo}`, ...stats], true), echo).toEqual({ errors: [], warnings: [], echo: [echo] });
    }
    expect(parseLog(['ECHO: "5" wide"', "Current top level object is empty."])).toEqual({ errors: ["Current top level object is empty."], warnings: [], echo: ['"5" wide"'] });
  });

  it("keeps the later lines of an echoed string whose first line has a quote in it", () => {
    const log = parseLog(['ECHO: "5" wide', 'and 3" high"', "Geometries in cache: 1", "not part of any echo"], true);
    expect(log.echo).toEqual(['"5" wide\nand 3" high"']);
  });

  it("keeps a line of a string that reads like one of OpenSCAD's own", () => {
    // echo("Steps:\nRendering finished parts first\nthen the lid") and a string that quotes OpenSCAD's complaint.
    const stats = ["Geometries in cache: 1", "Total rendering time: 0:00:00.002"];
    expect(parseLog(['ECHO: "Steps:', "Rendering finished parts first", 'then the lid"', ...stats], true)).toEqual({
      errors: [], warnings: [], echo: ['"Steps:\nRendering finished parts first\nthen the lid"'],
    });
    expect(parseLog(['ECHO: "Checklist:', "Current top level object is empty.", 'end"', ...stats], true)).toEqual({
      errors: [], warnings: [], echo: ['"Checklist:\nCurrent top level object is empty.\nend"'],
    });
    // A string with a quote in its first line, then an empty line: echo("5\" wide\n\nthird line").
    expect(parseLog(['ECHO: "5" wide', "", 'third line"', ...stats], true).echo).toEqual(['"5" wide\n\nthird line"']);
    expect(parseLog(['ECHO: "done"', "", ...stats], true).echo).toEqual(['"done"']);
  });

  it("treats parser errors and the 2D/3D mismatch as errors", () => {
    const log = parseLog(["ERROR: Parser error: syntax error in file x.scad, line 1", "Current top level object is not a 3D object."]);
    expect(log.errors).toHaveLength(2);
  });

  it("takes a mention of an error for a warning when OpenSCAD finished, but never an ERROR: line", () => {
    // What a minkowski() prints whose fast path fails.
    const lines = ["CGAL error: assertion violation!", "WARNING: [manifold] Minkowski failed with error, falling back to Nef operation: CGAL ERROR: assertion violation!"];
    expect(parseLog(lines, true)).toEqual({ errors: [], warnings: lines, echo: [] });
    expect(parseLog(lines).errors).toEqual([lines[0]]);
    // A failed assert() exits with 0 and writes what came before it.
    for (const line of ["ERROR: Assertion 'false' failed", "EXPORT-ERROR: Can't write", "Current top level object is empty."]) expect(parseLog([line], true).errors).toEqual([line]);
  });

  it("drops the line that only repeats a parser error, with and without the ERROR prefix", () => {
    const parser = "ERROR: Parser error: syntax error in file input.scad, line 1";
    for (const repeat of ["ERROR: Can't parse file 'input.scad'!", "Can't parse file 'input.scad'!"]) {
      expect(parseLog([parser, repeat]).errors).toEqual([parser]);
    }
  });

  it("formats and rewrites", () => {
    const log = rewritePaths({ errors: ["in /work/input.scad, line 1"], warnings: [], echo: ["1"] }, [["/work/input.scad", "input.scad"]]);
    expect(log.errors[0]).toBe("in input.scad, line 1");
    expect(formatLog(log)).toBe("Errors:\nin input.scad, line 1\n\nECHO output:\n1");
  });
});

describe("paramArgs", () => {
  it("formats numbers, booleans, strings and nested lists", () => {
    expect(paramArgs({ w: 40, on: true, label: 'say "hi"\\', size: [1, 2, [3, 4]] })).toEqual([
      "-D", "w=40",
      "-D", "on=true",
      "-D", 'label="say \\"hi\\"\\\\"',
      "-D", "size=[1,2,[3,4]]",
    ]);
  });

  it("rejects names that are not identifiers and non-finite numbers", () => {
    expect(() => paramArgs({ "x=1;cube(9)": 1 })).toThrow(/Invalid parameter name/);
    expect(() => paramArgs({ x: Infinity })).toThrow(/finite/);
    // Bad params are the caller's mistake: the tools show UserError messages as-is.
    expect(() => paramArgs({ "bad-name": 1 })).toThrow(UserError);
    expect(() => paramArgs({ x: NaN })).toThrow(UserError);
    expect(paramArgs({ $fn: 64 })).toEqual(["-D", "$fn=64"]);
  });

  it("writes backspace and form feed as escapes that OpenSCAD knows", () => {
    // JSON's \b and \f are not escapes in OpenSCAD: it drops the backslash and keeps the letter.
    expect(paramArgs({ s: "a\bb\fc", path: "C:\\bin\\fonts" })).toEqual(["-D", 's="a\\u0008b\\u000cc"', "-D", 'path="C:\\\\bin\\\\fonts"']);
  });

  it("serialises params deterministically", () => {
    expect(stableParams({ b: 1, a: 2 })).toBe(stableParams({ a: 2, b: 1 }));
    expect(stableParams({})).toBe(stableParams(undefined)); // no overrides either way
  });
});

describe("prepareSource", () => {
  const dir = mkdtempSync(join(tmpdir(), "s3d-src-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("requires exactly one of code or file", () => {
    expect(() => prepareSource({})).toThrow(/Provide OpenSCAD source/);
    expect(() => prepareSource({ code: "cube(1);", file: "/x.scad" })).toThrow(/not both/);
  });

  it("validates file paths", () => {
    expect(() => resolveScadPath("relative.scad")).toThrow(/absolute/);
    expect(() => resolveScadPath("/etc/hosts")).toThrow(/not a .scad/);
    expect(() => prepareSource({ file: join(dir, "missing.scad") })).toThrow(/not found/);
    mkdirSync(join(dir, "folder.scad"));
    expect(() => prepareSource({ file: join(dir, "folder.scad") })).toThrow(UserError);
    expect(() => prepareSource({ file: join(dir, "folder.scad") })).toThrow(/is a folder/);
  });

  it("collects include/use/import dependencies recursively and hashes their contents", () => {
    mkdirSync(join(dir, "parts", "sub"), { recursive: true });
    writeFileSync(join(dir, "main.scad"), 'include <parts/a.scad>\nuse <BOSL2/std.scad>\nimport("mesh.stl");\nsurface(file = "h.dat");\n');
    writeFileSync(join(dir, "parts", "a.scad"), "use <sub/b.scad>\n");
    writeFileSync(join(dir, "parts", "sub", "b.scad"), "module b() cube(1);\n");
    writeFileSync(join(dir, "mesh.stl"), "solid x\nendsolid x\n");
    writeFileSync(join(dir, "h.dat"), "1 2\n3 4\n");

    const src = prepareSource({ file: join(dir, "main.scad") });
    expect(src.path).toBe(join(dir, "main.scad"));
    expect(src.deps.map((d) => d.path).sort()).toEqual(
      [join(dir, "parts", "a.scad"), join(dir, "parts", "sub", "b.scad"), join(dir, "mesh.stl"), join(dir, "h.dat")].sort(),
    );

    const before = src.hash;
    writeFileSync(join(dir, "parts", "sub", "b.scad"), "module b() cube(2);\n");
    expect(prepareSource({ file: join(dir, "main.scad") }).hash).not.toBe(before);
  });

  it("finds files that a call names after other arguments, next to the file that calls", () => {
    mkdirSync(join(dir, "names", "lib"), { recursive: true });
    for (const name of ["a.stl", "b.stl", "c.stl", "lib/b.stl"]) writeFileSync(join(dir, "names", name), name);
    writeFileSync(join(dir, "names", "lib", "lib.scad"), 'module b() import("b.stl");\nmodule c() import(convexity = 2, file = "c.stl");\n');
    const main = join(dir, "names", "main.scad");
    writeFileSync(main, 'use <lib/lib.scad>\nimport(convexity = 3, file = "a.stl");\n');
    const found = (missing?: string[]) => prepareSource({ file: main }, missing).deps.map((d) => d.mount.slice(posix.dirname(toVfsPath(main)).length + 1)).sort();
    // c.stl is next to the main file only, where OpenSCAD does not look for what lib.scad imports.
    expect(found()).toEqual(["a.stl", "lib/b.stl", "lib/lib.scad"]);
    // Where OpenSCAD looked for a name that only it knows: found there, or not at all.
    const at = (name: string) => toVfsPath(join(dir, "names", name));
    expect(found([at("b.stl"), at("no.stl")])).toEqual(["a.stl", "b.stl", "lib/b.stl", "lib/lib.scad"]);
    expect(found([at("lib/c.stl")])).toEqual(found());
  });

  it("takes the file of a call, not another argument that is a string", () => {
    mkdirSync(join(dir, "args"), { recursive: true });
    for (const name of ["plate", "mesh.stl"]) writeFileSync(join(dir, "args", name), name);
    const main = join(dir, "args", "main.scad");
    const deps = (code: string) => {
      writeFileSync(main, code);
      return prepareSource({ file: main }).deps.map((d) => d.path);
    };
    expect(deps('import(layer = "plate", file = "mesh.stl");\n')).toEqual([]); // found when OpenSCAD asks for it
    expect(deps('import(file = "mesh.stl", layer = "plate");\n')).toEqual([join(dir, "args", "mesh.stl")]);
    expect(deps('import( /* the part */ "mesh.stl", convexity = 2);\n')).toEqual([join(dir, "args", "mesh.stl")]);
  });

  it("leaves files alone that the code only mentions", () => {
    writeFileSync(join(dir, "big.stl"), "");
    truncateSync(join(dir, "big.stl"), 65 * 1024 * 1024);
    writeFileSync(join(dir, "mentions.scad"), '// fits around "big.stl"\necho("big.stl");\nf = "big.stl";\ncube(1);\n');
    expect(prepareSource({ file: join(dir, "mentions.scad") }).deps).toEqual([]);
    // Code that is commented out, or that a string quotes, is not code.
    for (const code of [
      '// import("big.stl");\ncube(1);\n',
      '/* include <big.stl>\n   import("big.stl"); */\ncube(1);\n',
      'echo("include <big.stl>");\nx = "say \\"import(\\"big.stl\\")";\ncube(1); // surface("big.stl")\n',
    ]) {
      writeFileSync(join(dir, "mentions.scad"), code);
      expect(prepareSource({ file: join(dir, "mentions.scad") }).deps, code).toEqual([]);
    }
    writeFileSync(join(dir, "mentions.scad"), 'import("big.stl");\n');
    expect(() => prepareSource({ file: join(dir, "mentions.scad") })).toThrow(/too large/);
  });

  it("refuses hidden files, and files in hidden folders", () => {
    const root = join(dir, "hide");
    mkdirSync(join(root, "project", ".git"), { recursive: true });
    mkdirSync(join(root, ".keys"), { recursive: true });
    writeFileSync(join(root, ".keys", "token.json"), '{"token": "secret"}');
    writeFileSync(join(root, "project", ".env"), "KEY = 1;\n");
    writeFileSync(join(root, "project", ".git", "config.scad"), "x = 1;\n");
    writeFileSync(join(root, "project", "part.stl"), "solid x\nendsolid x\n");
    const main = join(root, "project", "main.scad");
    const deps = (code: string, missing?: string[]) => {
      writeFileSync(main, code);
      return prepareSource({ file: main }, missing).deps.map((d) => d.path);
    };
    const token = join(root, ".keys", "token.json").replaceAll("\\", "/");
    expect(deps('import("part.stl");\n')).toEqual([join(root, "project", "part.stl")]);
    for (const code of ['d = import("../.keys/token.json");\n', `d = import("${token}");\n`, "include <.env>\n", "use <.git/config.scad>\n"]) {
      expect(() => deps(code), code).toThrow(UserError);
      expect(() => deps(code), code).toThrow(/is a hidden file/);
    }
    // A name that only OpenSCAD knows: refused when it asks for the file, by the path where it looked.
    expect(() => deps("f = \".env\"; d = import(f);\n", [toVfsPath(join(root, "project", ".env"))])).toThrow(/is a hidden file/);
    // Inline code has no folder of its own, so no folder on the whole way may be hidden.
    expect(() => prepareSource({ code: `d = import("${token}");` })).toThrow(/is a hidden file.*render its \.scad file with `file`/);
    // A hidden file that is not there is for OpenSCAD to report.
    expect(deps('import(".missing.stl");\n')).toEqual([]);

    // A project that is itself in a hidden folder works: the way starts at the main file's folder.
    mkdirSync(join(root, ".work", "models"), { recursive: true });
    writeFileSync(join(root, ".work", "lib.scad"), "y = 1;\n");
    writeFileSync(join(root, ".work", "models", "a.scad"), "x = 1;\n");
    writeFileSync(join(root, ".work", "models", "main.scad"), "include <a.scad>\ninclude <../lib.scad>\n");
    expect(prepareSource({ file: join(root, ".work", "models", "main.scad") }).deps.map((d) => d.path)).toEqual([
      join(root, ".work", "models", "a.scad"),
      join(root, ".work", "lib.scad"),
    ]);
    expect(isHiddenFile("C:\\Users\\me\\.ssh\\key.json", undefined)).toBe(true);
    expect(isHiddenFile("/home/me/parts/./a/../b.stl", undefined)).toBe(false);
  });

  it("reads what include names as a path: no comment or string starts in it", () => {
    mkdirSync(join(dir, "odd", "lib"), { recursive: true });
    writeFileSync(join(dir, "odd", "lib", "a.scad"), "x = 1;\n");
    writeFileSync(join(dir, "odd", "main.scad"), "use\n  <lib//a.scad> // the lib\n");
    expect(prepareSource({ file: join(dir, "odd", "main.scad") }).deps.map((d) => d.path)).toEqual([join(dir, "odd", "lib", "a.scad")]);
    // What is left of code, with every character where it was: a string keeps its quotes, an open one gets its last.
    const left = codeOnly('include <my "lib"//a.scad> // the "lib"\nx = "a\\"b"; /* "c"\n */ y = "open');
    const gap = (n: number) => " ".repeat(n);
    expect(left).toBe(`include <my "lib"//a.scad>${gap(13)}\nx = "${gap(4)}";${gap(7)}\n${gap(4)}y = "${gap(3)}"`);
  });

  it("points only real includes at the mounted file", () => {
    // Like C:\ on Windows, ~ is a path that only this computer understands. Nothing is read here.
    const lib = join(homedir(), "elsewhere", "lib.scad");
    const deps = [{ path: lib, mount: toVfsPath(lib), data: new Uint8Array() }];
    const code = (real: string) => `// include <~/elsewhere/lib.scad>\necho("use <~/elsewhere/lib.scad>"); /* use <~/elsewhere/lib.scad> */\ninclude <${real}>\nuse <${real}>\n`;
    expect(mountedCode(code("~/elsewhere/lib.scad"), undefined, deps)).toBe(code(toVfsPath(lib)));
  });
});

describe("toVfsPath", () => {
  it("keeps POSIX paths and maps Windows drives", () => {
    expect(toVfsPath("/home/u/a.scad", "linux")).toBe("/home/u/a.scad");
    expect(toVfsPath("C:\\Users\\u\\a.scad", "win32")).toBe("/C/Users/u/a.scad");
  });
});
