import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { computeStats } from "../../src/geometry/stats.js";
import { Lab } from "../../src/lab/lab.js";
import { defaultSetup } from "../../src/lab/setup.js";
import type { StressSetup } from "../../src/lab/types.js";
import { ViewerServer } from "../../src/viewer/viewer-server.js";
import { decodeStressField } from "../../viewer/src/lib/stress-field.js";
import { box } from "../helpers/meshes.js";
import { fakeResult, ManualRunner } from "../helpers/stress.js";

describe("viewer lab endpoints", () => {
  let server: ViewerServer;
  let runner: ManualRunner;
  let url: string;

  const send = (path: string, method: string, body?: unknown, headers: Record<string, string> = {}) =>
    fetch(url + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });

  /** Collects WebSocket messages; `next(type)` waits for one. */
  async function listen() {
    const ws = new WebSocket(url.replace("http", "ws"));
    const seen: Array<{ type: string } & Record<string, unknown>> = [];
    let wake = () => {};
    ws.on("message", (data) => {
      seen.push(JSON.parse(data.toString()));
      wake();
    });
    await new Promise((resolve) => ws.once("open", resolve));
    return {
      close: () => ws.close(),
      send: (message: unknown) => ws.send(JSON.stringify(message)),
      async next(match: (m: Record<string, any>) => boolean) {
        for (;;) {
          const i = seen.findIndex(match);
          if (i >= 0) return seen.splice(i, 1)[0] as Record<string, any>;
          await new Promise<void>((resolve) => (wake = resolve));
        }
      },
    };
  }

  beforeEach(async () => {
    runner = new ManualRunner();
    server = new ViewerServer({ lab: new Lab(runner) });
    url = await server.start();
    const mesh = box([0, 0, 0], [40, 20, 10]);
    server.pushModel({ mesh, stats: computeStats(mesh), title: "Box", key: "box" });
  });
  afterEach(() => server.stop());

  it("serves materials and the default setup", async () => {
    const { materials, defaults } = await (await fetch(`${url}/lab/materials`)).json();
    expect(materials.map((m: { id: string }) => m.id)).toEqual(["pla", "petg", "abs", "asa", "pc", "pa"]);
    expect(defaults.material).toBe("pla");
    expect(await (await fetch(`${url}/lab/setup/1`)).json()).toEqual(defaultSetup());
  });

  it("stores a setup and tells every page", async () => {
    const page = await listen();
    const setup: StressSetup = { ...defaultSetup(), loads: [{ at: { side: "top" }, force: [0, 0, -10] }] };
    expect((await send("/lab/setup/1", "PUT", setup)).status).toBe(200);
    // The first one came with the connection: a page that was cut off must not go on with an old setup.
    expect((await page.next((m) => m.type === "stress-setup")).setup.loads).toEqual([]);
    expect(await page.next((m) => m.type === "stress-setup")).toMatchObject({ version: 1, setup });
    page.close();
  });

  it("answers bad input with an explanation", async () => {
    const wrong = await send("/lab/setup/1", "PUT", { ...defaultSetup(), quality: "ultra" });
    expect(wrong.status).toBe(400);
    expect((await wrong.json()).error).toMatch(/^quality: /);
    const missed = await send("/lab/faces/1", "POST", { point: [500, 0, 0] });
    expect((await missed.json()).error).toMatch(/away from the model/);
    const garbage = await fetch(`${url}/lab/faces/1`, { method: "POST", body: "{" });
    expect(garbage.status).toBe(400);
    const huge = await send("/lab/setup/1", "PUT", { padding: "x".repeat(70_000) });
    expect((await huge.json()).error).toMatch(/too large/);
  });

  it("finds faces and weighs the part", async () => {
    const face = await (await send("/lab/faces/1", "POST", { point: [20, 10, 10] })).json();
    expect(face.area).toBeCloseTo(800, 3);
    const mass = await (await send("/lab/mass/1", "POST", { ...defaultSetup().print, infill: 100 })).json();
    expect(mass.mass).toBeCloseTo((8000 * 1.24) / 1e6, 5);
    expect(mass.center[0]).toBeCloseTo(20, 3);
  });

  it("runs a test, streams progress and serves the field", async () => {
    const page = await listen();
    expect((await fetch(`${url}/lab/stress/1`)).status).toBe(404);
    expect((await send("/lab/stress/1", "POST")).status).toBe(202);
    await page.next((m) => m.type === "stress-status" && m.status.state === "running");
    runner.runs[0].progress(0.4);
    expect((await page.next((m) => m.type === "stress-status" && m.status.progress > 0)).status.progress).toBe(0.4);
    runner.runs[0].finish();
    const done = await page.next((m) => m.type === "stress-status" && m.status.state === "done");
    expect(done.status.summary.weight).toBe(12.3);
    const field = decodeStressField(await (await fetch(`${url}/lab/stress/1`)).arrayBuffer());
    expect(field).toEqual(fakeResult().field);

    // A page opened later learns about the finished test too.
    const late = await listen();
    expect((await late.next((m) => m.type === "stress-status")).status.state).toBe("done");
    late.close();
    page.close();
  });

  it("reports why a test failed", async () => {
    const page = await listen();
    await send("/lab/stress/1", "POST");
    await page.next((m) => m.type === "stress-status" && m.status.state === "running");
    runner.runs[0].fail(new Error("Nothing holds the part."));
    const failed = await page.next((m) => m.type === "stress-status" && m.status.state === "failed");
    expect(failed.status.message).toBe("Nothing holds the part.");
    page.close();
  });

  it("rejects other origins and unknown versions", async () => {
    for (const [path, method] of [["/lab/setup/1", "PUT"], ["/lab/stress/1", "POST"], ["/lab/faces/1", "POST"]]) {
      expect((await send(path, method, defaultSetup(), { Origin: "https://evil.example" })).status, path).toBe(403);
    }
    expect(runner.runs).toHaveLength(0);
    expect((await fetch(`${url}/lab/setup/99`)).status).toBe(404);
    expect((await fetch(`${url}/lab/nonsense`)).status).toBe(404);
  });

  it("knows which version the user looks at, also after a reload", async () => {
    const mesh = box([0, 0, 0], [10, 10, 10]);
    server.pushModel({ mesh, stats: computeStats(mesh), title: "Second", key: "second" });
    const page = await listen();
    expect(server.focused?.version).toBe(2);
    page.send({ type: "request-model", version: 1 });
    await page.next((m) => m.type === "model-update" && m.version === 1);
    expect(server.focused?.version).toBe(1);
    page.close();
    const reloaded = await listen();
    expect((await reloaded.next((m) => m.type === "model-update")).version).toBe(2);
    expect(server.focused?.version).toBe(2);
    reloaded.close();
  });

  it("stops the solver with the server", async () => {
    await server.stop();
    expect(runner.disposed).toBe(true);
  });
});
