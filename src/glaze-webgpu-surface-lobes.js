// Surface lobes of the WebGPU lit shader: the layers a material draws over its base reflection. Each lobe is a port of the
// WebGL2 function of the same name in src/shaders.js, so the two backends draw the same frame (#4363).
// A lobe keeps its per-part scalars in one vec4 of the instance record. Batches group by geometry and state, not by
// material, so two parts that share a batch can carry different coats.

/** Float offset of the coat vec4 in an instance record: strength, roughness, then dielectric red and green. */
export const COAT_INSTANCE_OFFSET = 44;

/** The material's clearcoat strength and roughness, read the way `materialLayerState` reads them for WebGL2. */
export function coatLobeValues(material) {
  return [material.clearcoat ?? 0, material.clearcoatRoughness ?? 0];
}

/**
 * Clear coat: a second dielectric specular lobe over the base. Light that reflects off it never reaches the base.
 * Mirrors `clearCoatLayer` in src/shaders.js: a fixed reflectance of 0.04, the sun as the only light that gets a highlight,
 * and the surroundings of the frame's lighting mode (environment map, outdoor sky, studio softboxes) for the mirror.
 * It reads `illuminate`, `fresnel`, `studioEnvironment` and `environmentRadiance` of the lit shader.
 */
export const CLEAR_COAT_WGSL = `
fn coatSurroundings(direction: vec3<f32>, roughness: f32) -> vec3<f32> {
  if (frame.hdrAndEnvironment.y > 0.5) {
    return environmentRadiance(direction, roughness * specularLevelMax());
  }
  if (frame.ambientAndWorld.y > 0.5) {
    return mix(frame.fogAndFloor.xyz * 0.8, vec3<f32>(0.20, 0.38, 0.52) * 1.6, smoothstep(-0.15, 0.7, direction.y)) * 0.5 * frame.ambientAndWorld.z;
  }
  return studioEnvironment(direction, roughness);
}

// The highlight takes the key light without its tinted shadow, as WebGL2 does, and its specular joins the blend part's glossy share.
fn clearCoatLayer(
  baseRadiance: vec3<f32>,
  normal: vec3<f32>,
  viewDirection: vec3<f32>,
  visibility: f32,
  coatStrength: f32,
  coatRoughness: f32,
  directSpecularGain: vec3<f32>,
) -> LitContribution {
  let roughness = clamp(coatRoughness, 0.075, 1.0);
  let coatFresnel = fresnel(max(dot(normal, viewDirection), 0.001), vec3<f32>(0.04), 1.0).x * coatStrength;
  let mirror = coatSurroundings(reflect(-viewDirection, normal), roughness) * coatFresnel * frame.ambientAndWorld.x;
  let highlight = illuminate(normal, viewDirection, normalize(frame.lightDirectionAndBias.xyz), frame.keyColorAndFill.xyz * visibility, vec3<f32>(0.04), 1.0, roughness, vec3<f32>(0.04), 1.0, directSpecularGain);
  return LitContribution(baseRadiance * (1.0 - coatFresnel) + mirror + highlight.radiance * coatStrength, highlight.specular);
}
`;

/** The statement the lit shader runs after its lights and before the emission: the coat over everything gathered so far. */
export function clearCoatCallWgsl(wear) {
  return `  if (instance.coatLobe.x > 0.0) {
    let coatTerm = clearCoatLayer(radiance, normal, viewDirection, visibility, instance.coatLobe.x${wear ? ' * coatKept' : ''}, instance.coatLobe.y, directSpecularGain);
    radiance = coatTerm.radiance;
    blendSpecular += coatTerm.specular;
  }
`;
}
