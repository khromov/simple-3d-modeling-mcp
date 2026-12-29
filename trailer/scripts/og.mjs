#!/usr/bin/env node
/** Renders src/og.ts, the picture for links to the website: 1200×630 → ../docs/og.jpg. */

import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { createServer } from "vite";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), ".."), OUT = join(ROOT, "../docs/og.jpg");

const server = await createServer({ root: ROOT, logLevel: "error", server: { port: 0, hmr: false, watch: null } });
await server.listen();
const browser = await chromium.launch({ channel: "chrome", headless: true, args: ["--use-angle=metal", "--ignore-gpu-blocklist"] });
try {
  const page = await browser.newPage();
  page.on("pageerror", (e) => console.error("[page]", e.stack ?? e.message));
  await page.goto(`http://localhost:${server.httpServer.address().port}/?og`);
  await page.waitForFunction(() => window.still, undefined, { timeout: 60_000 });
  const png = await page.evaluate(() => window.still(256));
  // The film's 16:9 is a little higher than the 1.91:1 that link previews have.
  execFileSync("ffmpeg", ["-v", "error", "-y", "-i", "-", "-vf", "crop=1920:1008,scale=1200:630:flags=lanczos,format=yuvj444p", "-q:v", "3", OUT], { input: Buffer.from(png.split(",")[1], "base64") });
  console.log(OUT);
} finally {
  await browser.close();
  await server.close();
}
