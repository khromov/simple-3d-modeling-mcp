import type { StressField } from "../../../src/lab/types.js";

/** Decodes the binary stress field from GET /lab/stress/:version (encodeStressField in src/lab/field.ts). */
export function decodeStressField(buf: ArrayBuffer): StressField {
  const view = new DataView(buf);
  if (buf.byteLength < 16 || new TextDecoder().decode(new Uint8Array(buf, 0, 4)) !== "S3DS" || view.getUint32(4, true) !== 1) {
    throw new Error("bad stress field");
  }
  const vertices = view.getUint32(8, true);
  const triangles = view.getUint32(12, true);
  let offset = 16;
  const floats = (count: number) => {
    const out = new Float32Array(buf, offset, count);
    offset += count * 4;
    return out;
  };
  const positions = floats(vertices * 3);
  const displacement = floats(vertices * 3);
  const stress = floats(vertices);
  const usage = floats(vertices);
  return { positions, displacement, stress, usage, indices: new Uint32Array(buf, offset, triangles * 3) };
}
