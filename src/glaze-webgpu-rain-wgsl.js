// WGSL shaders for WebGPU camera-local rain streaks and ground splashes (#4363), matching src/rain.js.

function clipPositionWgsl(reversedDepth, eyeExpression) {
  if (reversedDepth) {
    return `let clipPosition = rain.viewProjection * vec4<f32>(worldPosition - ${eyeExpression}, 1.0);`;
  }
  return `var clipPosition = rain.viewProjection * vec4<f32>(worldPosition, 1.0);
  clipPosition.z = 0.5 * (clipPosition.z + clipPosition.w);`;
}

/** WGSL source for camera-facing rain streaks (matches STREAK_VERTEX / STREAK_FRAGMENT in src/rain.js). */
export function createWebGpuRainStreakShader({ reversedDepth = false } = {}) {
  return `struct RainStreakUniforms {
  viewProjection: mat4x4<f32>,
  eyeAndTime: vec4<f32>,
  anchorAndSpeed: vec4<f32>,
  volumeAndLength: vec4<f32>,
  windAndWidth: vec4<f32>,
  colorAndOpacity: vec4<f32>,
};

@group(0) @binding(0) var<uniform> rain: RainStreakUniforms;

struct StreakVertexInput {
  @location(0) corner: vec2<f32>,
  @location(1) instanceSeed: vec4<f32>,
};

struct StreakVertexOutput {
  @builtin(position) clipPosition: vec4<f32>,
  @location(0) quadUv: vec2<f32>,
  @location(1) streakAlpha: f32,
};

@vertex
fn vertexMain(input: StreakVertexInput) -> StreakVertexOutput {
  let eye = rain.eyeAndTime.xyz;
  let time = rain.eyeAndTime.w;
  let anchor = rain.anchorAndSpeed.xyz;
  let speed = rain.anchorAndSpeed.w;
  let volume = rain.volumeAndLength.xyz;
  let streakLength = rain.volumeAndLength.w;
  let wind = rain.windAndWidth.xy;
  let streakWidth = rain.windAndWidth.z;

  let velocity = vec3<f32>(wind.x, -speed, wind.y);
  let wrapped = fract(input.instanceSeed.xyz + (velocity * time - anchor) / volume) - vec3<f32>(0.5);
  let baseWorld = anchor + wrapped * volume;

  let fallDirection = normalize(velocity);
  let toEye = eye - baseWorld;
  let eyeDistance = length(toEye);
  let rawSide = cross(toEye, fallDirection);
  let sideLength = length(rawSide);
  let sideDirection = select(vec3<f32>(1.0, 0.0, 0.0), rawSide / sideLength, sideLength > 1e-4);

  let dropLength = streakLength * mix(0.75, 1.3, input.instanceSeed.w);
  let dropWidth = streakWidth * mix(0.8, 1.25, input.instanceSeed.w);
  let worldPosition = baseWorld + sideDirection * (input.corner.x * dropWidth) + fallDirection * (input.corner.y * dropLength);

  let edgeDistance = vec3<f32>(0.5) - abs(wrapped);
  let volumeFade = clamp(min(min(edgeDistance.x, edgeDistance.y), edgeDistance.z) * 6.0, 0.0, 1.0);
  let nearFade = smoothstep(0.65, 2.4, eyeDistance);

  ${clipPositionWgsl(reversedDepth, 'eye')}
  var output: StreakVertexOutput;
  output.clipPosition = clipPosition;
  output.quadUv = input.corner;
  output.streakAlpha = volumeFade * nearFade * mix(0.55, 1.0, input.instanceSeed.w);
  return output;
}

@fragment
fn fragmentMain(input: StreakVertexOutput) -> @location(0) vec4<f32> {
  let across = 1.0 - abs(input.quadUv.x * 2.0);
  let along = smoothstep(0.0, 0.25, input.quadUv.y) * (1.0 - smoothstep(0.35, 1.0, input.quadUv.y));
  let alpha = across * across * along * input.streakAlpha * rain.colorAndOpacity.w;
  if (alpha <= 0.002) {
    discard;
  }
  return vec4<f32>(rain.colorAndOpacity.rgb, alpha);
}
`;
}

/** WGSL source for horizontal ground splash rings (matches SPLASH_VERTEX / SPLASH_FRAGMENT in src/rain.js). */
export function createWebGpuRainSplashShader({ reversedDepth = false } = {}) {
  return `struct RainSplashUniforms {
  viewProjection: mat4x4<f32>,
  eyeAndGround: vec4<f32>,
  anchorAndVolume: vec4<f32>,
  timing: vec4<f32>,
  colorAndOpacity: vec4<f32>,
};

@group(0) @binding(0) var<uniform> rain: RainSplashUniforms;

struct SplashVertexInput {
  @location(0) corner: vec2<f32>,
  @location(1) splashSeed: vec3<f32>,
};

struct SplashVertexOutput {
  @builtin(position) clipPosition: vec4<f32>,
  @location(0) splashUv: vec2<f32>,
  @location(1) splashPhase: f32,
};

fn hashCycle(seedPair: vec2<f32>, cycle: f32) -> vec2<f32> {
  let first = fract(sin(dot(seedPair + vec2<f32>(cycle * 0.137, cycle * 0.293), vec2<f32>(12.9898, 78.233))) * 43758.5453);
  let second = fract(sin(dot(seedPair + vec2<f32>(cycle * 0.419, cycle * 0.181), vec2<f32>(93.989, 67.345))) * 24634.6345);
  return vec2<f32>(first, second);
}

@vertex
fn vertexMain(input: SplashVertexInput) -> SplashVertexOutput {
  let groundHeight = rain.eyeAndGround.w;
  let anchorXz = rain.anchorAndVolume.xy;
  let volumeXz = rain.anchorAndVolume.zw;
  let time = rain.timing.x;
  let splashRate = rain.timing.y;
  let splashCycles = rain.timing.z;

  let timeline = time * splashRate + input.splashSeed.z;
  let cycle = floor(timeline);
  let age = timeline - cycle;
  let wrappedCycle = select(cycle, cycle - splashCycles * floor(cycle / splashCycles), splashCycles > 0.0);
  let jitter = hashCycle(input.splashSeed.xy, wrappedCycle);
  let wrapped = fract(mix(input.splashSeed.xy, jitter, 0.65) - anchorXz / volumeXz) - vec2<f32>(0.5);
  let worldXz = anchorXz + wrapped * volumeXz;

  let radius = mix(0.03, 0.19, age);
  let worldPosition = vec3<f32>(worldXz.x + input.corner.x * radius * 2.0, groundHeight + 0.008, worldXz.y + input.corner.y * radius * 2.0);
  ${clipPositionWgsl(reversedDepth, 'rain.eyeAndGround.xyz')}
  var output: SplashVertexOutput;
  output.clipPosition = clipPosition;
  output.splashUv = input.corner * 2.0;
  output.splashPhase = age;
  return output;
}

@fragment
fn fragmentMain(input: SplashVertexOutput) -> @location(0) vec4<f32> {
  let radial = length(input.splashUv);
  if (radial > 1.0) {
    discard;
  }
  let ringTarget = mix(0.28, 0.85, input.splashPhase);
  let ringDelta = (radial - ringTarget) * 10.0;
  let ring = exp(-(ringDelta * ringDelta));
  let envelope = sin(3.14159265 * input.splashPhase) * (1.0 - input.splashPhase * 0.6);
  let centerGlow = exp(-radial * radial * 9.0) * 0.25 * (1.0 - input.splashPhase);
  let alpha = (ring * 0.55 + centerGlow) * envelope * rain.colorAndOpacity.w;
  if (alpha <= 0.002) {
    discard;
  }
  return vec4<f32>(rain.colorAndOpacity.rgb, alpha);
}
`;
}
