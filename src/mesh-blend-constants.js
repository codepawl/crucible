// Pure constants and validation shared by WebGL2 (src/mesh-blend.js) and WebGPU (src/glaze-webgpu-mesh-blend.js).
// No WebGL or shader-registry imports so the WebGPU path never pulls in WebGL2 shader hooks.

export const MESH_BLEND_LIMITS = Object.freeze({ radius: Object.freeze([0.005, 2]) });
export const MESH_BLEND_TAPS = Object.freeze({ count: 24, angleStep: 2.39996323 });
export const MESH_BLEND_MAXIMUM_PIXEL_RADIUS = 40;
export const MESH_BLEND_TABLE_WIDTH = 1024;
// What scene_capabilities reports: one line, since every byte there is paid on each call. The limits are in the docs.
export const MESH_BLEND_CAPABILITIES = 'nodes[].blend {radius: metres 0.005-2} softens seams; needs depth; docs/mesh-blend.md';

/** Golden-angle spiral offsets and distance weights for the seam blend shader. */
export function meshBlendSpiralTaps() {
  return Array.from({ length: MESH_BLEND_TAPS.count }, (unused, index) => {
    const fraction = Math.sqrt((index + 0.5) / MESH_BLEND_TAPS.count);
    const angle = index * MESH_BLEND_TAPS.angleStep;
    return [Math.cos(angle) * fraction, Math.sin(angle) * fraction, 1 - fraction];
  });
}

/** Checks a part's `blend` option and returns it normalized: { radius } in metres. */
export function normalizeBlend(input) {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    throw new TypeError('blend must be an object such as { "radius": 0.15 }.');
  }
  for (const key of Object.keys(input)) {
    if (key !== 'radius') throw new RangeError(`blend has no field ${key}. Fix: use { "radius": metres }.`);
  }
  const [minimum, maximum] = MESH_BLEND_LIMITS.radius;
  if (typeof input.radius !== 'number' || !(input.radius >= minimum && input.radius <= maximum)) {
    throw new RangeError(`blend.radius must be a number of metres between ${minimum} and ${maximum}.`);
  }
  return { radius: input.radius };
}

/**
 * The radius each object ID mixes over, indexed by ID (slot 0 is the background): the parts the ID pass numbers in order.
 * A part's own `blend` wins; `radii` maps a part name to a radius for hosts whose parts do not carry the option (a recipe's nodes).
 */
export function blendRadiusTable(parts, radii = new Map()) {
  const table = new Float32Array(parts.length + 1);
  parts.forEach((part, index) => {
    table[index + 1] = part.blend?.radius ?? radii.get(part.name) ?? 0;
  });
  return table;
}
