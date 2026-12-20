import { MAX_AREA_LIGHTS, MAX_SPOT_LIGHTS } from './light-limits.js';
import { PROFILE_SAMPLE_COUNT, profileSamples, resolveIesProfile } from './light-profile.js';

export const PROFILE_FLOATS = (MAX_SPOT_LIGHTS + MAX_AREA_LIGHTS) * PROFILE_SAMPLE_COUNT;

export function supportsLightProfile(light) {
  if (light?.castShadow === true) return false;
  if (light?.ies === undefined) return true;
  try {
    resolveIesProfile(light.ies);
    return true;
  } catch {
    return false;
  }
}

// WebGL2 reserves the first rows for spots and starts area lights after the last possible spot.
// A negative first sample skips the angular lookup. Zero is a valid sample on a dark axis.
function writeRows(floats, offset, lights) {
  for (const light of lights ?? []) {
    if (light.ies === undefined) floats[offset] = -1;
    else floats.set(profileSamples(resolveIesProfile(light.ies)), offset);
    offset += PROFILE_SAMPLE_COUNT;
  }
}

export function writeLightProfiles(floats, offset, environment) {
  writeRows(floats, offset, environment.spotLights);
  writeRows(floats, offset + MAX_SPOT_LIGHTS * PROFILE_SAMPLE_COUNT, environment.areaLights);
}

export const PROFILE_TABLE_WGSL = `  profiles: array<vec4<f32>, ${PROFILE_FLOATS / 4}>,
`;

export const PROFILE_GAIN_WGSL = `
fn profileSample(index: u32) -> f32 {
  return frame.profiles[index >> 2u][index & 3u];
}

fn lightProfileGain(row: u32, cosine: f32) -> f32 {
  let start = row * ${PROFILE_SAMPLE_COUNT}u;
  if (profileSample(start) < 0.0) { return 1.0; }
  if (cosine <= 0.0) { return 0.0; }
  let position = acos(min(cosine, 1.0)) * ${((PROFILE_SAMPLE_COUNT - 1) / (Math.PI / 2)).toFixed(7)};
  let lower = min(u32(position), ${PROFILE_SAMPLE_COUNT - 1}u);
  let upper = min(lower + 1u, ${PROFILE_SAMPLE_COUNT - 1}u);
  return mix(profileSample(start + lower), profileSample(start + upper), fract(position));
}
`;
