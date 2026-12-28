#!/usr/bin/env node
/**
 * Computes everything in the trailer that is not animation, with the project's
 * own code (from ../dist, so run `npm run build` in the root first):
 *
 *  - the phone stand's versions, its parts and every step in between (OpenSCAD)
 *  - the drop, the phone and the push on the table (Rapier, src/physics)
 *  - the force test: bending, load colours, safety factor (src/fea)
 *  - the falling cards (Rapier)
 *  - outlines of the letters (Jost)
 *
 * Writes public/data/. Usage: node scripts/build-data.mjs [models] [letters] [cards] [table] [stress]
 * (default: all; table and stress read the finished stand from models.json)
 */

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";
import * as fontkit from "fontkit";
import wawoff2 from "wawoff2";
import { WasmEngine, prepareSource } from "../../dist/engine/index.js";
import { computeStats } from "../../dist/geometry/stats.js";
import { solveStress } from "../../dist/fea/solve.js";
import { bendScale, loadScale } from "../../dist/lab/colors.js";
import { DEFAULT_PRINT, resolveMaterial } from "../../dist/lab/materials.js";
import { verdict } from "../../dist/lab/report.js";
import { defaultSetup } from "../../dist/lab/setup.js";
import { massProperties, voxelize } from "../../dist/lab/voxelize.js";
import { loadRapier } from "../../dist/physics/rapier.js";
import { TableWorld, TIMESTEP, buildCollisionShape, eulerRotation, multiply, toWorld } from "../../dist/physics/world.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const OUT = join(ROOT, "public/data");
mkdirSync(OUT, { recursive: true });

const round = (n) => (v) => Math.round(v * 10 ** n) / 10 ** n;
const save = (name, value) => writeFileSync(join(OUT, name), JSON.stringify(value));

// -- Models -------------------------------------------------------------------

/** Both ends of each version change, and the steps between them. */
const STEPS = 30;
const V1 = { wall: 3 }, V2 = { wall: 6 }, V3 = { wall: 6, slot: 16 };

async function buildModels() {
  const engine = new WasmEngine({ timeoutMs: 60_000 });
  const src = prepareSource({ file: join(ROOT, "models/phone-stand.scad") });
  const evaluate = async (params) => {
    const r = await engine.computeMesh(src, params);
    if (!r.mesh) throw new Error(JSON.stringify(r.log));
    return r.mesh;
  };
  const pack = (m) => ({ p: Array.from(m.positions, round(3)), i: Array.from(m.indices) });
  const list = (n, f) => Promise.all(Array.from({ length: n }, (_, i) => f(i)));

  const [v1, v2, v3, parts, thicker, slot] = await Promise.all([
    evaluate(V1), evaluate(V2), evaluate(V3),
    Promise.all(["base", "back", "lip", "ribs"].map((part) => evaluate({ ...V1, part }))),
    list(STEPS + 1, (i) => evaluate({ wall: 3 + (3 * i) / STEPS })),
    // The cutter has its full width from the start and travels up the plate.
    list(STEPS + 1, (i) => evaluate({ ...V3, cut: Math.max(0.001, i / STEPS) })),
  ]);
  await engine.dispose();
  save("models.json", {
    v1: pack(v1), v2: pack(v2), v3: pack(v3),
    parts: parts.map(pack), thicker: thicker.map(pack), slot: slot.map(pack),
    stats: [v1, v2, v3].map((m) => { const s = computeStats(m); return { size: s.size, volume: s.volume, triangles: s.triangles }; }),
  });
}

/** The last version, as buildModels() saved it. */
function finished() {
  const { p, i } = JSON.parse(readFileSync(join(OUT, "models.json"), "utf8")).v3;
  return { positions: Float32Array.from(p), indices: Uint32Array.from(i) };
}

// -- Table --------------------------------------------------------------------

async function buildTable(mesh) {
  const R = await loadRapier();
  const material = resolveMaterial(DEFAULT_PRINT);
  const mass = massProperties(voxelize(mesh, DEFAULT_PRINT), material, DEFAULT_PRINT);
  const shape = buildCollisionShape(R, mesh);
  const table = new TableWorld(R);
  const stand = table.addModel(shape, mass, { friction: material.frictionOnWood, at: [0, 0], lift: 55, rotation: eulerRotation([0, 13, 0]) });
  const frames = { dt: TIMESTEP * 2, stand: [], phone: [], events: {} };
  let phone;
  const pose = (id) => { const { position, rotation } = table.pose(id); return [...position.map(round(3)), ...rotation.map(round(5))]; };
  const run = (seconds, each) => {
    for (let i = 0, n = Math.round(seconds / TIMESTEP); i < n; i++) {
      table.step();
      each?.();
      if (Math.round(table.time / TIMESTEP) % 2 === 0) { frames.stand.push(pose(stand)); frames.phone.push(phone === undefined ? null : pose(phone)); }
    }
  };
  let landed = false;
  run(0.75, () => {
    if (!landed && table.velocity(stand).linear[2] > -50 && table.time > 0.05) { landed = true; frames.events.land = table.time; }
  });

  // The phone, leaning at the angle of the back plate, a little above its seat.
  phone = table.addObject("phone", { at: [0, 0], lift: 200 });
  const a = (60 * Math.PI) / 180, up = [0, Math.cos(a), Math.sin(a)], out = [0, -Math.sin(a), Math.cos(a)];
  const along = 14 + 6 + 74 + 7, off = 6 + 1.2; // the seat, half the phone and the drop; the plate and a small gap
  const place = [40, 22 + up[1] * along + out[1] * off, up[2] * along + out[2] * off];
  const at = table.pose(stand);
  table.setPose(phone, { position: toWorld(at, place), rotation: multiply(at.rotation, eulerRotation([60, 0, 0])) });
  frames.events.phone = table.time;
  run(1.1);
  frames.events.push = table.time;
  // Measured: a growing force until it gives way. Then a hand shoves it on.
  const c = table.centerOfMass(stand), start = c[0];
  const point = [c[0] + 40, c[1], 20];
  const force = table.push(stand, { point, direction: [-1, 0, 0], from: 0.55, rate: 1 });
  run(0.4, () => { if (force.state !== "pushing") frames.events.gives ??= table.time; });
  force.stop();
  frames.events.newtons = force.result?.newtons;
  frames.events.motion = force.result?.motion;
  frames.events.shove = table.time;
  const from = table.centerOfMass(stand)[0] + 40, shove = 0.3, grab = table.grab(stand, [from, c[1], 20], { maxForce: 5 });
  run(shove, () => { const k = Math.min(1, (table.time - frames.events.shove) / shove); grab.moveTo([from - 46 * k * k * (3 - 2 * k), c[1], 20]); });
  grab.release();
  frames.events.release = table.time;
  run(1);
  frames.events.slid = table.centerOfMass(stand)[0] - start;
  frames.events.tilt = table.tilt(stand);
  frames.events.phoneZ = table.centerOfMass(phone)[2];
  table.dispose();
  save("table.json", frames);
  console.log("table", JSON.stringify(frames.events), "frames", frames.stand.length);
}

// -- Force test ---------------------------------------------------------------

/** Solves one load in a worker, so that the three run side by side. */
const solveInWorker = (mesh, setup) => new Promise((resolve, reject) => {
  new Worker(new URL(import.meta.url), { workerData: { mesh, setup } }).once("message", resolve).once("error", reject);
});

async function buildStress(mesh) {
  const a = (60 * Math.PI) / 180;
  const at = [40, 22 + 76 * Math.cos(a) - 6 * Math.sin(a), 76 * Math.sin(a) + 6 * Math.cos(a)];
  const press = [0, Math.sin(a), -Math.cos(a)];
  const NEWTONS = [10, 20, 30];
  const runs = await Promise.all(NEWTONS.map((n) => solveInWorker(mesh, {
    ...defaultSetup(),
    loads: [{ at: { point: at, radius: 14 }, force: press.map((v) => v * n) }],
    quality: "fast",
  })));
  const last = runs.at(-1);
  const min = [0, 1, 2].map((k) => Math.min(...mesh.positions.filter((_, i) => i % 3 === k)));
  const max = [0, 1, 2].map((k) => Math.max(...mesh.positions.filter((_, i) => i % 3 === k)));
  const { positions, indices, displacement, usage } = last.field;
  const head = {
    at, press,
    loads: runs.map(({ summary }, i) => ({
      newtons: NEWTONS[i], factor: summary.safetyFactor.value, bends: summary.maxDeflection.value,
      stress: summary.maxStress.value, weight: summary.weight, word: verdict(summary).word, peakAt: summary.peakAt, spot: summary.safetyFactor.at,
    })),
    scale: loadScale(1 / last.summary.safetyFactor.value),
    bend: bendScale(last.summary.maxDeflection.value, Math.hypot(...max.map((v, k) => v - min[k]))),
    vertices: positions.length / 3, triangles: indices.length / 3,
  };
  save("stress.json", head);
  writeFileSync(join(OUT, "stress.bin"), Buffer.concat([positions, displacement, usage, indices].map((x) => Buffer.from(x.buffer, x.byteOffset, x.byteLength))));
  console.log("stress", JSON.stringify(head));
}

// -- Falling cards ------------------------------------------------------------

/** Card sizes and places, in the scene's own coordinates: a row along +X, the ball comes from -X. */
const CARDS = { count: 5, size: [6, 74, 92], gap: 56, ball: 17 };

async function buildCards() {
  const R = await loadRapier();
  const SLOW = 0.36; // like filming something five times bigger
  const world = new R.World({ x: 0, y: 0, z: -9806 * SLOW * SLOW });
  const dt = 1 / 240;
  world.timestep = dt;
  world.lengthUnit = 100;
  const floor = world.createRigidBody(R.RigidBodyDesc.fixed().setTranslation(0, 0, -50));
  world.createCollider(R.ColliderDesc.cuboid(3000, 3000, 50).setFriction(0.7), floor);
  const [w, d, h] = CARDS.size;
  const cards = Array.from({ length: CARDS.count }, (_, i) => {
    const b = world.createRigidBody(R.RigidBodyDesc.dynamic().setTranslation(i * CARDS.gap, 0, h / 2));
    world.createCollider(R.ColliderDesc.cuboid(w / 2, d / 2, h / 2).setFriction(0.35).setRestitution(0.05).setDensity(1e-6), b);
    return b;
  });
  const ball = world.createRigidBody(R.RigidBodyDesc.dynamic().setTranslation(-330, 0, CARDS.ball).setLinvel(520, 0, 0).setAngvel({ x: 0, y: 520 / CARDS.ball, z: 0 }, true).setLinearDamping(0.05).setCcdEnabled(true));
  world.createCollider(R.ColliderDesc.ball(CARDS.ball).setFriction(0.6).setRestitution(0.2).setDensity(6e-6), ball);
  const read = (b) => { const t = b.translation(), q = b.rotation(); return [t.x, t.y, t.z].map(round(2)).concat([q.x, q.y, q.z, q.w].map(round(5))); };
  const out = { ...CARDS, dt, ballPath: [read(ball)], cards: cards.map((c) => [read(c)]), hit: 0, allDown: 0 };
  for (let i = 1; i < 240 * 3; i++) {
    world.step();
    out.ballPath.push(read(ball));
    cards.forEach((c, k) => out.cards[k].push(read(c)));
    if (!out.hit && Math.abs(cards[0].rotation().y) > 0.01) out.hit = i * dt;
    if (!out.allDown && cards.every((c) => Math.abs(c.rotation().y) > 0.45)) out.allDown = i * dt;
  }
  world.free();
  save("cards.json", out);
  console.log("cards hit", out.hit, "all down", out.allDown, "ball ends", out.ballPath.at(-1).slice(0, 3));
}

// -- Letters ------------------------------------------------------------------

/** Everything src/film.ts says in 3D letters. */
const WORDS = ["Ask", "Check", "Change", "Verify", "Test", "Print", "Zero setup", "Open source", "Sketchpad 3D MCP"];

async function buildLetters() {
  const file = join(ROOT, "node_modules/@fontsource-variable/jost/files/jost-latin-wght-normal.woff2");
  // fontkit can only change the weight of an uncompressed font.
  const font = fontkit.create(Buffer.from(await wawoff2.decompress(readFileSync(file)))).getVariation({ wght: 720 });
  const glyphs = {};
  for (const ch of new Set(WORDS.join("."))) {
    const g = font.glyphForCodePoint(ch.codePointAt(0));
    glyphs[ch] = { advance: g.advanceWidth, commands: g.path.commands.map((c) => [c.command, ...c.args.map(round(1))]) };
  }
  // Kerning for the pairs that occur, from the font itself.
  const kern = {};
  for (const word of WORDS) {
    const run = font.layout(word);
    run.positions.forEach((pos, i) => { if (i + 1 < word.length) kern[word.slice(i, i + 2)] = round(1)(pos.xAdvance - run.glyphs[i].advanceWidth); });
  }
  save("letters.json", { unitsPerEm: font.unitsPerEm, capHeight: font.capHeight, xHeight: font.xHeight, glyphs, kern });
  console.log("letters", Object.keys(glyphs).join(""), "cap", font.capHeight, "of", font.unitsPerEm);
}

if (!isMainThread) {
  parentPort.postMessage(solveStress(workerData.mesh, workerData.setup));
  parentPort.close();
} else {
const t0 = performance.now();
const all = { models: buildModels, letters: buildLetters, cards: buildCards, table: () => buildTable(finished()), stress: () => buildStress(finished()) };
const chosen = process.argv.slice(2);
for (const name of chosen.length ? chosen : Object.keys(all)) await all[name]();
console.log(`${chosen.join(" ") || "all"}: done in ${((performance.now() - t0) / 1000).toFixed(1)} s`);
}
