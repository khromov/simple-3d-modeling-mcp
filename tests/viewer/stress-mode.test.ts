import { describe, expect, it } from "vitest";
import { encodeStressField } from "../../src/lab/field.js";
import { defaultSetup } from "../../src/lab/setup.js";
import type { FaceRegion, FaceSelector, StressSetup, Vec3 } from "../../src/lab/types.js";
import { decodeStressField } from "../../viewer/src/lib/stress-field.js";
import { FaceFinder } from "../../viewer/src/stress/face-finder.js";
import {
  bendSteps, defaultBend, directionOf, forceAlong, momentText, movementText, niceBelow, placeName, selectorKey, setupSentence, toNewtons, toUnit,
} from "../../viewer/src/stress/places.js";
import { SetupSync } from "../../viewer/src/stress/setup-sync.js";
import { fakeResult } from "../helpers/stress.js";

const region = (normal: Vec3): FaceRegion => ({ positions: [], area: 100, center: [0, 0, 0], normal });
const tick = () => new Promise((r) => setTimeout(r));

describe("stress mode: field decoding", () => {
  it("reads what the server encodes", () => {
    const { field } = fakeResult();
    const buf = encodeStressField(field);
    const decoded = decodeStressField(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length) as ArrayBuffer);
    expect(decoded).toEqual(field);
  });

  it("rejects anything else", () => {
    expect(() => decodeStressField(new ArrayBuffer(8))).toThrow("bad stress field");
    expect(() => decodeStressField(new TextEncoder().encode("S3DM and some more bytes").buffer)).toThrow("bad stress field");
  });
});

describe("stress mode: loads in plain words", () => {
  const slope = region([0.6, 0, 0.8]);

  it("converts kilograms to newtons and back", () => {
    expect(toNewtons(2, "kg")).toBeCloseTo(19.62);
    expect(toUnit(19.62, "kg")).toBe(2);
    expect(toUnit(19.62, "N")).toBe(19.62);
  });

  it.each(["down", "up", "into", "out", "right", "left", "back", "front"] as const)("keeps a load that points %s", (direction) => {
    const force = forceAlong(direction, 12.5, slope);
    expect(Math.hypot(...force)).toBeCloseTo(12.5, 3);
    expect(directionOf(force, slope)).toBe(direction);
  });

  it("calls a load on a flat top 'down', not 'into the face'", () => {
    expect(directionOf([0, 0, -5], region([0, 0, 1]))).toBe("down");
  });

  it("keeps an unusual direction when only the amount changes", () => {
    const force: Vec3 = [3, 0, -4];
    expect(directionOf(force, slope)).toBe("custom");
    expect(forceAlong("custom", 10, slope, force)).toEqual([6, 0, -8]);
  });

  it("falls back to the current direction on a face that has none", () => {
    expect(forceAlong("into", 5, region([0, 0, 0]), [0, 2, 0])).toEqual([0, 5, 0]);
  });

  it("writes no negative zeros, which would look like a change", () => {
    expect(forceAlong("down", 5, undefined).some((v) => Object.is(v, -0))).toBe(false);
  });

  it("names places", () => {
    expect(placeName({ side: "bottom" }, undefined)).toBe("Bottom side");
    expect(placeName({ point: [0, 0, 0] }, region([0, 0, 1]))).toBe("Top face");
    expect(placeName({ point: [0, 0, 0] }, slope)).toBe("Sloped face");
    expect(placeName({ point: [0, 0, 0], radius: 4 }, region([0, 0, 0]))).toBe("Round patch on the curved face");
    expect(placeName({ box: { min: [0, 0, 0], max: [1, 1, 1] } }, undefined)).toBe("Surface in a box");
  });

  it("tells selectors apart", () => {
    const all: FaceSelector[] = [{ side: "top" }, { point: [1, 2, 3] }, { point: [1, 2, 3], radius: 4 }, { box: { min: [1, 2, 3], max: [4, 5, 6] } }];
    expect(new Set(all.map(selectorKey)).size).toBe(all.length);
  });
});

describe("stress mode: showing a result", () => {
  it("writes movements and moments", () => {
    expect([12.34, 0.421, 0.0042, 0].map(movementText)).toEqual(["12.3 mm", "0.42 mm", "0.004 mm", "0.00 mm"]);
    expect([0, 24, 168, 720, 8760, 43800].map((h) => momentText(h).short)).toEqual(["Now", "1 d", "1 wk", "30 d", "1 yr", "5 yr"]);
    expect(momentText(43800).long).toBe("After 5 years");
  });

  it("offers round steps for the drawn bending, the default among them", () => {
    const { sag } = fakeResult().summary;
    const steps = bendSteps(sag.at(-1)!.deflection, 100);
    const start = defaultBend(sag, 0.42, 100);
    expect(steps.slice(0, 4)).toEqual([1, 2, 5, 10]);
    expect(steps).toContain(start);
    expect(start * sag.at(-1)!.deflection).toBeLessThanOrEqual(33);
    expect(defaultBend([{ hours: 0, deflection: 30 }], 30, 100)).toBe(1);
    expect(defaultBend([{ hours: 0, deflection: 0 }], 0, 100)).toBe(1);
  });

  it("rounds down to 1, 2 or 5", () => {
    expect([1, 3, 7, 49, 0.3].map(niceBelow)).toEqual([1, 2, 5, 20, 0.2]);
  });
});

describe("SetupSync", () => {
  const at = (temperature: number): StressSetup => ({ ...defaultSetup(), temperature });

  function start() {
    const saves: { setup: StressSetup; ok: () => void; fail: (message: string) => void }[] = [];
    const shown: (number | string)[] = [];
    const sync = new SetupSync(
      (setup) => new Promise((resolve, reject) => saves.push({ setup, ok: () => resolve(setup), fail: (m) => reject(new Error(m)) })),
      (setup, error) => shown.push(error ? `${setup.temperature} ${error}` : setup.temperature),
    );
    sync.load(at(20));
    return { sync, saves, shown };
  }

  it("follows changes made elsewhere", () => {
    const { sync, shown } = start();
    sync.receive(at(30));
    expect(shown).toEqual([20, 30]);
  });

  it("knows its own change again when the server lists the keys in another order", async () => {
    const { sync, saves } = start();
    sync.edit(at(21));
    sync.receive(Object.fromEntries(Object.entries(at(21)).reverse()) as unknown as StressSetup);
    sync.receive(at(55)); // someone else, after ours
    saves[0].ok();
    await sync.settled();
    expect(sync.current?.temperature).toBe(55);
  });

  it("saves edits one after the other and skips the ones in between", async () => {
    const { sync, saves } = start();
    for (const t of [21, 22, 23]) sync.edit(at(t));
    saves[0].ok();
    await tick();
    saves[1].ok();
    expect(await sync.settled()).toBe(true);
    expect(saves.map((s) => s.setup.temperature)).toEqual([21, 23]);
  });

  it("does not let the message about an earlier edit undo a newer one", async () => {
    const { sync, saves, shown } = start();
    sync.edit(at(21));
    sync.edit(at(22));
    sync.receive(at(21));
    saves[0].ok();
    await tick();
    sync.receive(at(22));
    saves[1].ok();
    await sync.settled();
    expect(shown).toEqual([20, 21, 22]);
  });

  it("gives way to a change made elsewhere after its own", async () => {
    const { sync, saves, shown } = start();
    sync.edit(at(21));
    sync.receive(at(21));
    sync.receive(at(35));
    saves[0].ok();
    await sync.settled();
    expect(shown).toEqual([20, 21, 35]);
  });

  it("wins over a change made elsewhere before its own", async () => {
    const { sync, saves } = start();
    sync.edit(at(21));
    sync.receive(at(35));
    sync.receive(at(21));
    saves[0].ok();
    await sync.settled();
    expect(sync.current?.temperature).toBe(21);
  });

  it("goes back to the last good setup when the server refuses", async () => {
    const { sync, saves, shown } = start();
    sync.edit(at(9000));
    saves[0].fail("temperature: too big");
    expect(await sync.settled()).toBe(false);
    expect(shown.at(-1)).toBe("20 temperature: too big");
    sync.edit(at(25));
    saves[1].ok();
    expect(await sync.settled()).toBe(true);
  });

  it("still saves what the user typed while an earlier edit was being refused", async () => {
    const { sync, saves, shown } = start();
    sync.edit(at(9000));
    sync.edit(at(25)); // corrected before the answer came
    saves[0].fail("temperature: too big");
    await tick();
    expect(saves.map((s) => s.setup.temperature)).toEqual([9000, 25]);
    saves[1].ok();
    expect(await sync.settled()).toBe(true);
    expect(sync.current?.temperature).toBe(25);
    expect(shown).toEqual([20, 9000, 25]); // nothing about the edit that was replaced
  });

  it("goes back to what someone else set meanwhile when the server refuses", async () => {
    const { sync, saves, shown } = start();
    sync.edit(at(9000));
    sync.receive(at(55)); // the server never took ours, so this is what it has
    saves[0].fail("temperature: too big");
    expect(await sync.settled()).toBe(false);
    expect(shown.at(-1)).toBe("55 temperature: too big");
    // And 55 is what a later refusal goes back to.
    sync.edit(at(9001));
    saves[1].fail("temperature: too big");
    expect(await sync.settled()).toBe(false);
    expect(sync.current?.temperature).toBe(55);
  });

  it("goes back to what the server had last when the second of two edits is refused", async () => {
    const { sync, saves } = start();
    sync.edit(at(21));
    sync.edit(at(9000));
    sync.receive(at(21));
    sync.receive(at(55)); // someone else, after our first
    saves[0].ok();
    await tick();
    saves[1].fail("temperature: too big");
    expect(await sync.settled()).toBe(false);
    expect(sync.current?.temperature).toBe(55);
  });
});

describe("setupSentence", () => {
  const top = region([0, 0, 1]);
  const kg = (v: number): [number, number, number] => [0, 0, -9.81 * v];
  const say = (setup: Partial<Parameters<typeof setupSentence>[0]>) => setupSentence({ supports: [], loads: [], ownWeight: true, ...setup }, "kg", () => top);

  it("reads like a description of the room", () => {
    expect(say({ supports: [{ at: { side: "left" }, kind: "fixed" }], loads: [{ at: { side: "right" }, force: kg(2) }] })).toBe(
      "The part is fixed to the left wall, with 2 kg pushing down on its right side.",
    );
    expect(say({ supports: [{ at: { side: "bottom" }, kind: "resting" }] })).toBe("The part is standing on the floor, carrying only its own weight.");
    expect(say({ supports: [{ at: { side: "left" }, kind: "fixed" }, { at: { side: "right" }, kind: "fixed" }], loads: [{ at: { point: [0, 0, 0], radius: 5 }, force: kg(1) }] })).toBe(
      "The part is fixed to the left wall and fixed to the right wall, with 1 kg pushing down on a spot on the top face.",
    );
  });

  it("says what is missing", () => {
    expect(say({})).toBe("The part is not attached to anything yet.");
    expect(say({ supports: [{ at: { side: "top" }, kind: "fixed" }], ownWeight: false })).toBe("The part is fixed to the ceiling. Nothing presses on it yet.");
  });
});

describe("FaceFinder", () => {
  function start() {
    const asked: { at: FaceSelector; answer: () => void; fail: () => void }[] = [];
    const finder = new FaceFinder((at) => new Promise((resolve, reject) => asked.push({ at, answer: () => resolve(region([0, 0, 1])), fail: () => reject(new Error("none")) })));
    return { finder, asked };
  }

  it("asks once per place", async () => {
    const { finder, asked } = start();
    const both = [finder.get("a", { side: "top" }), finder.get("a", { side: "top" })];
    asked[0].answer();
    await Promise.all(both);
    expect(asked).toHaveLength(1);
  });

  it("limits its memory by the size of the answers", async () => {
    let asked = 0;
    const big = { ...region([0, 0, 1]), positions: new Array(400).fill(0) };
    const finder = new FaceFinder(async () => (asked++, big), 300, 1000);
    for (const key of ["a", "b", "c"]) await finder.get(key, { side: "top" });
    await finder.get("c", { side: "top" });
    await finder.get("b", { side: "top" });
    expect(asked).toBe(3); // the two newest fit
    await finder.get("a", { side: "top" });
    expect(asked).toBe(4);
  });

  it("drops the questions in between while hovering", async () => {
    const { finder, asked } = start();
    const answers = ["a", "b", "c"].map((key) => finder.hover(key, { side: "top" }));
    asked[0].answer();
    await tick();
    asked[1].answer();
    const [a, b, c] = await Promise.all(answers);
    expect([a, b]).toEqual([null, null]);
    expect(c).not.toBeNull();
    expect(asked).toHaveLength(2);
  });

  it("ignores a slow answer once the pointer is on a face it already knows", async () => {
    const { finder, asked } = start();
    const known = finder.hover("known", { side: "top" });
    asked[0].answer();
    await known;
    const slow = finder.hover("slow", { side: "left" });
    expect(await finder.hover("known", { side: "top" })).not.toBeNull();
    asked[1].answer();
    expect(await slow).toBeNull();
  });

  it("shows nothing after the pointer left the model", async () => {
    const { finder, asked } = start();
    const answer = finder.hover("a", { side: "top" });
    finder.stopHover();
    asked[0].answer();
    expect(await answer).toBeNull();
  });

  it("asks again after a failure", async () => {
    const { finder, asked } = start();
    const first = finder.hover("a", { side: "top" });
    asked[0].fail();
    expect(await first).toBeNull();
    const second = finder.hover("a", { side: "top" });
    asked[1].answer();
    expect(await second).not.toBeNull();
  });
});
