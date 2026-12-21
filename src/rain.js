// Camera-local falling rain streaks, ground splashes and optional wet-surface pairing (#3230).
// Kept out of the core bundle as `@codepawlhq/crucible/addons/rain` and purely deterministic for any time and camera.
import { compileProgram } from './gl-program.js';
import {
  RAIN_DEFAULTS,
  RAIN_LIMITS,
  generateRainSeedData,
  generateSplashSeedData,
  resolveRain,
  resolveRainConfig,
  sampleRainIntensity,
} from './rain-config.js';
import { loopSecondsOf, loopRainMotion, RAIN_SPLASH_RATE } from './seamless-loop.js';

export {
  RAIN_DEFAULTS,
  RAIN_LIMITS,
  generateRainSeedData,
  generateSplashSeedData,
  resolveRain,
  sampleRainIntensity,
};

const QUAD_CORNERS = new Float32Array([-0.5, 0, 0.5, 0, -0.5, 1, 0.5, 1]);
const SPLASH_CORNERS = new Float32Array([-0.5, -0.5, 0.5, -0.5, -0.5, 0.5, 0.5, 0.5]);
const QUAD_INDICES = new Uint16Array([0, 1, 2, 2, 1, 3]);

const STREAK_VERTEX = `#version 300 es
precision highp float;
layout(location = 0) in vec2 corner;
layout(location = 1) in vec4 instanceSeed;

uniform mat4 viewProjection;
uniform vec3 eye;
uniform vec3 anchor;
uniform vec3 volume;
uniform vec2 wind;
uniform float time;
uniform float speed;
uniform float streakLength;
uniform float streakWidth;

out vec2 quadUv;
out float streakAlpha;

void main() {
  vec3 velocity = vec3(wind.x, -speed, wind.y);
  vec3 wrapped = fract(instanceSeed.xyz + (velocity * time - anchor) / volume) - 0.5;
  vec3 baseWorld = anchor + wrapped * volume;

  vec3 fallDirection = normalize(velocity);
  vec3 toEye = eye - baseWorld;
  float eyeDistance = length(toEye);
  vec3 rawSide = cross(toEye, fallDirection);
  float sideLength = length(rawSide);
  vec3 sideDirection = sideLength > 1e-4 ? rawSide / sideLength : vec3(1.0, 0.0, 0.0);

  float dropLength = streakLength * mix(0.75, 1.3, instanceSeed.w);
  float dropWidth = streakWidth * mix(0.8, 1.25, instanceSeed.w);
  vec3 worldPosition = baseWorld + sideDirection * (corner.x * dropWidth) + fallDirection * (corner.y * dropLength);

  vec3 edgeDistance = 0.5 - abs(wrapped);
  float volumeFade = clamp(min(min(edgeDistance.x, edgeDistance.y), edgeDistance.z) * 6.0, 0.0, 1.0);
  float nearFade = smoothstep(0.65, 2.4, eyeDistance);

  quadUv = corner;
  streakAlpha = volumeFade * nearFade * mix(0.55, 1.0, instanceSeed.w);
  gl_Position = viewProjection * vec4(worldPosition, 1.0);
}`;

const STREAK_FRAGMENT = `#version 300 es
precision highp float;
in vec2 quadUv;
in float streakAlpha;

uniform vec3 rainColor;
uniform float opacity;

out vec4 fragmentColor;

void main() {
  float across = 1.0 - abs(quadUv.x * 2.0);
  float along = smoothstep(0.0, 0.25, quadUv.y) * smoothstep(1.0, 0.35, quadUv.y);
  float alpha = across * across * along * streakAlpha * opacity;
  if (alpha <= 0.002) discard;
  fragmentColor = vec4(rainColor, alpha);
}`;

const SPLASH_VERTEX = `#version 300 es
precision highp float;
layout(location = 0) in vec2 corner;
layout(location = 1) in vec3 splashSeed;

uniform mat4 viewProjection;
uniform vec2 anchorXz;
uniform vec2 volumeXz;
uniform float groundHeight;
uniform float time;
// Splash cycles per second, and with a seamless loop the cycles in one loop (0 without), so the splash pattern repeats.
uniform float splashRate;
uniform float splashCycles;

out vec2 splashUv;
out float splashPhase;

vec2 hashCycle(vec2 seedPair, float cycle) {
  float first = fract(sin(dot(seedPair + vec2(cycle * 0.137, cycle * 0.293), vec2(12.9898, 78.233))) * 43758.5453);
  float second = fract(sin(dot(seedPair + vec2(cycle * 0.419, cycle * 0.181), vec2(93.989, 67.345))) * 24634.6345);
  return vec2(first, second);
}

void main() {
  float timeline = time * splashRate + splashSeed.z;
  float cycle = floor(timeline);
  float age = timeline - cycle;
  vec2 jitter = hashCycle(splashSeed.xy, splashCycles > 0.0 ? mod(cycle, splashCycles) : cycle);
  vec2 wrapped = fract(mix(splashSeed.xy, jitter, 0.65) - anchorXz / volumeXz) - 0.5;
  vec2 worldXz = anchorXz + wrapped * volumeXz;

  float radius = mix(0.03, 0.19, age);
  vec3 worldPosition = vec3(worldXz.x + corner.x * radius * 2.0, groundHeight + 0.008, worldXz.y + corner.y * radius * 2.0);
  splashUv = corner * 2.0;
  splashPhase = age;
  gl_Position = viewProjection * vec4(worldPosition, 1.0);
}`;

const SPLASH_FRAGMENT = `#version 300 es
precision highp float;
in vec2 splashUv;
in float splashPhase;

uniform vec3 rainColor;
uniform float opacity;

out vec4 fragmentColor;

void main() {
  float radial = length(splashUv);
  if (radial > 1.0) discard;
  float ringTarget = mix(0.28, 0.85, splashPhase);
  float ring = exp(-pow((radial - ringTarget) * 10.0, 2.0));
  float envelope = sin(3.14159265 * splashPhase) * (1.0 - splashPhase * 0.6);
  float centerGlow = exp(-radial * radial * 9.0) * 0.25 * (1.0 - splashPhase);
  float alpha = (ring * 0.55 + centerGlow) * envelope * opacity;
  if (alpha <= 0.002) discard;
  fragmentColor = vec4(rainColor, alpha);
}`;

function resolvedFrameRain(frame) {
  return resolveRainConfig(frame?.rain ?? frame?.environment?.rain);
}

/**
 * Installs deterministic camera-local rain streaks and ground splashes on a `CrucibleRenderer` or `WebGPUGlazeRenderer`.
 * Pairs `rain.wetness` with `environment.wetness` when provided and not overridden by the caller.
 */
export function installRain(renderer) {
  if (typeof renderer?.installWebGpuRain === 'function') {
    return renderer.installWebGpuRain({ resolve: resolveRain, sampleIntensity: sampleRainIntensity });
  }
  if (!renderer || typeof renderer.render !== 'function' || typeof renderer.drawBlendBatches !== 'function') {
    throw new TypeError('installRain expects a CrucibleRenderer instance.');
  }
  if (renderer.rainSupport) return renderer;

  const context = renderer.context;
  const originalRender = renderer.render.bind(renderer);
  const originalDrawBlendBatches = renderer.drawBlendBatches.bind(renderer);
  const originalDispose = renderer.dispose.bind(renderer);

  let streakProgram = null;
  let streakUniforms = null;
  let streakVao = null;
  let streakQuadBuffer = null;
  let streakIndexBuffer = null;
  let streakInstanceBuffer = null;
  let uploadedDensity = -1;
  let uploadedSeed = null;

  let splashProgram = null;
  let splashUniforms = null;
  let splashVao = null;
  let splashQuadBuffer = null;
  let splashInstanceBuffer = null;
  let uploadedSplashCount = -1;
  let uploadedSplashSeed = null;

  let currentRain = null;
  let currentIntensity = 0;

  function ensureSharedIndexBuffer() {
    if (streakIndexBuffer) return streakIndexBuffer;
    streakIndexBuffer = context.createBuffer();
    context.bindBuffer(context.ELEMENT_ARRAY_BUFFER, streakIndexBuffer);
    context.bufferData(context.ELEMENT_ARRAY_BUFFER, QUAD_INDICES, context.STATIC_DRAW);
    return streakIndexBuffer;
  }

  function ensureStreakResources(density, seed) {
    if (!streakProgram) {
      streakProgram = compileProgram(context, STREAK_VERTEX, STREAK_FRAGMENT);
      streakUniforms = {
        viewProjection: context.getUniformLocation(streakProgram, 'viewProjection'),
        eye: context.getUniformLocation(streakProgram, 'eye'),
        anchor: context.getUniformLocation(streakProgram, 'anchor'),
        volume: context.getUniformLocation(streakProgram, 'volume'),
        wind: context.getUniformLocation(streakProgram, 'wind'),
        time: context.getUniformLocation(streakProgram, 'time'),
        speed: context.getUniformLocation(streakProgram, 'speed'),
        streakLength: context.getUniformLocation(streakProgram, 'streakLength'),
        streakWidth: context.getUniformLocation(streakProgram, 'streakWidth'),
        rainColor: context.getUniformLocation(streakProgram, 'rainColor'),
        opacity: context.getUniformLocation(streakProgram, 'opacity'),
      };
      streakVao = context.createVertexArray();
      context.bindVertexArray(streakVao);

      streakQuadBuffer = context.createBuffer();
      context.bindBuffer(context.ARRAY_BUFFER, streakQuadBuffer);
      context.bufferData(context.ARRAY_BUFFER, QUAD_CORNERS, context.STATIC_DRAW);
      context.enableVertexAttribArray(0);
      context.vertexAttribPointer(0, 2, context.FLOAT, false, 0, 0);

      ensureSharedIndexBuffer();
      context.bindBuffer(context.ELEMENT_ARRAY_BUFFER, streakIndexBuffer);

      streakInstanceBuffer = context.createBuffer();
      context.bindBuffer(context.ARRAY_BUFFER, streakInstanceBuffer);
      context.enableVertexAttribArray(1);
      context.vertexAttribPointer(1, 4, context.FLOAT, false, 0, 0);
      context.vertexAttribDivisor(1, 1);
      context.bindVertexArray(null);
    }

    if (uploadedDensity !== density || uploadedSeed !== seed) {
      context.bindBuffer(context.ARRAY_BUFFER, streakInstanceBuffer);
      context.bufferData(context.ARRAY_BUFFER, generateRainSeedData(density, seed), context.STATIC_DRAW);
      uploadedDensity = density;
      uploadedSeed = seed;
    }
  }

  function ensureSplashResources(splashCount, seed) {
    if (!splashProgram) {
      splashProgram = compileProgram(context, SPLASH_VERTEX, SPLASH_FRAGMENT);
      splashUniforms = {
        viewProjection: context.getUniformLocation(splashProgram, 'viewProjection'),
        anchorXz: context.getUniformLocation(splashProgram, 'anchorXz'),
        volumeXz: context.getUniformLocation(splashProgram, 'volumeXz'),
        groundHeight: context.getUniformLocation(splashProgram, 'groundHeight'),
        time: context.getUniformLocation(splashProgram, 'time'),
        splashRate: context.getUniformLocation(splashProgram, 'splashRate'),
        splashCycles: context.getUniformLocation(splashProgram, 'splashCycles'),
        rainColor: context.getUniformLocation(splashProgram, 'rainColor'),
        opacity: context.getUniformLocation(splashProgram, 'opacity'),
      };
      splashVao = context.createVertexArray();
      context.bindVertexArray(splashVao);

      splashQuadBuffer = context.createBuffer();
      context.bindBuffer(context.ARRAY_BUFFER, splashQuadBuffer);
      context.bufferData(context.ARRAY_BUFFER, SPLASH_CORNERS, context.STATIC_DRAW);
      context.enableVertexAttribArray(0);
      context.vertexAttribPointer(0, 2, context.FLOAT, false, 0, 0);

      ensureSharedIndexBuffer();
      context.bindBuffer(context.ELEMENT_ARRAY_BUFFER, streakIndexBuffer);

      splashInstanceBuffer = context.createBuffer();
      context.bindBuffer(context.ARRAY_BUFFER, splashInstanceBuffer);
      context.enableVertexAttribArray(1);
      context.vertexAttribPointer(1, 3, context.FLOAT, false, 0, 0);
      context.vertexAttribDivisor(1, 1);
      context.bindVertexArray(null);
    }

    if (uploadedSplashCount !== splashCount || uploadedSplashSeed !== seed) {
      context.bindBuffer(context.ARRAY_BUFFER, splashInstanceBuffer);
      context.bufferData(context.ARRAY_BUFFER, generateSplashSeedData(splashCount, seed), context.STATIC_DRAW);
      uploadedSplashCount = splashCount;
      uploadedSplashSeed = seed;
    }
  }

  function drawRainForFrame(frame) {
    if (!currentRain || !(currentIntensity > 0)) return;
    const rain = currentRain;
    const time = frame.time ?? 0;
    const loopSeconds = loopSecondsOf(frame, 'rain');
    const motion = loopSeconds > 0 ? loopRainMotion(rain, loopSeconds) : { speed: rain.speed, wind: rain.wind, splashRate: RAIN_SPLASH_RATE, splashCycles: 0 };
    const eye = frame.eye ?? [0, 1.5, 5];
    const forward = renderer.viewForward ?? [0, 0, -1];
    const anchor = [
      eye[0] + forward[0] * (rain.volume[2] * 0.42),
      eye[1] + forward[1] * (rain.volume[2] * 0.15),
      eye[2] + forward[2] * (rain.volume[2] * 0.42),
    ];

    const lighting = renderer.lighting;
    const key = lighting?.keyColor ?? [1, 1, 1];
    const ambient = lighting?.ambientColor ?? [0.3, 0.35, 0.4];
    const lightTint = [
      Math.min(1.5, 0.25 + (key[0] + ambient[0]) * 0.35),
      Math.min(1.5, 0.25 + (key[1] + ambient[1]) * 0.35),
      Math.min(1.5, 0.25 + (key[2] + ambient[2]) * 0.35),
    ];
    const rainColor = [rain.color[0] * lightTint[0], rain.color[1] * lightTint[1], rain.color[2] * lightTint[2]];

    context.enable(context.DEPTH_TEST);
    context.enable(context.BLEND);
    context.blendFuncSeparate(context.SRC_ALPHA, context.ONE_MINUS_SRC_ALPHA, context.ONE, context.ONE_MINUS_SRC_ALPHA);
    context.depthMask(false);
    context.disable(context.CULL_FACE);

    const viewProjection = renderer.reversedDepth && renderer.rasterViewProjection ? renderer.rasterViewProjection : renderer.viewProjection;
    const streakCount = Math.round(rain.density * currentIntensity);
    if (streakCount > 0) {
      ensureStreakResources(rain.density, rain.seed);
      context.useProgram(streakProgram);
      context.bindVertexArray(streakVao);
      context.uniformMatrix4fv(streakUniforms.viewProjection, false, viewProjection);
      context.uniform3fv(streakUniforms.eye, eye);
      context.uniform3fv(streakUniforms.anchor, anchor);
      context.uniform3fv(streakUniforms.volume, rain.volume);
      context.uniform2fv(streakUniforms.wind, motion.wind);
      context.uniform1f(streakUniforms.time, time);
      context.uniform1f(streakUniforms.speed, motion.speed);
      context.uniform1f(streakUniforms.streakLength, rain.streakLength);
      context.uniform1f(streakUniforms.streakWidth, rain.streakWidth);
      context.uniform3fv(streakUniforms.rainColor, rainColor);
      context.uniform1f(streakUniforms.opacity, rain.opacity * Math.min(1, 0.35 + currentIntensity * 0.65));
      context.drawElementsInstanced(context.TRIANGLES, 6, context.UNSIGNED_SHORT, 0, streakCount);
    }

    const splashInstanceCount = rain.splashes ? Math.round(rain.splashCount * currentIntensity) : 0;
    if (splashInstanceCount > 0) {
      ensureSplashResources(rain.splashCount, rain.seed);
      context.useProgram(splashProgram);
      context.bindVertexArray(splashVao);
      context.uniformMatrix4fv(splashUniforms.viewProjection, false, viewProjection);
      context.uniform2f(splashUniforms.anchorXz, anchor[0], anchor[2]);
      context.uniform2f(splashUniforms.volumeXz, rain.volume[0], rain.volume[2]);
      context.uniform1f(splashUniforms.groundHeight, rain.groundHeight);
      context.uniform1f(splashUniforms.time, time);
      context.uniform1f(splashUniforms.splashRate, motion.splashRate);
      context.uniform1f(splashUniforms.splashCycles, motion.splashCycles);
      context.uniform3fv(splashUniforms.rainColor, rainColor);
      context.uniform1f(splashUniforms.opacity, rain.opacity);
      context.drawElementsInstanced(context.TRIANGLES, 6, context.UNSIGNED_SHORT, 0, splashInstanceCount);
    }

    context.depthMask(true);
    context.disable(context.BLEND);
    context.enable(context.CULL_FACE);
    context.bindVertexArray(null);
  }

  function releaseResources() {
    if (streakProgram) context.deleteProgram(streakProgram);
    if (streakVao) context.deleteVertexArray(streakVao);
    if (streakQuadBuffer) context.deleteBuffer(streakQuadBuffer);
    if (streakIndexBuffer) context.deleteBuffer(streakIndexBuffer);
    if (streakInstanceBuffer) context.deleteBuffer(streakInstanceBuffer);
    if (splashProgram) context.deleteProgram(splashProgram);
    if (splashVao) context.deleteVertexArray(splashVao);
    if (splashQuadBuffer) context.deleteBuffer(splashQuadBuffer);
    if (splashInstanceBuffer) context.deleteBuffer(splashInstanceBuffer);
    streakProgram = null;
    splashProgram = null;
    streakVao = null;
    splashVao = null;
    streakIndexBuffer = null;
  }

  renderer.render = function renderWithRain(frame) {
    const previousRain = currentRain;
    const previousIntensity = currentIntensity;
    const rain = resolvedFrameRain(frame);
    const intensity = rain ? sampleRainIntensity(rain, frame?.time ?? 0) : 0;
    currentRain = rain;
    currentIntensity = intensity;
    let passedFrame = frame;
    if (rain && rain.wetness !== null && frame?.environment?.wetness === undefined) {
      passedFrame = {
        ...frame,
        environment: {
          ...frame.environment,
          wetness: Math.max(0, Math.min(1, rain.wetness * intensity)),
        },
      };
    }
    try {
      return originalRender(passedFrame);
    } finally {
      currentRain = previousRain;
      currentIntensity = previousIntensity;
    }
  };

  renderer.drawBlendBatches = function drawBlendBatchesWithRain(frame) {
    originalDrawBlendBatches(frame);
    if (!frame?.reflectionTarget && !renderer.renderingPass && !renderer.benchmark) {
      drawRainForFrame(frame);
    }
  };

  renderer.dispose = function disposeWithRain() {
    releaseResources();
    renderer.render = originalRender;
    renderer.drawBlendBatches = originalDrawBlendBatches;
    renderer.dispose = originalDispose;
    return originalDispose();
  };

  renderer.rainSupport = { resolve: resolveRain, sampleIntensity: sampleRainIntensity };
  return renderer;
}
