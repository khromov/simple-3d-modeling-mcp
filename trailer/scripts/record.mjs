#!/usr/bin/env node
/**
 * Renders the trailer frame by frame in headless Chrome and encodes it with ffmpeg.
 *
 *   node scripts/record.mjs                         the film → out/sketchpad-3d-trailer.mp4
 *   node scripts/record.mjs --stills 1,4.5,9        single frames → out/stills/*.jpg, plus a contact sheet
 *   node scripts/record.mjs --from 12 --to 18       a part of it, with sound → out/part.mp4
 *   node scripts/record.mjs --patch 21-28           renders these seconds again and puts them into the finished film
 *
 * --samples n   renders averaged per frame (default 32; motion blur, edges, shadows)
 * --jobs n      browser pages that work side by side (default 4)
 */

import { spawn, execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { chromium } from "playwright-core";
import { createServer } from "vite";
import { WebSocketServer } from "ws";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const OUT = join(ROOT, "out"), TRACK = join(ROOT, "../velvet_geometry.mp3");
const TRACK_START = 4.122, FADE = 3.2;
const { values: args } = parseArgs({
  options: {
    stills: { type: "string" }, samples: { type: "string", default: "32" }, jobs: { type: "string", default: "4" },
    from: { type: "string", default: "0" }, to: { type: "string", default: "40" }, out: { type: "string" }, patch: { type: "string" },
  },
});
const samples = Number(args.samples), jobs = Number(args.jobs);

/**
 * Frames come in over WebSockets, one per page: uploading them with fetch() takes seconds.
 * The page's address says which encoder they are for, and every frame is acknowledged.
 */
const sinks = new Map();
const sockets = new WebSocketServer({ host: "127.0.0.1", port: 0, maxPayload: 32 * 2 ** 20, perMessageDeflate: false });
sockets.on("connection", (socket, req) => {
  const name = req.url.slice(1);
  socket.on("message", async (data) => {
    await sinks.get(name)(data);
    socket.send("next");
  });
});
await once(sockets, "listening");

const server = await createServer({ root: ROOT, logLevel: "error", server: { port: 0, hmr: false, watch: null } });
await server.listen();
const url = `http://localhost:${server.httpServer.address().port}/?record`;
const browser = await chromium.launch({ channel: "chrome", headless: true, args: ["--use-angle=metal", "--ignore-gpu-blocklist"] });

async function openPage() {
  const page = await browser.newPage();
  page.on("console", (m) => { if (["error", "warning"].includes(m.type())) console.error("[page]", m.text().slice(0, 600)); });
  page.on("pageerror", (e) => console.error("[page]", e.stack ?? e.message));
  await page.goto(url);
  await page.waitForFunction(() => window.trailer?.ready, undefined, { timeout: 60_000 });
  return page;
}
const render = (page, name, times) => page.evaluate(async ([address, list, n]) => {
  const socket = new WebSocket(address);
  await new Promise((ok, fail) => { socket.onopen = ok; socket.onerror = () => fail(new Error("no connection for frames")); });
  // One frame is under way while the next one renders.
  let waiting = 0, wake = () => {};
  socket.onmessage = () => { waiting--; wake(); };
  const until = (limit) => new Promise((ok) => { wake = () => { if (waiting <= limit) ok(); }; wake(); });
  for (const t of list) {
    await until(1);
    socket.send(window.trailer.frame(t, n));
    waiting++;
  }
  await until(0);
  socket.close();
}, [`ws://127.0.0.1:${sockets.address().port}/${name}`, times, samples]);

const COLORS = ["-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", "-color_range", "tv"];
// Without this ffmpeg takes the frames for BT.601 and converts them, which shifts every strong colour.
const TAGS = "setparams=colorspace=bt709:color_primaries=bt709:color_trc=bt709:range=tv";
const RAW = ["-f", "rawvideo", "-pix_fmt", "yuv420p", "-s", "1920x1080"];
function ffmpeg(argv) {
  const child = spawn("ffmpeg", ["-v", "error", "-y", ...argv], { stdio: ["pipe", "inherit", "inherit"] });
  const done = new Promise((ok, fail) => child.on("exit", (code) => (code === 0 ? ok() : fail(new Error(`ffmpeg: ${code}`)))));
  return { done, write: (b) => new Promise((ok) => (child.stdin.write(b) ? ok() : child.stdin.once("drain", ok))), end: () => child.stdin.end() };
}

const t0 = performance.now();
try {
  if (args.stills) {
    const dir = join(OUT, "stills");
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    const times = args.stills.split(",").map(Number);
    await Promise.all(Array.from({ length: Math.min(jobs, times.length) }, async (_, j) => {
      const page = await openPage();
      for (const t of times.filter((_, i) => i % jobs === j)) {
        const file = join(dir, `${t.toFixed(2).padStart(5, "0")}.jpg`);
        const encoder = ffmpeg([...RAW, "-i", "-", "-vf", "scale=in_color_matrix=bt709:in_range=tv:out_color_matrix=bt601:out_range=pc,format=yuvj420p", "-q:v", "2", file]);
        sinks.set(`still${j}`, (b) => encoder.write(b));
        await render(page, `still${j}`, [t]);
        encoder.end();
        await encoder.done;
      }
    }));
    const columns = Math.ceil(Math.sqrt(times.length));
    execFileSync("ffmpeg", ["-v", "error", "-y", "-pattern_type", "glob", "-i", join(dir, "*.jpg"), "-vf", `scale=${Math.round(1920 / columns / 2) * 2}:-2,tile=${columns}x${Math.ceil(times.length / columns)}:padding=4`, "-frames:v", "1", "-q:v", "2", join(OUT, "sheet.jpg")]);
    console.log(`${times.length} stills in ${((performance.now() - t0) / 1000).toFixed(1)} s`);
  } else {
    mkdirSync(OUT, { recursive: true });
    const FPS = 30, first = Math.round(Number(args.from) * FPS), last = Math.round(Number(args.to) * FPS), n = last - first;
    const whole = first === 0 && last === 1200;
    // Short pieces, so that no page is left with all the slow scenes.
    const PIECE = 30, pieces = Array.from({ length: Math.ceil(n / PIECE) }, (_, i) => i);
    const [patchFrom, patchTo] = args.patch ? args.patch.split("-").map(Number) : [0, Infinity];
    const queue = pieces.filter((i) => i >= patchFrom && i < patchTo), total = queue.length;
    const file = (i) => join(OUT, `piece-${String(i).padStart(3, "0")}.mp4`);
    const out = args.out ?? join(OUT, whole ? "sketchpad-3d-trailer.mp4" : "part.mp4");
    // Every piece starts with a key frame, so the finished film comes apart again without loss.
    if (args.patch) execFileSync("ffmpeg", ["-v", "error", "-y", "-i", out, "-map", "0:v", "-c", "copy", "-f", "segment", "-segment_frames", pieces.slice(1).map((i) => i * PIECE).join(","), "-reset_timestamps", "1", join(OUT, "piece-%03d.mp4")]);
    let finished = 0;
    await Promise.all(Array.from({ length: jobs }, async (_, j) => {
      const page = await openPage();
      for (let i = queue.shift(); i !== undefined; i = queue.shift()) {
        const frames = Array.from({ length: Math.min(PIECE, n - i * PIECE) }, (_, k) => (first + i * PIECE + k) / FPS);
        const encoder = ffmpeg([...RAW, "-r", "30", "-i", "-", "-vf", TAGS, "-c:v", "libx264", "-preset", "medium", "-crf", "15", "-profile:v", "high", "-bf", "2", ...COLORS,
          "-video_track_timescale", "15360", file(i)]);
        sinks.set(`job${j}`, (b) => encoder.write(b));
        await render(page, `job${j}`, frames);
        encoder.end();
        await encoder.done;
        console.log(`${++finished}/${total} pieces, ${((performance.now() - t0) / 1000).toFixed(0)} s`);
      }
    }));
    const list = join(OUT, "pieces.txt");
    writeFileSync(list, pieces.map((i) => `file '${file(i)}'`).join("\n"));
    const length = n / FPS, fade = whole ? `,afade=t=out:st=${length - FADE}:d=${FADE}` : "";
    execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "concat", "-safe", "0", "-i", list, "-ss", String(TRACK_START + first / FPS), "-t", String(length), "-i", TRACK,
      "-map", "0:v", "-map", "1:a", "-c:v", "copy", "-af", `afade=t=in:d=0.05${fade}`, "-c:a", "aac", "-b:a", "256k", "-movflags", "+faststart", out]);
    for (const i of pieces) rmSync(file(i));
    rmSync(list);
    console.log(`${out} (${length} s) in ${((performance.now() - t0) / 1000).toFixed(0)} s`);
  }
} finally {
  await browser.close();
  await server.close();
  sockets.close();
}
