import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { bundledLibraryDocs, LibraryDocs, parseDocFile } from "../src/library-docs.js";
import { LIBRARIES_DIR } from "../src/paths.js";

const PEGS = `//////////////////////////////////////////////////////////////////////
// LibFile: pegs.scad
//   Pegs of all kinds.
// Includes:
//   include <BOSL2/std.scad>
//   include <BOSL2/pegs.scad>
// FileSummary: Pegs and holes.
//////////////////////////////////////////////////////////////////////

// Section: Pegs

// Section: Choosing a Fit
//   A tight fit needs 0.1 mm.
// Figure(3D,Med): Three fits
//   peg(1);

// Module: peg()
// Aliases: pin(), dowel()
// Synopsis: Makes a round peg.
// SynTags: Geom
// Topics: Joints
// See Also: {{hole()}}
// Usage: As a module
//   peg(l, [d=]) [ATTACHMENTS];
// Description:
//   Makes a peg.  See [Choosing a Fit](pegs.scad#section-choosing-a-fit).
//   .
//   It stands on its end.
// Figure(2D): A peg
//   projection() peg(3);
// Continues:
//   It can also lie down.
// Arguments:
//   l = Length.
//   ---
//   d = Diameter.  Default: 5
// Example(3D,Med): A short one
//   peg(3);
// Example:
//   echo(a[0](b.scad));
module peg(l, d=5) {} // Module: not_a_doc()

// Constant: PEG
// Synopsis: The usual length.
PEG = 10;
`;

describe("BOSL2's doc comments", () => {
  const docs = new LibraryDocs([parseDocFile("pegs.scad", PEGS.replaceAll("\n", "\r\n"))]);

  it("shows an entry with what it needs, without pictures and links", () => {
    expect(docs.lookup("peg()")).toBe(`peg() — Module in BOSL2/pegs.scad, also called pin, dowel
Makes a round peg.
  include <BOSL2/std.scad>
  include <BOSL2/pegs.scad>

Topics: Joints

See Also: hole()

Usage: As a module
  peg(l, [d=]) [ATTACHMENTS];

Description:
  Makes a peg.  See Choosing a Fit.

  It stands on its end.

  It can also lie down.

Arguments:
  l = Length.
  --- pass the ones below by name (name=value) ---
  d = Diameter.  Default: 5

Example: A short one
  peg(3);

Example:
  echo(a[0](b.scad));`);
  });

  it("reads on after a line with a slash too many or a heading without a space", () => {
    const file = parseDocFile("clips.scad", `// Module: clip()
// Synopsis: Makes a clip.
// Description:
//   Holds a
///   thin plate
//   in place.
// Example: One
//   clip();
// Example(3D,VPT=[1,2]):Two
//   clip(2);
/// Not documentation.
//   Nor is this.
module clip() {}
/// Internal Module: _clip()
///   Not documentation either.
`);
    expect(new LibraryDocs([file]).lookup("clip")).toBe(`clip() — Module in BOSL2/clips.scad
Makes a clip.
  include <BOSL2/std.scad>

Description:
  Holds a
  thin plate
  in place.

Example: One
  clip();

Example: Two
  clip(2);`);
  });

  it("finds entries by alias, and tells names apart by their case", () => {
    expect(docs.lookup("dowel")).toMatch(/^peg\(\) — Module/);
    expect(docs.lookup("peg(l=20, d=3)")).toMatch(/^peg\(\) — Module/);
    expect(docs.lookup("PEG")).toMatch(/^PEG — Constant/);
    expect(docs.lookup("PEG")).not.toContain("Module");
    // Written like neither: both.
    expect(docs.lookup("Peg")).toMatch(/^peg\(\) — Module[^]*\n----\n\nPEG — Constant/);
  });

  it("explains the terms that entries refer to, but lists no empty sections", () => {
    expect(docs.lookup("choosing a fit")).toContain("A tight fit needs 0.1 mm.");
    expect(docs.entries.map((e) => e.name)).toEqual(["Choosing a Fit", "peg", "PEG"]);
  });

  it("lists files and what is in them", () => {
    expect(docs.lookup("include <BOSL2/pegs.scad>")).toBe(
      'BOSL2/pegs.scad: Pegs and holes.\n\n  include <BOSL2/std.scad>\n  include <BOSL2/pegs.scad>\n\n- "Choosing a Fit" (explanation)\n- peg() — Makes a round peg.\n- PEG — The usual length.',
    );
    for (const query of ["BOSL2", "std.scad"]) expect(docs.lookup(query)).toMatch(/^Files of BOSL2[^]*- pegs\.scad: Pegs and holes\./);
  });
});

describe("the bundled BOSL2", () => {
  const docs = bundledLibraryDocs();
  /** The names a search lists, in its order. */
  const search = (query: string) => [...docs.lookup(query).matchAll(/^- (\w+)\(\)/gm)].map((m) => m[1]);

  it("documents its modules, with include lines that exist", () => {
    // A new version that writes its comments in another way must not leave the tool empty.
    expect(docs.entries.length).toBeGreaterThan(1000);
    expect(docs.entries.filter((e) => e.kind.includes("Module") && !e.synopsis).length).toBeLessThan(5); // metric_bolt() has none
    for (const line of new Set(docs.entries.flatMap((e) => e.file.includes))) {
      expect(existsSync(join(LIBRARIES_DIR, /^include <(.+)>$/.exec(line)![1])), line).toBe(true);
    }
  });

  it("gives usage, arguments and include lines", () => {
    const rod = docs.lookup("threaded_rod");
    expect(rod).toContain("include <BOSL2/threading.scad>");
    expect(rod).toMatch(/Usage:\n {2}threaded_rod\(d, l\|length, pitch/);
    expect(rod).toMatch(/\n {2}pitch = Length between threads\./);
    expect(docs.lookup("cuboid")).toContain("See Specifying Edges.");
    expect(docs.lookup("Specifying Edges")).toContain('The string `"Z"`');
    expect(docs.lookup("contour")).toMatch(/\nArguments:\n[^]*\nExample/);
    expect(docs.lookup("up")).toMatch(/^up\(\) /);
    expect(docs.lookup("UP")).toMatch(/^TOP — Constant/);
  });

  it("keeps every answer small unless all examples are asked for", () => {
    const longest = Math.max(...docs.entries.map((e) => docs.lookup(e.name).length));
    expect(longest).toBeLessThan(25_000);
    expect(docs.lookup("cuboid")).toMatch(/\(\d+ more examples: call again with examples: true\.\)$/);
    const all = docs.lookup("cuboid", { examples: true });
    expect(all).not.toContain("more example");
    expect(all.length).toBeGreaterThan(docs.lookup("cuboid").length);
  });

  it("searches names, summaries and text, best first", () => {
    expect(search("worm gears").slice(0, 2)).toContain("worm_gear");
    expect(search("living hinge")[0]).toBe("living_hinge_mask");
    expect(search("snap fit")).toEqual(expect.arrayContaining(["rabbit_clip", "snap_pin"]));
    // The words of the question are not what is looked for: "how" is not "show_anchors".
    expect(search("how do I make a worm gear")).toEqual(search("worm gear"));
    // Only knuckle_hinge() has both words outside of its examples, but it is not what is looked for.
    expect(search("M3 screw")).toEqual(expect.arrayContaining(["knuckle_hinge", "screw", "screw_hole"]));
    expect(search("press fit")).toContain("rabbit_clip");
    expect(search("screw boss")).toContain("screw_hole");
    expect(docs.lookup("boss")).not.toContain("bosl_version"); // the "s" is not a plural
    expect(docs.lookup("gear")).toMatch(/\(\d+ more\. Add a word to narrow it down\.\)/);
    expect(docs.lookup("xyzzy")).toContain('Nothing in BOSL2 matches "xyzzy"');
  });
});
