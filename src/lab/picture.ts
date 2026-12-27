/** Draws a force test result for the AI: the bent part, coloured by how close each spot is to breaking. */

import type { Mesh } from "../geometry/mesh.js";
import { computeStats } from "../geometry/stats.js";
import { drawText, GLYPH_H, textWidth } from "../rendering/bitmap-font.js";
import type { CameraSpec, Projection } from "../rendering/camera.js";
import { encodePng } from "../rendering/png.js";
import { renderMesh, THEME } from "../rendering/software-renderer.js";
import { bendScale, BREAKS_COLOR, loadColor, loadScale } from "./colors.js";
import type { StressField, StressResult } from "./types.js";

/** The field as a plain mesh: moved by `exaggeration` times the real deflection, one colour per triangle. */
export function fieldMesh(field: StressField, exaggeration: number, scale: number): Mesh {
  const { positions, displacement, indices, usage } = field;
  const moved = new Float32Array(positions.length);
  for (let i = 0; i < moved.length; i++) moved[i] = positions[i] + exaggeration * displacement[i];
  const triangles = indices.length / 3;
  const colors = new Uint8Array(triangles * 4);
  for (let t = 0; t < triangles; t++) {
    const mean = (usage[indices[t * 3]] + usage[indices[t * 3 + 1]] + usage[indices[t * 3 + 2]]) / 3;
    colors.set([...loadColor(mean, scale), 255], t * 4);
  }
  return { positions: moved, indices, colors };
}

const LEGEND_W = 220;
const LEGEND_H = 12;
const MARGIN = 16;

export function renderStressPng(
  result: StressResult,
  opts: { camera: CameraSpec; projection: Projection; width: number; height: number },
): { png: Uint8Array; exaggeration: number } {
  const { field, summary } = result;
  const { size } = computeStats({ positions: field.positions, indices: field.indices });
  const exaggeration = bendScale(summary.maxDeflection.value, Math.hypot(...size));
  const peak = summary.safetyFactor.value > 0 ? 1 / summary.safetyFactor.value : 0;
  const scale = loadScale(peak);
  const { width, height } = opts;
  const text = width >= 512 ? 2 : 1;
  const line = GLYPH_H * text;
  const legendTop = height - MARGIN - line - 6 - LEGEND_H;

  const image = renderMesh(fieldMesh(field, exaggeration, scale), {
    ...opts,
    edges: false, // the display mesh is finely divided; creases are carried by the shading
    // The axis gizmo sits bottom left, so the legend goes bottom right.
    keepClear: [
      { x: 0, y: 0, width: width, height: MARGIN + line * 2 + 10 },
      { x: width - LEGEND_W - MARGIN * 2, y: legendTop - line - 10, width: LEGEND_W + MARGIN * 2, height: height - legendTop + line + 10 },
    ],
  });

  const draw = (x: number, y: number, s: string) => drawText(image.rgba, width, height, 4, x, y, s, text, THEME.label);
  draw(MARGIN, MARGIN, exaggeration === 1 ? "bending at real size" : `bending drawn ${exaggeration}×`);
  const left = width - MARGIN - LEGEND_W;
  draw(left, legendTop - line - 6, "load / strength");
  const breaks = peak > 1;
  // The last stretch of the bar shows the "breaks" colour when some of the part is past its strength.
  const ramp = breaks ? LEGEND_W - 40 : LEGEND_W;
  for (let x = 0; x < LEGEND_W; x++) {
    const color = x < ramp ? loadColor((x / (ramp - 1)) * scale, scale) : BREAKS_COLOR;
    for (let y = 0; y < LEGEND_H; y++) image.rgba.set([...color, 255], ((legendTop + y) * width + left + x) * 4);
  }
  const labelY = legendTop + LEGEND_H + 6;
  draw(left, labelY, "0%");
  if (breaks) draw(left + LEGEND_W - textWidth("breaks", text), labelY, "breaks");
  else draw(left + LEGEND_W - textWidth(`${scale * 100}%`, text), labelY, `${scale * 100}%`);
  return { png: encodePng(image.rgba, width, height), exaggeration };
}
