export const TERRAIN_NOISE_WGSL = `
fn terrainHash(position: vec2<f32>) -> f32 {
  var seed = fract(vec3<f32>(position.x, position.y, position.x) * 0.1031);
  seed += vec3<f32>(dot(seed, seed.yzx + vec3<f32>(33.33)));
  return fract((seed.x + seed.y) * seed.z);
}

fn terrainNoise(position: vec2<f32>) -> vec3<f32> {
  let cell = floor(position);
  let fraction = fract(position);
  let blend = fraction * fraction * (3.0 - 2.0 * fraction);
  let derivative = 6.0 * fraction * (1.0 - fraction);
  let lowerLeft = terrainHash(cell);
  let lowerRight = terrainHash(cell + vec2<f32>(1.0, 0.0));
  let upperLeft = terrainHash(cell + vec2<f32>(0.0, 1.0));
  let upperRight = terrainHash(cell + vec2<f32>(1.0, 1.0));
  let lower = mix(lowerLeft, lowerRight, blend.x);
  let upper = mix(upperLeft, upperRight, blend.x);
  return vec3<f32>(
    mix(lower, upper, blend.y),
    mix(lowerRight - lowerLeft, upperRight - upperLeft, blend.y) * derivative.x,
    (upper - lower) * derivative.y,
  );
}

`;
