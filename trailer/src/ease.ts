/** Small animation helpers. Everything in the film is a pure function of time, so any frame can be rendered on its own. */

export const clamp = (x: number, a = 0, b = 1) => Math.min(b, Math.max(a, x));
export const lerp = (a: number, b: number, k: number) => a + (b - a) * k;
/** 0 to 1 while t goes from a to b. */
export const seg = (t: number, a: number, b: number) => clamp((t - a) / (b - a));

export const inOut = (x: number) => x * x * x * (x * (x * 6 - 15) + 10);
export const outCubic = (x: number) => 1 - (1 - x) ** 3;
export const outQuint = (x: number) => 1 - (1 - x) ** 5;
export const inCubic = (x: number) => x ** 3;
export const inQuad = (x: number) => x * x;
export const outBack = (x: number, s = 1.7) => 1 + (s + 1) * (x - 1) ** 3 + s * (x - 1) ** 2;

/** Goes from 0 to 1 and swings around it: `t` in seconds, `freq` in swings per second. */
export const spring = (t: number, freq = 2.6, decay = 7) => (t <= 0 ? 0 : 1 - Math.exp(-decay * t) * Math.cos(2 * Math.PI * freq * t));

/** A knock that dies away: 0 before `t` = 0. */
export const thump = (t: number, freq = 5, decay = 9) => (t <= 0 ? 0 : Math.exp(-decay * t) * Math.sin(2 * Math.PI * freq * t));

/** Height (1 = start) of something dropped at t = 0 that lands at t = 1 and bounces twice. */
export function bounce(t: number, e = 0.35): number {
  if (t <= 0) return 1;
  if (t < 1) return 1 - t * t;
  let start = 1, v = e;
  for (let i = 0; i < 3; i++) {
    const x = (t - start) / (2 * v);
    if (x < 1) return 4 * v * v * x * (1 - x);
    start += 2 * v;
    v *= e;
  }
  return 0;
}

/** Fixed pseudo-random numbers, the same in every frame. */
export const hash = (n: number) => {
  const x = Math.sin(n * 127.1 + 11.7) * 43758.5453;
  return x - Math.floor(x);
};
