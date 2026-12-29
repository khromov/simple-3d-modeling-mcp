import "@fontsource-variable/jost";
import "@fontsource/ibm-plex-mono/400.css";
import "@fontsource/ibm-plex-mono/500.css";
import { Object3D, Scene } from "three";
import track from "../../velvet_geometry.mp3?url";
import { createFilm, DURATION, type FilmData } from "./film.js";
import { createStill } from "./og.js";
import { FilmRenderer, FPS } from "./render.js";
import { MONO, SANS } from "./theme.js";

Object3D.DEFAULT_UP.set(0, 0, 1);

/** The drop of the track (8.122 s in) falls on 4.0 s of the film. */
const TRACK_START = 4.122;

declare global {
  interface Window {
    trailer: { frames: number; fps: number; /** Renders a frame and returns it as I420. */ frame(time: number, samples: number): Uint8Array; ready: boolean };
    /** Only with ?og: renders the picture for links to the website and returns it as the data URL of a PNG. */
    still?(samples: number): string;
  }
}

const json = async (name: string) => (await fetch(`/data/${name}.json`)).json();

async function start() {
  const [models, letters, stress, table, cards, stressField] = await Promise.all([
    json("models"), json("letters"), json("stress"), json("table"), json("cards"), fetch("/data/stress.bin").then((r) => r.arrayBuffer()),
    ...[450, 500, 560, 600, 650].map((w) => document.fonts.load(`${w} 20px ${SANS}`)), document.fonts.load(`500 20px ${MONO}`), document.fonts.load(`400 20px ${MONO}`),
  ]);
  const canvas = document.querySelector<HTMLCanvasElement>("#film")!;
  const scene = new Scene();
  const renderer = new FilmRenderer(canvas, scene);
  const data = { models, letters, stress, table, cards, stressField } as FilmData;
  if (new URLSearchParams(location.search).has("og")) {
    const { camera, update } = createStill(renderer, scene, data);
    window.still = (samples) => { renderer.frame(scene, camera, 0, samples, update); return canvas.toDataURL("image/png"); };
    return;
  }
  const film = createFilm(renderer, scene, data);
  const draw = (t: number, samples: number) => renderer.frame(scene, film.camera, t, samples, film.update);

  window.trailer = {
    frames: DURATION * FPS, fps: FPS, ready: true,
    frame: (time, samples) => renderer.frame(scene, film.camera, time, samples, film.update, true),
  };
  if (new URLSearchParams(location.search).has("record")) {
    document.body.classList.add("recording");
    return;
  }

  // Preview with sound: space plays, the slider and the arrow keys move.
  const audio = new Audio(track), seek = document.querySelector<HTMLInputElement>("#seek")!, label = document.querySelector("#time")!, play = document.querySelector<HTMLButtonElement>("#play")!;
  let time = Number(new URLSearchParams(location.search).get("t") ?? 0), playing = false, shown = -1;
  const toggle = () => {
    playing = !playing;
    if (playing) { if (time >= DURATION - 0.05) time = 0; audio.currentTime = TRACK_START + time; void audio.play(); } else audio.pause();
    play.textContent = playing ? "Pause" : "Play";
  };
  play.onclick = toggle;
  seek.oninput = () => { time = Number(seek.value); audio.currentTime = TRACK_START + time; };
  addEventListener("keydown", (e) => {
    if (e.key === " ") { e.preventDefault(); toggle(); }
    if (e.key === "ArrowRight") time += 1 / FPS;
    if (e.key === "ArrowLeft") time -= 1 / FPS;
  });
  renderer.renderer.setAnimationLoop(() => {
    if (playing) time = audio.currentTime - TRACK_START;
    if (time >= DURATION && playing) { time = DURATION - 0.01; toggle(); }
    time = Math.min(DURATION, Math.max(0, time));
    if (time === shown) return;
    draw((shown = time), playing ? 2 : 12);
    seek.value = String(time);
    label.textContent = time.toFixed(2);
  });
}

void start();
