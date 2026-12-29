import { InMemoryTransport, type Session } from "@tmcp/transport-in-memory";
import { Ajv2020 } from "ajv/dist/2020.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Engine } from "../src/engine/types.js";
import { UI_EXTENSION, UI_MIME_TYPE } from "../src/inline/inline-view.js";
import { MESH_TOOL } from "../src/inline/protocol.js";
import { loadSchema, supportSchema } from "../src/lab/setup.js";
import { createServer, type AppServer } from "../src/server.js";

/** Claude checks every tool's input schema against draft 2020-12, whatever its `$schema` says, and drops the tools that fail. */
describe("tool input schemas", () => {
  let app: AppServer;
  let transport: InMemoryTransport;
  let session: Session;

  beforeAll(async () => {
    // No call in here gets past its arguments, so nothing is ever evaluated.
    const engine = { name: "none", dispose: async () => {} } as unknown as Engine;
    app = createServer({ engine, outputDir: "/nowhere", openUrl: () => {} });
    transport = new InMemoryTransport(app.server);
    session = transport.session();
    // As a client that shows models in the chat, which is offered one tool more.
    await session.initialize("2025-06-18", { extensions: { [UI_EXTENSION]: { mimeTypes: [UI_MIME_TYPE] } } }, { name: "test", version: "0" });
  });

  afterAll(async () => {
    session.close();
    await transport.close();
    await app.close();
  });

  it("are valid JSON Schema 2020-12", async () => {
    const ajv = new Ajv2020({ strict: false });
    const { tools } = await session.listTools();
    expect(tools.length).toBeGreaterThan(10);
    expect(tools.map((t) => t.name)).toContain(MESH_TOOL);
    const problems = tools.flatMap(({ name, inputSchema: { $schema: _, ...schema } }) => {
      ajv.validateSchema(schema);
      return (ajv.errors ?? []).map((e) => `${name}: ${e.instancePath.slice(1)} ${e.message}`);
    });
    expect(problems).toEqual([]);
  });

  it("describe a vector as exactly three numbers", async () => {
    const { tools } = await session.listTools();
    const { rotation } = tools.find((t) => t.name === "physics_test")!.inputSchema.properties as Record<string, object>;
    expect(rotation).toMatchObject({ type: "array", minItems: 3, maxItems: 3, items: { type: "number" } });
  });

  it("refuse a vector that is not three numbers within the bounds", async () => {
    const message = async (name: string, args: Record<string, unknown>) => {
      const r = await session.callTool(name, args);
      expect(r?.isError).toBe(true);
      return JSON.stringify(r!.content);
    };
    for (const bad of [[], [1, 2], [1, 2, 3, 4], [1, 2, "3"], [1, 2, null], "1,2,3", { 0: 1, 1: 2, 2: 3 }]) {
      expect(await message("physics_test", { code: "cube(1);", test: "stand", rotation: bad })).toContain("rotation");
      expect(await message("show_with_model", { objects: [{ name: "A", code: "cube(1);", position: bad }] })).toContain("position");
      expect(await message("show_with_model", { objects: [{ name: "A", code: "cube(1);", rotation: bad }] })).toContain("rotation");
      expect(supportSchema.safeParse({ at: { point: bad }, kind: "fixed" }).success).toBe(false);
      expect(supportSchema.safeParse({ at: { box: { min: bad, max: [1, 2, 3] } }, kind: "fixed" }).success).toBe(false);
      expect(loadSchema.safeParse({ at: { side: "top" }, force: bad }).success).toBe(false);
    }
    expect(await message("show_with_model", { objects: [{ name: "A", code: "cube(1);", position: [0, 0, 10_001] }] })).toContain("position");
    expect(supportSchema.safeParse({ at: { point: [0, 0, -10_001] }, kind: "fixed" }).success).toBe(false);
    expect(loadSchema.safeParse({ at: { side: "top" }, force: [0, 0, 1_000_001] }).success).toBe(false);
    expect(loadSchema.safeParse({ at: { side: "top" }, force: [0, 0, -9.81] }).success).toBe(true);
  });
});
