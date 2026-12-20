// Terrain and moss share the noise that shapes water ripples. Water surface batches have their own pipeline.
export function usesGroundDetail(part) {
  return part.material?.tag === 'terrain' || part.material?.moss > 0;
}

// Evaluate derivatives before the unlit early return and per-instance branches.
export const GROUND_FOOTPRINT_WGSL = `
  let terrainPosition = input.worldPosition.xz + input.worldPosition.y * vec2<f32>(0.31, 0.43);
  let terrainWidth = fwidth(terrainPosition);
  let mossFootprint = length(fwidth(input.worldPosition));
`;

export const GROUND_SURFACE_WGSL = `
  if (tag == 5.0) {
    let footprint = max(terrainWidth.x, terrainWidth.y);
    let broad = terrainNoise(terrainPosition * 0.32);
    let ridges = terrainNoise(terrainPosition * 3.2 + vec2<f32>(5.2, 11.7));
    let grains = terrainNoise(terrainPosition * 32.0 + vec2<f32>(17.1, 4.3));
    let ridgeWeight = 1.0 - smoothstep(0.25, 0.8, footprint * 3.2);
    let grainWeight = 1.0 - smoothstep(0.2, 0.7, footprint * 32.0);
    let ridgeColor = 1.0 - abs(ridges.x * 2.0 - 1.0);
    color *= 0.82 + broad.x * 0.26 + (ridgeColor - 0.5) * 0.12 * ridgeWeight + (grains.x - 0.5) * 0.1 * grainWeight;
    let relief = ridges.yz * 0.08 * ridgeWeight + grains.yz * 0.11 * grainWeight;
    let perturbation = vec3<f32>(-relief.x, 0.0, -relief.y);
    normal = normalize(normal + perturbation - normal * dot(perturbation, normal));
    roughness = clamp(roughness + (grains.x - 0.5) * 0.06 * grainWeight, 0.075, 1.0);
  }
  var mossCover = 0.0;
  var mossTone = vec3<f32>(0.0);
  let moss = instance.moss;
  if (moss.x > 0.0) {
    let facing = smoothstep(0.1, 0.7, normal.y);
    let position = input.worldPosition.xz * 6.0 + input.worldPosition.y * vec2<f32>(2.3, -1.7);
    let patches = terrainNoise(position).x * 0.6 + terrainNoise(position * 2.7 + 5.1).x * 0.4;
    let threshold = 1.0 - moss.x;
    mossCover = facing * smoothstep(threshold - 0.035, threshold + 0.035, patches);
    let mossSoft = facing * smoothstep(threshold - 0.22, threshold + 0.18, patches);
    let cushion = terrainNoise(input.worldPosition.xz * 40.0 + input.worldPosition.y * 13.0);
    let cushionDetail = 1.0 - smoothstep(0.004, 0.03, mossFootprint);
    let cushionTilt = vec3<f32>(-cushion.y, 0.0, -cushion.z) * 0.07 * mossSoft * cushionDetail;
    normal = normalize(normal + cushionTilt - normal * dot(cushionTilt, normal));
    mossTone = moss.yzw * (0.7 + 0.6 * cushion.x);
    color = mix(color, mossTone, mossCover);
    roughness = mix(roughness, 1.0, mossCover);
    metallic = mix(metallic, 0.0, mossCover);
  }
`;

export const MOSS_LIGHT_WGSL = `
  if (mossCover > 0.001) {
    let response = keyColor / mix(vec3<f32>(5.2, 4.7, 4.1), vec3<f32>(3.7, 3.4, 2.9), worldMode) * mix(daylight, 1.0, worldMode);
    let sheen = pow(1.0 - clamp(dot(normal, viewDirection), 0.0, 1.0), 4.0);
    let wrap = max(dot(normal, normalize(lightDirection)) + 0.5, 0.0) / 1.5;
    radiance += mossTone * (sheen * 0.8 + wrap * 0.35) * response * visibility * mossCover;
  }
`;
