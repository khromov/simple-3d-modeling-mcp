import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { extname, isAbsolute, join } from "node:path";
import * as fc from "fast-check";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { UserError } from "../../src/errors.js";
import { parseLog } from "../../src/engine/output.js";
import { paramArgs, paramAssignments } from "../../src/engine/params.js";
import { codeOnly, collectDependencies, mountedCode, resolveScadPath } from "../../src/engine/source.js";
import type { ParamValue } from "../../src/engine/types.js";
import { runs } from "../helpers/fuzz.js";

/** Any text, with quotes, backslashes, line breaks and the like more often than chance has them. */
const text = fc.string({ unit: fc.oneof(fc.constantFrom('"', "\\", "\n", "\r", "/", "*", "<", ">", "(", ")", " "), fc.string({ unit: "binary", minLength: 1, maxLength: 1 })) });

/** The text in a comment that does not end before it does. */
const comment = (s: string) => `/*${s.replaceAll("*/", "* /")}*/`;

let dir: string;
let main: string;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "sketchpad-fuzz-"));
  main = join(dir, "main.scad");
  for (const folder of ["sub", "sub/.ssh", ".hidden"]) mkdirSync(join(dir, folder));
  const files = {
    "main.scad": "",
    "a.stl": "solid a",
    "sub/b.scad": 'import("c.json"); import(".env"); import("../.env");',
    "sub/c.json": "{}",
    ".env": "KEY=1",
    "sub/.env": "KEY=2",
    "sub/.ssh/key.json": "{}",
    ".hidden/d.scad": "",
  };
  for (const [name, content] of Object.entries(files)) writeFileSync(join(dir, name), content);
});

afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("fuzz: files that a model asks for", () => {
  const name = fc.constantFrom("a.stl", "./a.stl", "sub/b.scad", "sub/c.json", ".env", "./.env", "sub/../.env", "sub/.ssh/key.json", "sub/./.ssh/../.env", ".hidden/d.scad", "sub//.env", "none.stl");
  const piece = fc.oneof(
    name,
    name.map((n) => `import("${n}");`),
    name.map((n) => `include <${n}>\n`),
    name.map((n) => `surface(center = true, file = "${n}");`),
    fc.constantFrom('import("', '")', 'import(layer = "', "include <", "use <", ">", '"', "\\", "//", "/*", "*/", "\n", ";", "(", ")", ", file = ", " "),
    text,
  );
  const code = fc.array(piece, { maxLength: 12 }).map((parts) => parts.join(""));

  it("never hands a hidden file to a model", async () => {
    await fc.assert(fc.property(code, fc.array(name, { maxLength: 3 }), (source, missing) => {
      let deps;
      try {
        deps = collectDependencies(source, main, missing);
      } catch (e) {
        expect(e).toBeInstanceOf(UserError);
        return;
      }
      // Not isHiddenFile(), which is what this checks.
      expect(deps.map((d) => d.path.slice(dir.length)).filter((path) => /[\\/]\./.test(path))).toEqual([]);
    }), runs());
  });

  it("finds no file in a string or a comment", async () => {
    const quoted = fc.tuple(text, name, text).map(([before, file, after]) => `${before}import("${file}");\ninclude <${file}>\n${after}`);
    await fc.assert(fc.property(quoted, (s) => {
      const inString = `${paramAssignments({ x: s })[0]};`;
      const inComment = comment(s);
      const inLines = s.split("\n").map((line) => `//${line}`).join("\n");
      for (const source of [inString, inComment, inLines]) expect(collectDependencies(source, main)).toEqual([]);
    }), runs());
  });

  it("still finds an import after any string or comment", async () => {
    await fc.assert(fc.property(text, (s) => {
      const source = `${paramAssignments({ x: s })[0]};${comment(s)}import("a.stl");`;
      expect(collectDependencies(source, main).map((d) => d.path)).toEqual([join(dir, "a.stl")]);
    }), runs());
  });

  it("blanks code without moving any of it, and leaves code as it is when all files are where it says", async () => {
    await fc.assert(fc.property(code, (source) => {
      expect(codeOnly(source)).toHaveLength(source.length);
      expect(mountedCode(source, main, [])).toBe(source);
    }), runs());
  });

  it("takes only absolute .scad paths", async () => {
    await fc.assert(fc.property(fc.oneof(text, text.map((s) => `${s}.scad`), text.map((s) => `/${s}.scad`), text.map((s) => `~/${s}.SCAD`)), (path) => {
      let resolved;
      try {
        resolved = resolveScadPath(path);
      } catch (e) {
        expect(e).toBeInstanceOf(UserError);
        return;
      }
      expect(isAbsolute(resolved)).toBe(true);
      expect(extname(resolved).toLowerCase()).toBe(".scad");
    }), runs());
  });
});

describe("fuzz: parameters", () => {
  it("writes any value as one literal that reads back as the same value", async () => {
    const scalar = fc.oneof(text, fc.boolean(), fc.double({ noNaN: true, noDefaultInfinity: true }).map((n) => n + 0));
    const value: fc.Arbitrary<ParamValue> = fc.oneof(scalar, fc.array(scalar) as fc.Arbitrary<ParamValue>);
    await fc.assert(fc.property(value, (v) => {
      const [assignment] = paramAssignments({ x: v });
      expect(assignment.startsWith("x=")).toBe(true);
      expect(assignment).not.toMatch(/[\n\r]/);
      expect(JSON.parse(assignment.slice(2))).toEqual(v);
    }), runs());
  });

  it("lets no name through that is more than an identifier", async () => {
    await fc.assert(fc.property(fc.oneof(text, text.map((s) => `x${s}`), text.map((s) => `$fn${s}`)), (name) => {
      let args;
      try {
        args = paramArgs(Object.fromEntries([[name, 1]]));
      } catch (e) {
        expect(e).toBeInstanceOf(UserError);
        return;
      }
      expect(args).toEqual(["-D", `${name}=1`]);
      expect(name).toMatch(/^[\w$]+$/);
      expect(name).not.toContain("\n");
    }), runs());
  });
});

describe("fuzz: OpenSCAD's output", () => {
  it("reports every error and warning, whatever is echoed around it", async () => {
    const line = fc.oneof(
      fc.string().map((s) => `ECHO: "${s}`),
      fc.nat().map((n) => `ERROR: problem ${n}`),
      fc.nat().map((n) => `WARNING: remark ${n}`),
      fc.constantFrom("", "Geometries in cache: 1", "Status: ok", "Current top level object is empty.", 'end"', '"'),
      fc.string(),
    );
    await fc.assert(fc.property(fc.array(line), fc.boolean(), (lines, succeeded) => {
      const log = parseLog(lines, succeeded);
      for (const l of lines) {
        if (l.startsWith("ERROR: problem")) expect(log.errors).toContain(l);
        if (l.startsWith("WARNING: remark")) expect(log.warnings).toContain(l);
      }
      expect(log.echo.length).toBe(lines.filter((l) => /^\s*ECHO:/.test(l)).length);
    }), runs());
  });
});
