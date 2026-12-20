// The WGSL half of the WebGPU reflection probes (#4363), kept apart from the GPU resources in glaze-webgpu-probes.js so
// glaze-webgpu-shaders.js can import it without a cycle. It mirrors `probeLookupGlsl` in src/probe-glsl.js and the way the
// WebGL2 renderer swaps the specular environment for a probe's room (src/reflection-probes.js).

import { probeEnabledState } from './probe-glsl.js';

/** Frame bind group binding of the probe uniform block. A draw that has no probe binds a block of zeros. */
export const PROBE_BINDING = 10;

/** Bytes of one probe block: two vec4 values. */
export const PROBE_UNIFORM_BYTES = 32;

// `state` holds enabled (0 none, 1 probe, 2 probe with a floor), the rotation cosine and sine, and the highest roughness
// level of the probe's prefiltered map. `floorAt` is the probe position and the floor height, as `probeFloor` in GLSL.
// A probe lights the specular term only: the diffuse light keeps reading the frame's own environment.
export const PROBE_BINDINGS_WGSL = `struct ProbeUniforms {
  state: vec4<f32>,
  floorAt: vec4<f32>,
};
@group(0) @binding(${PROBE_BINDING}) var<uniform> probe: ProbeUniforms;
`;

export const PROBE_FUNCTIONS_WGSL = `fn probeActive() -> bool {
  return probe.state.x > 0.5;
}

fn specularRotation() -> vec2<f32> {
  return select(frame.environmentRotationAndBg.xy, probe.state.yz, probeActive());
}

fn specularIntensity() -> f32 {
  return select(frame.hdrAndEnvironment.z, 1.0, probeActive());
}

fn specularLevelMax() -> f32 {
  return select(frame.hdrAndEnvironment.w, probe.state.w, probeActive());
}

// A probe that knows its floor looks a ray heading down up toward where it meets that floor, seen from the probe, as a
// box-projected cube map does, because the probe sits at the part's centre and not at the shaded point.
fn probeSampleDirection(reflected: vec3<f32>, position: vec3<f32>) -> vec3<f32> {
  if (probe.state.x > 1.5 && reflected.y < -0.01 && position.y > probe.floorAt.w) {
    return normalize(position + reflected * ((probe.floorAt.w - position.y) / reflected.y) - probe.floorAt.xyz);
  }
  return reflected;
}

// The probe's radiance is already the real light, so the surroundings of a scene with no environment divide out the world
// weight they get further down (the probeSurroundings code in src/reflection-probes.js).
fn probeSurroundingsWeight(daylight: f32, worldMode: f32) -> f32 {
  return max(mix(1.0, 0.5 * daylight, worldMode), 0.05);
}
`;

/** The probe map of a part, or null: the field the WebGL2 renderer batches by. */
export function probeMapOf(part) {
  return part?.material?.environmentProbe ?? null;
}

/** The probe block for a probe map: enabled, the rotation, the level count and the floor. Zeros when `probeMap` is null. */
export function packProbeUniforms(probeMap, levelCount, target = new Float32Array(PROBE_UNIFORM_BYTES / 4)) {
  target.fill(0);
  if (!probeMap) return target;
  target[0] = probeEnabledState(probeMap);
  target[1] = Math.cos(probeMap.rotation);
  target[2] = Math.sin(probeMap.rotation);
  target[3] = Math.max(0, levelCount - 1);
  if (probeMap.parallax) target.set(probeMap.parallax, 4);
  return target;
}
