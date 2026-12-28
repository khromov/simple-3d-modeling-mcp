import { homedir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { defaultOutputDir, readConfig } from "../src/config.js";

describe("readConfig", () => {
  it("uses sensible defaults", () => {
    const { config, warnings } = readConfig({});
    expect(config).toEqual({
      timeoutMs: 120_000,
      outputDir: defaultOutputDir(),
      autoOpenViewer: true,
    });
    expect(warnings).toEqual([]);
  });

  it("parses values and expands ~", () => {
    const { config } = readConfig({
      OPENSCAD_TIMEOUT: "30",
      OPENSCAD_OUTPUT_DIR: "~/models",
      OPENSCAD_AUTO_OPEN_VIEWER: "false",
    });
    expect(config).toEqual({
      timeoutMs: 30_000,
      outputDir: join(homedir(), "models"),
      autoOpenViewer: false,
    });
  });

  it("ignores blank and unsubstituted .mcpb placeholders", () => {
    const { config, warnings } = readConfig({
      OPENSCAD_OUTPUT_DIR: "${user_config.output_dir}",
      OPENSCAD_AUTO_OPEN_VIEWER: "",
    });
    expect(config.outputDir).toBe(defaultOutputDir());
    expect(config.autoOpenViewer).toBe(true);
    expect(warnings).toEqual([]);
  });

  it("warns about invalid values", () => {
    const { config, warnings } = readConfig({ OPENSCAD_TIMEOUT: "soon", OPENSCAD_OUTPUT_DIR: "relative/dir" });
    expect(config.timeoutMs).toBe(120_000);
    expect(config.outputDir).toBe(defaultOutputDir());
    expect(warnings).toHaveLength(2);
  });

  it("warns about a switch that is neither on nor off", () => {
    const { config, warnings } = readConfig({ OPENSCAD_AUTO_OPEN_VIEWER: "never" });
    expect(config.autoOpenViewer).toBe(true);
    expect(warnings).toEqual(['Ignoring OPENSCAD_AUTO_OPEN_VIEWER="never" (expected true or false).']);
    for (const value of ["0", "off", "No", "FALSE"]) expect(readConfig({ OPENSCAD_AUTO_OPEN_VIEWER: value })).toMatchObject({ config: { autoOpenViewer: false }, warnings: [] });
    for (const value of ["1", "on", "Yes", "TRUE"]) expect(readConfig({ OPENSCAD_AUTO_OPEN_VIEWER: value })).toMatchObject({ config: { autoOpenViewer: true }, warnings: [] });
  });

  it("clamps the timeout", () => {
    expect(readConfig({ OPENSCAD_TIMEOUT: "1" }).config.timeoutMs).toBe(5_000);
    expect(readConfig({ OPENSCAD_TIMEOUT: "99999" }).config.timeoutMs).toBe(3_600_000);
  });
});
