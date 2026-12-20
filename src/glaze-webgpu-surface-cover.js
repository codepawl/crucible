// Surface cover on WebGPU (#4363): procedural snow, dust or moss layered over a material by slope, normalY or world height.
// Mirrors src/surface-cover.js so both backends share the exact lattice hash, octave fade, hole reach and smoothstep width.
import { isWebGpuGlass } from './glaze-webgpu-glass.js';
import {
  SURFACE_COVER_FILTER_CAP,
  SURFACE_COVER_HOLE_REACH,
  SURFACE_COVER_OCTAVE,
  SURFACE_COVER_OCTAVE_FADE,
  normalizeSurfaceCover,
  surfaceCoverUniformValues,
} from './surface-cover.js';

/** The three vec4 uniforms of a surface cover, appended to the batch's clip uniform block. */
export const SURFACE_COVER_FIELDS_WGSL = `
  coverShape: vec4<f32>,
  coverNoise: vec4<f32>,
  coverLook: vec4<f32>,`;

/** Validated refusal for material.surfaceCover on WebGPU, or null when WebGPU draws it identically to WebGL2. */
export function surfaceCoverRefusal(part) {
  const material = part?.material;
  const cover = material?.surfaceCover;
  if (cover === undefined || cover === null) return null;
  if (isWebGpuGlass(material)) return 'surface cover on transmissive glass requires WebGL2 (#4363)';
  try {
    normalizeSurfaceCover(cover);
  } catch {
    return 'surfaceCover requires valid surface cover settings (#4363)';
  }
  return null;
}

/** Batch key for material.surfaceCover so distinct covers never share a uniform block. */
export function surfaceCoverKeyOf(material) {
  if (!material?.surfaceCover) return '';
  return JSON.stringify(material.surfaceCover);
}

/** Twelve floats [shape, noise, look] for the batch uniform block, or null when the material has no cover. */
export function surfaceCoverBlock(cover) {
  if (!cover) return null;
  const normalized = normalizeSurfaceCover(cover);
  const { shape, noise, look } = surfaceCoverUniformValues(normalized);
  return [...shape, ...noise, ...look];
}

export const SURFACE_COVER_FUNCTIONS_WGSL = `
fn coverCellHash(cell: vec3<f32>) -> f32 {
  let lattice = vec3<u32>(vec3<i32>(floor(cell)) + vec3<i32>(32768));
  var bits = (lattice.x * 1597334673u) ^ (lattice.y * 3812015801u) ^ (lattice.z * 2798796415u);
  bits = (bits ^ (bits >> 16u)) * 2246822519u;
  bits = (bits ^ (bits >> 13u)) * 3266489917u;
  bits ^= bits >> 16u;
  return f32(bits >> 8u) / 16777215.0;
}

fn coverNoise(position: vec3<f32>) -> f32 {
  let cell = floor(position);
  var blend = fract(position);
  blend = blend * blend * (3.0 - 2.0 * blend);
  let low = mix(
    mix(coverCellHash(cell), coverCellHash(cell + vec3<f32>(1.0, 0.0, 0.0)), blend.x),
    mix(coverCellHash(cell + vec3<f32>(0.0, 1.0, 0.0)), coverCellHash(cell + vec3<f32>(1.0, 1.0, 0.0)), blend.x),
    blend.y,
  );
  let high = mix(
    mix(coverCellHash(cell + vec3<f32>(0.0, 0.0, 1.0)), coverCellHash(cell + vec3<f32>(1.0, 0.0, 1.0)), blend.x),
    mix(coverCellHash(cell + vec3<f32>(0.0, 1.0, 1.0)), coverCellHash(cell + vec3<f32>(1.0, 1.0, 1.0)), blend.x),
    blend.y,
  );
  return mix(low, high, blend.z);
}

fn coverOctaveFade(cellsPerPixel: f32) -> f32 {
  return 1.0 - smoothstep(${SURFACE_COVER_OCTAVE_FADE.fullBelow}, ${SURFACE_COVER_OCTAVE_FADE.goneAbove}, cellsPerPixel);
}
`;

/** Uniform-control-flow derivatives for surfaceCover, placed before any early returns in fragmentMain. */
export const SURFACE_COVER_FOOTPRINT_WGSL = `  let coverUp = normalize(input.worldNormal).y;
  let coverSignal = select(
    select(
      (input.worldPosition.y - clip.coverNoise.z) / (clip.coverNoise.w - clip.coverNoise.z),
      0.5 + 0.5 * clamp(coverUp, -1.0, 1.0),
      clip.coverShape.x < 1.5,
    ),
    1.0 - acos(clamp(coverUp, -1.0, 1.0)) / 1.5707963,
    clip.coverShape.x < 0.5,
  );
  let coverSignalWidth = fwidth(coverSignal);
  let coverPoint = input.worldPosition * clip.coverNoise.x + vec3<f32>(clip.coverNoise.y);
  let coverFootprint = length(fwidth(coverPoint));
`;

/** Fragment shader step matching SURFACE_COVER_SURFACE in src/surface-cover.js. */
export function surfaceCoverSurfaceWgsl(hasWear) {
  return `${hasWear ? '' : '  var coatKept = 1.0;\n'}  if (clip.coverShape.x > -0.5) {
    let coverWidth = max(clip.coverShape.z, min(0.5 * coverSignalWidth, ${SURFACE_COVER_FILTER_CAP} * clip.coverShape.z));
    var coverBroken = coverSignal;
    if (clip.coverShape.w > 0.0) {
      let coverBreak = ${SURFACE_COVER_OCTAVE.firstWeight} * mix(0.5, coverNoise(coverPoint), coverOctaveFade(coverFootprint))
        + ${SURFACE_COVER_OCTAVE.secondWeight} * mix(0.5, coverNoise(coverPoint * ${SURFACE_COVER_OCTAVE.ratio} + vec3<f32>(${SURFACE_COVER_OCTAVE.shift}.0)), coverOctaveFade(coverFootprint * ${SURFACE_COVER_OCTAVE.ratio}));
      let coverOffset = clip.coverShape.w * (coverBreak - 0.5);
      coverBroken += select(coverOffset, coverOffset * (1.0 - smoothstep(0.0, ${SURFACE_COVER_HOLE_REACH}, max(coverSignal - clip.coverShape.y, 0.0))), coverOffset < 0.0);
    }
    let covered = smoothstep(clip.coverShape.y - coverWidth, clip.coverShape.y + coverWidth, coverBroken);
    color = mix(color, clip.coverLook.rgb, covered);
    metallic *= 1.0 - covered;
    roughness = clamp(mix(roughness, clip.coverLook.w, covered), 0.075, 1.0);
    coatKept *= 1.0 - covered;
  }
`;
}
