import { inflateRawSync } from "node:zlib";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { Mesh } from "../../src/geometry/mesh.js";
import { weldVertices } from "../../src/geometry/mesh.js";
import { isBinaryStl, parseOff, parseStl } from "../../src/geometry/parse.js";
import { write3mf, writeBinaryStl, writeOff } from "../../src/geometry/writers.js";
import { decodePng, encodePng } from "../../src/rendering/png.js";
import { encodeViewerMesh } from "../../src/viewer/viewer-server.js";
import { highlightLines, tokenize } from "../../viewer/src/lib/highlight.js";
import { decodeViewerMesh } from "../../viewer/src/lib/mesh.js";
import { runs } from "../helpers/fuzz.js";

const encoder = new TextEncoder();

/** A mesh of up to 20 vertices and 20 triangles, in millimetres. */
const mesh = (colored: fc.Arbitrary<boolean>): fc.Arbitrary<Mesh> =>
  fc.tuple(fc.integer({ min: 1, max: 20 }), fc.integer({ min: 1, max: 20 }), colored).chain(([vertices, triangles, withColors]) =>
    fc.record({
      positions: fc.float32Array({ minLength: vertices * 3, maxLength: vertices * 3, min: -10_000, max: 10_000, noNaN: true }),
      indices: fc.uint32Array({ minLength: triangles * 3, maxLength: triangles * 3, max: vertices - 1 }),
      colors: withColors ? fc.uint8Array({ minLength: triangles * 4, maxLength: triangles * 4 }) : fc.constant(undefined),
    }),
  );
const anyMesh = mesh(fc.boolean());

/** The corners of all triangles, one after the other. */
const corners = (m: Mesh): number[] => Array.from(m.indices).flatMap((v) => Array.from(m.positions.subarray(v * 3, v * 3 + 3)));

describe("fuzz: mesh files", () => {
  it("reads back the binary STL that it wrote", async () => {
    await fc.assert(fc.property(anyMesh, (m) => {
      const stl = writeBinaryStl(m);
      expect(isBinaryStl(stl)).toBe(true);
      expect(corners(parseStl(stl))).toEqual(corners(m));
    }), runs());
  });

  it("reads back the OFF that it wrote, to a millionth of a millimetre", async () => {
    await fc.assert(fc.property(anyMesh, (m) => {
      const back = parseOff(writeOff(m));
      expect(back.indices).toEqual(m.indices);
      expect(back.colors).toEqual(m.colors);
      expect(back.positions).toHaveLength(m.positions.length);
      back.positions.forEach((v, i) => expect(Math.abs(v - m.positions[i])).toBeLessThanOrEqual(1e-6 + Math.abs(v) * 2 ** -23));
    }), runs());
  });

  it("makes a whole mesh of any STL, or of nothing", async () => {
    const ascii = fc.array(fc.oneof(fc.constantFrom("solid", "facet", "outer loop", "vertex 1 2 3", "vertex", "vertex a b c", "endloop", "endsolid"), fc.string()));
    const input = fc.oneof(fc.uint8Array({ maxLength: 400 }), ascii.map((lines) => encoder.encode(lines.join("\n"))));
    await fc.assert(fc.property(input, (bytes) => {
      const m = parseStl(bytes);
      expect(m.indices.length % 3).toBe(0);
      expect(m.positions).toHaveLength(m.indices.length * 3);
    }), runs());
  });

  it("makes a whole mesh of any OFF, or says what is wrong with it", async () => {
    const number = fc.oneof(fc.integer({ min: -2, max: 5 }).map(String), fc.constantFrom("0.5", "1e3", "nan", "-", "#", "999999999999"));
    const face = fc.array(fc.integer({ min: 0, max: 4 }), { minLength: 3, maxLength: 5 }).map((v) => `${v.length} ${v.join(" ")}`);
    const lines = fc.array(fc.oneof(face, fc.array(number, { maxLength: 8 }).map((n) => n.join(" "))), { maxLength: 12 });
    await fc.assert(fc.property(fc.constantFrom("OFF\n", "OFF ", "COFF\n", "OFF\n3 1 0\n0 0 0\n1 0 0\n0 1 0\n"), lines, (header, rest) => {
      let m: Mesh;
      try {
        m = parseOff(encoder.encode(header + rest.join("\n")));
      } catch (e) {
        expect((e as Error).message).toMatch(/OFF/);
        return;
      }
      expect(m.indices.length % 3).toBe(0);
      for (const v of m.indices) expect(v).toBeLessThan(m.positions.length / 3);
      if (m.colors) expect(m.colors).toHaveLength((m.indices.length / 3) * 4);
    }), runs());
  });

  it("welds vertices without moving a corner", async () => {
    await fc.assert(fc.property(anyMesh, (m) => {
      const welded = weldVertices(m);
      expect(corners(welded)).toEqual(corners(m));
      const bits = new Uint32Array(welded.positions.buffer);
      const keys = Array.from({ length: bits.length / 3 }, (_, v) => bits.subarray(v * 3, v * 3 + 3).join());
      expect(new Set(keys).size).toBe(keys.length);
    }), runs());
  });

  it("writes a 3MF that any title leaves well-formed", async () => {
    const title = fc.string({ unit: fc.oneof(fc.constantFrom("<", ">", "&", '"', "'", "]]>", "\0"), fc.string({ unit: "binary", minLength: 1, maxLength: 1 })), minLength: 1 });
    await fc.assert(fc.property(anyMesh, title, (m, t) => {
      const zip = Buffer.from(write3mf(m, { title: t }));
      // The model is the last entry: find it through the central directory.
      const directory = zip.readUInt32LE(zip.length - 6);
      let entry = directory;
      for (let i = 0; i < 2; i++) entry += 46 + zip.readUInt16LE(entry + 28);
      const start = zip.readUInt32LE(entry + 42);
      const data = start + 30 + zip.readUInt16LE(start + 26);
      const xml = inflateRawSync(zip.subarray(data, directory)).toString("utf8");
      expect(xml).not.toMatch(/[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]/);
      const written = /<metadata name="Title">([^<]*)<\/metadata>/.exec(xml)?.[1];
      const names: Record<string, string> = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" };
      expect(written).toMatch(/^([^<>&"']|&(lt|gt|amp|quot|apos);)+$|^$/);
      expect(written?.replace(/&(\w+);/g, (_, n: string) => names[n])).toBe(t.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]/g, ""));
      expect(xml.match(/<triangle /g)).toHaveLength(m.indices.length / 3);
    }), runs());
  });
});

describe("fuzz: pictures and the viewer", () => {
  it("reads back the PNG that it wrote", async () => {
    const picture = fc.tuple(fc.integer({ min: 1, max: 12 }), fc.integer({ min: 1, max: 12 })).chain(([width, height]) =>
      fc.record({ width: fc.constant(width), height: fc.constant(height), rgba: fc.uint8Array({ minLength: width * height * 4, maxLength: width * height * 4 }) }),
    );
    await fc.assert(fc.property(picture, ({ width, height, rgba }) => {
      expect(decodePng(encodePng(rgba, width, height))).toEqual({ width, height, rgba: rgba.map((v, i) => (i % 4 === 3 ? 255 : v)) });
    }), runs());
  });

  it("sends the page every corner of a mesh", async () => {
    await fc.assert(fc.property(anyMesh, (m) => {
      const sent = encodeViewerMesh({ mesh: m });
      const got = decodeViewerMesh(new Uint8Array(sent).buffer);
      expect(got.triangles).toBe(m.indices.length / 3);
      expect(Array.from(got.positions)).toEqual(corners(m));
    }), runs());
  });

  it("shows all of the code, whatever is in it", async () => {
    const code = fc.array(fc.oneof(fc.constantFrom("include <", "use", "module ", '"', "\\", "//", "/*", "*/", "\n", "\r\n", "\r", "$fn", "1e5", ".5", "cube", "<", ">"), fc.string({ unit: "binary" }))).map((parts) => parts.join(""));
    await fc.assert(fc.property(code, (source) => {
      expect(tokenize(source).map((t) => t.text).join("")).toBe(source);
      const lines = highlightLines(source).map((line) => line.map((t) => t.text).join("")).join("\n");
      expect(lines).toBe(source.replace(/\r\n?/g, "\n").replace(/\n$/, ""));
    }), runs());
  });
});
