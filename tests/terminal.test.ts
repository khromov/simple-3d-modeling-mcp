import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { PACKAGE_ROOT, PACKAGE_VERSION } from "../src/paths.js";
import { SETUP_URL, setupHelp, startedByHand } from "../src/terminal.js";

describe("starting the server in a terminal", () => {
  it("is told apart from an MCP client, which has a pipe on at least one side", () => {
    const terminal = { isTTY: true };
    const pipe = {};
    expect(startedByHand(terminal, terminal)).toBe(true);
    expect(startedByHand(pipe, pipe)).toBe(false);
    expect(startedByHand(pipe, terminal)).toBe(false);
    expect(startedByHand(terminal, pipe)).toBe(false);
  });

  it("shows the version and the address of the setup guide", () => {
    expect(setupHelp()).toContain(PACKAGE_VERSION);
    expect(setupHelp()).toContain(SETUP_URL);
  });

  it("links to a part of the website that exists", () => {
    const page = readFileSync(join(PACKAGE_ROOT, "docs", "index.html"), "utf8");
    expect(page).toContain(`id="${new URL(SETUP_URL).hash.slice(1)}"`);
  });
});
