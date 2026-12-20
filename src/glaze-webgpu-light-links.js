// Light linking on the WebGPU Glaze renderer (#4362). The WebGL2 renderer is the reference (src/light-linking.js): a part carries a bit
// mask in `material.lightMask`, and the shader skips a light whose bit is clear. Bit 0 is the sun, then one bit for each point light,
// spot light and area light, in the order of the environment lists (src/light-link-bits.js). Linking changes what a light adds, not
// what it shadows, so the shadow passes ignore it.
// The mask has 32 bits and a float holds 24, so a part keeps it as two 16 bit halves in one vec4 of its instance record.
import { AREA_FIRST_BIT, POINT_FIRST_BIT, SPOT_FIRST_BIT } from './light-link-bits.js';

/** Float offset of the light link vec4 in an instance record: low half, high half, then dielectric blue and a spare slot. */
export const LIGHT_LINK_INSTANCE_OFFSET = 52;

// The value of ALL_LIGHTS_MASK in src/material-layers.js, kept here so the WebGPU bundle does not import the WebGL2 material code; a test keeps them equal.
export const ALL_LIGHTS = -1;
const HALF_MASK = 0xffff;

/** The two halves of a material's light mask, read the way `materialLayerState` reads it for WebGL2: no mask means every light. */
export function lightLinkValues(material) {
  const mask = material?.lightMask ?? ALL_LIGHTS;
  return [mask & HALF_MASK, (mask >>> 16) & HALF_MASK];
}

export { AREA_FIRST_BIT, POINT_FIRST_BIT, SPOT_FIRST_BIT };

/** WGSL helpers of the lit shader; `link` is the instance's light link vec4. */
export const LIGHT_LINK_WGSL = `
fn lightLinkMask(link: vec4<f32>) -> u32 {
  return u32(link.x) | (u32(link.y) << 16u);
}

fn lightLinked(mask: u32, bit: u32) -> bool {
  return ((mask >> bit) & 1u) != 0u;
}
`;

/** One statement that skips the light at `index` of a local light loop when the part's mask leaves it out. */
export function lightLinkSkipWgsl(firstBit) {
  return `    if (!lightLinked(linkMask, ${firstBit}u + index)) {
      continue;
    }
`;
}
