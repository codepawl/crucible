import { DEFAULT_SUN_ANGULAR_RADIUS } from './environment-shading.js';
import { LOOP_SHADER_FUNCTIONS } from './seamless-loop.js';
import { registeredFeatureCode, requireFeatureCode } from './shader-registry.js';

export { fullscreenVertex } from './gl-program.js';

// A marker step for a frame whose bloom asks for keepHue (#3326). Its code lives in bloom-keep-hue.js, so a program without the step has the source it had before.
export const KEEP_HUE_STEP = 'keepHue';

// The main function of the post pass; the local volume composite before bloom swaps it for a smaller one.
const POST_MAIN = `void main() {
  vec2 texel = 1.0 / resolution;
  vec3 center = texture(frameTexture, textureCoordinate).rgb;
  vec3 northwest = texture(frameTexture, textureCoordinate + vec2(-1.0, -1.0) * texel).rgb;
  vec3 northeast = texture(frameTexture, textureCoordinate + vec2(1.0, -1.0) * texel).rgb;
  vec3 southwest = texture(frameTexture, textureCoordinate + vec2(-1.0, 1.0) * texel).rgb;
  vec3 southeast = texture(frameTexture, textureCoordinate + vec2(1.0, 1.0) * texel).rgb;
  float centerLuma = luminance(center);
  float northwestLuma = luminance(northwest);
  float northeastLuma = luminance(northeast);
  float southwestLuma = luminance(southwest);
  float southeastLuma = luminance(southeast);
  float minimumLuma = min(centerLuma, min(min(northwestLuma, northeastLuma), min(southwestLuma, southeastLuma)));
  float maximumLuma = max(centerLuma, max(max(northwestLuma, northeastLuma), max(southwestLuma, southeastLuma)));
  vec2 direction = vec2(-((northwestLuma + northeastLuma) - (southwestLuma + southeastLuma)), (northwestLuma + southwestLuma) - (northeastLuma + southeastLuma));
  float reduction = max((northwestLuma + northeastLuma + southwestLuma + southeastLuma) * 0.03125, 0.0078125);
  direction = clamp(direction / (min(abs(direction.x), abs(direction.y)) + reduction), vec2(-6.0), vec2(6.0)) * texel;
  vec3 first = 0.5 * (texture(frameTexture, textureCoordinate + direction * (-1.0 / 6.0)).rgb + texture(frameTexture, textureCoordinate + direction * (1.0 / 6.0)).rgb);
  vec3 second = first * 0.5 + 0.25 * (texture(frameTexture, textureCoordinate - direction * 0.5).rgb + texture(frameTexture, textureCoordinate + direction * 0.5).rgb);
  float secondLuma = luminance(second);
  vec3 color = secondLuma < minimumLuma || secondLuma > maximumLuma ? first : second;
  if (maximumLuma - minimumLuma < max(0.03, maximumLuma * 0.125)) color = center;
  float coverage = POST_TRANSPARENT ? texture(frameTexture, textureCoordinate).a : 1.0;
  if (POST_TRANSPARENT) color = center / max(coverage, 0.00001);
  if (POST_OCCLUSION) {
    float visibility = 0.0;
    for (int row = -1; row <= 1; row++) {
      for (int column = -1; column <= 1; column++) {
        visibility += texture(occlusionTexture, textureCoordinate + vec2(float(column), float(row)) * occlusionTexel).r;
      }
    }
    // Occlusion belongs to indirect light, so pixels already bright from direct light keep less of it.
    float directShare = 1.0 / (1.0 + 0.4 * luminance(color));
    color *= mix(1.0, visibility / 9.0, occlusionStrength * directShare);
  }
  if (POST_BLOOM) color += texture(bloomTexture, textureCoordinate).rgb * bloomStrength;
  if (POST_LOCAL) color = localVolumes(color);
  if (POST_VOLUME) color = volumeFog(color);
  if (hdrEnabled > 0.5) {
    color = clamp((color * (2.51 * color + 0.03)) / (color * (2.43 * color + 0.59) + 0.14), 0.0, 1.0);
    color = pow(color, vec3(1.0 / 2.2));
  }
  if (POST_EXPLOSION) color = explosion(color);
  if (POST_FINISH) {
  color = mix(color, vec3(luminance(color)), monochrome);
  if (grade.x != 1.0) color = mix(vec3(luminance(color)), color, grade.x);
  if (grade.y != 1.0) color = (color - 0.5) * grade.y + 0.5;
  if (grade.z != 0.0) color *= vec3(1.0 + grade.z * 0.1, 1.0, 1.0 - grade.z * 0.1);
  vec2 centered = textureCoordinate * 2.0 - 1.0;
  color *= max(0.0, 1.0 - (cinematic * 0.20 + vignette) * dot(centered, centered));
  float grain = fract(sin(dot(gl_FragCoord.xy + floor(time * 24.0), vec2(12.9898, 78.233))) * 43758.5453) - 0.5;
  color += grain * (0.018 * cinematic + grainAmount);
  }
  float alpha = POST_TRANSPARENT ? coverage : 1.0;
  outputColor = vec4(color * (1.0 - fade) * alpha, alpha);
}
`;

function postFragmentSource(definitions, explosionFunction, fogDeclarations, fogFunctions, mainBody = POST_MAIN) {
  return `#version 300 es
${definitions}
precision highp float;
in vec2 textureCoordinate;
uniform sampler2D frameTexture;
uniform float transparent;
uniform sampler2D bloomTexture;
uniform float bloomStrength;
uniform float hdrEnabled;
uniform vec3 grade;
uniform float vignette;
uniform float grainAmount;
uniform vec2 resolution;
uniform float monochrome;
uniform float fade;
uniform float cinematic;
uniform float time;
uniform float volumeExplosion;
uniform float explosionProgress;
uniform mat4 inverseViewProjection;
uniform vec3 eye;
uniform sampler2D sceneDepth;
${fogDeclarations}
uniform sampler2D occlusionTexture;
uniform float occlusionStrength;
uniform vec2 occlusionTexel;
out vec4 outputColor;
float luminance(vec3 color) { return dot(color, vec3(0.299, 0.587, 0.114)); }
float hash(vec3 position) { return fract(sin(dot(position, vec3(127.1, 311.7, 74.7))) * 43758.5453); }
float cloudNoise(vec3 position) {
  vec3 cell = floor(position);
  vec3 fraction = fract(position);
  fraction = fraction * fraction * (3.0 - 2.0 * fraction);
  float lower = mix(mix(hash(cell), hash(cell + vec3(1,0,0)), fraction.x), mix(hash(cell + vec3(0,1,0)), hash(cell + vec3(1,1,0)), fraction.x), fraction.y);
  float upper = mix(mix(hash(cell + vec3(0,0,1)), hash(cell + vec3(1,0,1)), fraction.x), mix(hash(cell + vec3(0,1,1)), hash(cell + vec3(1,1,1)), fraction.x), fraction.y);
  return mix(lower, upper, fraction.z);
}
${explosionFunction}
${fogFunctions}
${mainBody}
`;
}

// A wide cloud field supplies its own cloud cover. Keep the sun behind the
// volume so foreground tufts can occlude both the disc and its glow.
export function bindSkySun(backend, uniforms, environment) {
  const field = environment.localVolumes?.some?.(volume => volume?.cloud?.layout === 'field');
  backend.uniform3fv(uniforms.sunDirection, environment.lightDirection);
  backend.uniform1f(uniforms.fieldSunRadius, field ? environment.sunAngularRadius ?? DEFAULT_SUN_ANGULAR_RADIUS : 0);
}

export const skyFragment = `#version 300 es
precision highp float;
in vec2 textureCoordinate;
uniform vec3 skyTop;
uniform vec3 skyBottom;
uniform vec3 sunDirection;
uniform float fieldSunRadius;
uniform mat4 inverseViewProjection;
uniform vec3 eye;
uniform float time;
uniform float loopSeconds;
uniform float daylight;
uniform float hdrEnabled;
out vec4 outputColor;
float noise(vec2 position) {
  return sin(position.x * 2.1 + sin(position.y * 1.3)) * 0.5 + sin(position.y * 2.8 - position.x * 0.8) * 0.3;
}
${LOOP_SHADER_FUNCTIONS}
// noise() with its two waves pushed along x by a phase each, which is what a drift along x does to them.
float driftedNoise(vec2 position, float first, float second) {
  return sin(position.x * 2.1 + first + sin(position.y * 1.3)) * 0.5 + sin(position.y * 2.8 - position.x * 0.8 - second) * 0.3;
}
// Seamless loop (src/seamless-loop.js): the drift of 0.006 per second turns each of the four cloud waves at its own rate, and
// each rate moves to whole turns per loop. A wave that turns less than half a turn in one loop stands still.
float loopedCloudCover(vec3 direction) {
  vec2 cloudPosition = direction.xz / max(0.08, direction.y) * 0.5;
  float clock = loopClock(time, loopSeconds);
  float cover = driftedNoise(cloudPosition, clock * loopRate(0.006 * 2.1, loopSeconds, 0.0), clock * loopRate(0.006 * 0.8, loopSeconds, 0.0));
  cover += driftedNoise(cloudPosition * 2.4, clock * loopRate(0.006 * 2.4 * 2.1, loopSeconds, 0.0), clock * loopRate(0.006 * 2.4 * 0.8, loopSeconds, 0.0)) * 0.25;
  return smoothstep(0.1, 0.55, cover);
}
void main() {
  vec4 world = inverseViewProjection * vec4(textureCoordinate * 2.0 - 1.0, 1.0, 1.0);
  vec3 direction = normalize(world.xyz / world.w - eye);
  float height = clamp(direction.y * 1.3 + 0.12, 0.0, 1.0);
  vec3 color = mix(skyBottom, skyTop, pow(height, 0.6));
  float sun = max(dot(direction, normalize(sunDirection)), 0.0);
  color += vec3(1.0, 0.72, 0.35) * pow(sun, 300.0) * 0.7 * daylight;
  color += vec3(0.30, 0.22, 0.12) * pow(sun, 8.0) * daylight;
  vec2 cloudPosition = direction.xz / max(0.08, direction.y) * 0.5 + vec2(time * 0.006, 0.0);
  float cloud = smoothstep(0.1, 0.55, noise(cloudPosition) + noise(cloudPosition * 2.4) * 0.25);
  if (loopSeconds > 0.0) cloud = loopedCloudCover(direction);
  cloud *= smoothstep(0.02, 0.22, direction.y) * (1.0 - smoothstep(0.5, 0.95, direction.y));
  if (fieldSunRadius > 0.0) {
    float distanceToSun = length(direction - normalize(sunDirection));
    float pixel = max(0.00001, fwidth(distanceToSun));
    float disc = 1.0 - smoothstep(fieldSunRadius - pixel, fieldSunRadius + pixel, distanceToSun);
    float glow = 0.82 / (1.0 + 36.0 * distanceToSun * distanceToSun);
    color += vec3(1.0, 0.75, 0.46) * daylight * (3.5 * disc + glow);
  } else {
    color = mix(color, mix(skyBottom, vec3(0.94, 0.93, 0.85), 0.7), cloud * 0.28 * daylight);
  }
  outputColor = vec4(hdrEnabled > 0.5 ? pow(max(color, vec3(0)), vec3(2.2)) : color, 1.0);
}`;

// Every optional step of the post pass, with the GLSL condition that turns it on. SwiftShader pays for a step that a
// uniform switches off, so a frame that uses few steps draws with a program that has the others compiled out.
const POST_STEP_CONDITIONS = {
  transparent: ['POST_TRANSPARENT', 'transparent > 0.5'],
  occlusion: ['POST_OCCLUSION', 'occlusionStrength > 0.0'],
  bloom: ['POST_BLOOM', 'bloomStrength > 0.0'],
  volume: ['POST_VOLUME', 'volumeDensity > 0.0'],
  sky: ['POST_SKY', 'true'],
  field: ['POST_FIELD', 'true'],
  detail: ['POST_DETAIL', 'true'],
  lights: ['POST_LIGHTS', 'volumeLightCount > 0'],
  local: ['POST_LOCAL', 'localVolumeCount > 0'],
  explosion: ['POST_EXPLOSION', 'volumeExplosion > 0.5'],
  finish: ['POST_FINISH', 'true'],
};

// The program with every step is the one a frame draws while a variant builds. It leaves out the steps below: the fog sky grid,
// field and lights exist only inside a fog, and the volume fog and explosion code load from fog-shader.js and explosion-shader.js
// only for a renderer that draws them.
// keepHue and scanlines change the picture, so a frame that asks for one waits for its program instead of drawing a frame without it.
export const POST_STEPS_WITH_OPTIONAL_CODE = Object.freeze(['volume', 'sky', 'field', 'detail', 'lights', 'local', 'explosion', 'linearOutput', 'autoExposure', 'dither', KEEP_HUE_STEP, 'scanlines']);
export const POST_STEPS = Object.freeze(Object.keys(POST_STEP_CONDITIONS).filter(step => !POST_STEPS_WITH_OPTIONAL_CODE.includes(step)));

const EXPLOSION_STUB = 'vec3 explosion(vec3 background) { return background; }';
const VOLUME_FOG_STUB = 'vec3 volumeFog(vec3 background) { return background; }';
const LOCAL_VOLUMES_STUB = 'vec3 localVolumes(vec3 background) { return background; }';

function explosionFunctionFor(enabledSteps) {
  if (!enabledSteps.has('explosion')) return EXPLOSION_STUB;
  const code = registeredFeatureCode.get('explosion');
  if (!code) throw new Error("The explosion step needs its shader code: add import './explosion-shader.js' (the film player does).");
  return code.post;
}

// A marker step, not a condition: it adds the velocity blur of a grid volume to the local step (#1759). Every program without it has the source it had before the blur.
export const GRID_MOTION_STEP = 'gridMotion';

// Two more marker steps, for a frame whose local volumes are all grids or all boxes and spheres (#1768): the program compiles only the march it uses, and the driver builds half
// the code. A frame with both kinds has neither marker and the program it had before. Mesh volumes use neither march, so they do not count toward either kind.
export const GRID_ONLY_STEP = 'localGridOnly';
export const SHAPE_ONLY_STEP = 'localShapeOnly';
// A marker step like the two below: a frame with a box or sphere volume that asks for noise octaves compiles the fractal noise in. Every other program keeps the source it had.
export const NOISE_OCTAVES_STEP = 'localNoiseOctaves';
// A marker step for a frame whose grid volume has noiseAmount (#2289): the grid march compiles the detail noise in.
export const GRID_DETAIL_STEP = 'localGridDetail';
// Only cloud grids carry precomputed sunlight and sky depth in their temperature channels.
const CLOUD_BANK_STEP = 'cloudBank';
const LOCAL_VOLUME_KIND_STEPS = { grid: GRID_ONLY_STEP, shape: SHAPE_ONLY_STEP };

/** The marker step for the kind of volume a frame draws ('grid', 'shape' or 'both'), or an empty list for 'both'. */
export function localVolumeKindSteps(kind, cloud = false) {
  const steps = kind in LOCAL_VOLUME_KIND_STEPS ? [LOCAL_VOLUME_KIND_STEPS[kind]] : [];
  if (cloud) steps.push(CLOUD_BANK_STEP);
  return steps;
}

function localVolumeKindOf(enabledSteps) {
  if (enabledSteps.has(GRID_ONLY_STEP)) return 'grid';
  if (enabledSteps.has(SHAPE_ONLY_STEP)) return 'shape';
  return 'both';
}

function fogCodeFor(enabledSteps) {
  let declarations = '';
  let functions = '';
  if (enabledSteps.has('volume') || enabledSteps.has('local')) {
    const code = requireFeatureCode('volumeFog');
    declarations += code.keyDeclarations;
    functions += code.keyFunctions;
  }
  if (enabledSteps.has('volume')) {
    const code = requireFeatureCode('volumeFog');
    declarations += code.postDeclarations;
    functions += code.postFunctions;
  } else {
    functions += VOLUME_FOG_STUB;
  }
  if (enabledSteps.has('local')) {
    const code = requireFeatureCode('volumeFog');
    const motion = enabledSteps.has(GRID_MOTION_STEP);
    declarations += code.localDeclarations + (motion ? code.localMotionDeclarations : '');
    functions += code.localFunctions(motion, localVolumeKindOf(enabledSteps), enabledSteps.has(NOISE_OCTAVES_STEP), enabledSteps.has(GRID_DETAIL_STEP), enabledSteps.has(CLOUD_BANK_STEP));
  } else {
    functions += LOCAL_VOLUMES_STUB;
  }
  return { declarations, functions };
}

// The local volume pass of a frame whose volumes glow and whose bloom is on, drawn before bloom extraction so the glow blooms.
const LOCAL_VOLUME_COMPOSITE_MAIN = `void main() {
  vec4 source = texture(frameTexture, textureCoordinate);
  outputColor = vec4(localVolumes(source.rgb), source.a);
}`;

/** The fragment shader that composites the local volumes over the frame and nothing else (no anti-aliasing, bloom, fog or tone map). */
export function createLocalVolumeCompositeFragment(motion = false, kind = 'both', noiseOctaves = false, gridDetail = false, cloud = false) {
  const enabled = new Set(['local', ...(motion ? [GRID_MOTION_STEP] : []), ...localVolumeKindSteps(kind, cloud), ...(noiseOctaves ? [NOISE_OCTAVES_STEP] : []), ...(gridDetail ? [GRID_DETAIL_STEP] : [])]);
  const definitions = Object.entries(POST_STEP_CONDITIONS)
    .map(([step, [macro, condition]]) => `#define ${macro} ${enabled.has(step) ? `(${condition})` : 'false'}`)
    .join('\n');
  const fogCode = fogCodeFor(enabled);
  return postFragmentSource(definitions, explosionFunctionFor(enabled), fogCode.declarations, fogCode.functions, LOCAL_VOLUME_COMPOSITE_MAIN);
}

// Output dither (#3258): interleaved gradient noise (Jimenez 2014) of one 8-bit step peak to peak and centred on zero, added as the last thing
// the post pass does, so the rounding to 8 bits turns a smooth ramp into steps that alternate by pixel instead of flat bands. All three channels
// get the same offset (no colour noise); it depends on the pixel and the frame time only, so the same frame gives the same bytes. 64 patterns, one
// per millisecond of frame time. Only a program with the dither step holds this code; every other program keeps the text it had.
const OUTPUT_DITHER_FUNCTION = `float outputDither(vec2 pixel, float frameTime) {
  float slot = mod(floor(frameTime * 1000.0 + 0.5), 64.0);
  return (fract(52.9829189 * fract(dot(pixel + 5.588238 * slot, vec2(0.06711056, 0.00583715)))) - 0.5) / 255.0;
}
`;
const FINAL_COLOR_LINE = ['  outputColor = vec4(color * (1.0 - fade) * alpha, alpha);', ''].join('\n');
const DITHER_LINE = ['  outputColor.rgb += outputDither(gl_FragCoord.xy, time) * alpha;', ''].join('\n');

function withOutputDither(mainBody) {
  if (!mainBody.includes(FINAL_COLOR_LINE)) throw new Error('The post shader no longer holds the line that dither is added after.');
  return OUTPUT_DITHER_FUNCTION + mainBody.replace(FINAL_COLOR_LINE, () => FINAL_COLOR_LINE + DITHER_LINE);
}

// The post main with the code of the optional steps that change it; undefined leaves the main as it was.
function postMainFor(enabledSteps) {
  if (!enabledSteps.has('linearOutput') && !enabledSteps.has('autoExposure') && !enabledSteps.has(KEEP_HUE_STEP) && !enabledSteps.has('scanlines') && !enabledSteps.has('dither')) return undefined;
  let mainBody = POST_MAIN;
  if (enabledSteps.has('autoExposure')) mainBody = requireFeatureCode('autoExposure').post(mainBody);
  if (enabledSteps.has('linearOutput')) mainBody = requireFeatureCode('linearOutput').post(mainBody);
  // After the two steps above, because it matches the bloom and tone map lines they leave in place.
  if (enabledSteps.has(KEEP_HUE_STEP)) mainBody = requireFeatureCode('keepHue').post(mainBody);
  // Scanlines (post-finish.js) go after the alpha line, which every step above leaves in place.
  if (enabledSteps.has('scanlines')) mainBody = requireFeatureCode('scanlines').post(mainBody);
  // Dither goes after keepHue: it is added after the final colour line, which keepHue leaves in place.
  if (enabledSteps.has('dither')) mainBody = withOutputDither(mainBody);
  return mainBody;
}

/** The post pass with only the listed steps compiled in; every step is switched by its uniform, as before. */
export function createPostFragment(steps = POST_STEPS) {
  const enabled = new Set(steps);
  const definitions = Object.entries(POST_STEP_CONDITIONS)
    .map(([step, [macro, condition]]) => `#define ${macro} ${enabled.has(step) ? `(${condition})` : 'false'}`)
    .join('\n');
  const fogCode = fogCodeFor(enabled);
  return postFragmentSource(definitions, explosionFunctionFor(enabled), fogCode.declarations, fogCode.functions, postMainFor(enabled));
}

export const postFragment = createPostFragment();
