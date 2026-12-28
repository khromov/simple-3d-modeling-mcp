import type { StressField } from "./types.js";

/**
 * Binary form of a stress field for the viewer: "S3DS", format 1, vertex count,
 * triangle count, then positions (f32 × 3n), displacement (f32 × 3n), stress
 * (f32 × n), usage (f32 × n) and indices (u32 × 3t). Decoded by viewer/src/lib/stress.ts.
 */
export function encodeStressField(field: StressField): Buffer {
  const vertices = field.positions.length / 3;
  const header = Buffer.alloc(16);
  header.write("S3DS", 0, "ascii");
  header.writeUInt32LE(1, 4);
  header.writeUInt32LE(vertices, 8);
  header.writeUInt32LE(field.indices.length / 3, 12);
  const parts = [field.positions, field.displacement, field.stress, field.usage, field.indices];
  return Buffer.concat([header, ...parts.map((a) => Buffer.from(a.buffer, a.byteOffset, a.byteLength))]);
}
