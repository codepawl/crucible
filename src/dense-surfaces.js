import { materialTags } from './shader-registry.js';
import { createVertexShader, createFragmentShader } from './shaders.js';
import { uniformBlockOf, LIGHT_DATA_BLOCK } from './light-uniform-block.js';

const unlitFragment = `#version 300 es
precision highp float;
flat in vec3 baseColor;
flat in vec4 surface;
flat in vec4 instanceEmission;
in vec3 vertexTint;
uniform float exposure;
uniform float hdrEnabled;
out vec4 outputColor;
void main() {
  vec3 color = baseColor * vertexTint;
  vec3 emission = instanceEmission.rgb * surface.z;
  vec3 radiance = color * exposure + emission;
  vec3 unlitColor = hdrEnabled > 0.5 ? radiance : pow(max(radiance, vec3(0)), vec3(1.0 / 2.2));
  outputColor = vec4(unlitColor, 1.0);
}`;

// Restrict specialization to mixed scenes with rigid vertex colours and textured materials.
// A new material feature takes the main program until its inputs are accounted for here.
const supported = new Set([
  'baseMap', 'normalMap', 'metallicRoughnessMap', 'occlusionMap', 'vertexColors', 'tangents',
  'unlit', 'alphaMode', 'instanced', 'studioLighting', 'fill', 'fragmentShadowPosition',
]);
// Keep normalMap even on plain draws. It supplies specular antialiasing for the whole scene.
const omitted = new Set(['baseMap', 'metallicRoughnessMap', 'occlusionMap', 'tangents', 'alphaMode']);
// These features belong to other draws. A rigid batch without maps, a
// snippet or a mirror can use the same material program in a richer scene.
function localFeature(feature) {
  return feature === 'morph' || feature === 'renderPass' || feature === 'waterReflection' ||
    feature === 'emissiveMap' || /^s[0-9a-f]{8}$/.test(feature);
}
const MIN_DRAW_INDICES = 60000;

export function bindSurfaceLights(backend, uniforms, lighting, environment, world) {
  backend.uniform3fv(uniforms.keyColor, lighting.keyColor);
  backend.uniform1f(uniforms.fillIntensity, lighting.fillIntensity);
  backend.uniform1f(uniforms.ambientIntensity, lighting.ambientIntensity);
  backend.uniform3fv(uniforms.ambientColor, lighting.ambientColor);
  backend.uniform3fv(uniforms.ambientGroundDelta, lighting.ambientGroundDelta);
  backend.uniform1f(uniforms.ambientMix, lighting.ambientMix);
  backend.uniform1f(uniforms.specularAntiAliasing, lighting.specularAntiAliasing);
  backend.uniform1f(uniforms.worldMode, world ? 1 : 0);
  backend.uniform1f(uniforms.daylight, environment.daylight);
  backend.uniform3fv(uniforms.lightDirection, environment.lightDirection);
  backend.uniform3fv(uniforms.fogColor, environment.fogColor);
  backend.uniform1f(uniforms.fogDensity, environment.fogDensity);
  backend.uniform1f(uniforms.fogStart, environment.fogStart ?? 0);
  backend.uniform1f(uniforms.fogUnlit, environment.fogUnlit ? 1 : 0);
}

export function prepareDenseSurfaces(renderer) {
  const features = renderer.shaderFeatures;
  if (!features?.has('instanced') || !features.has('vertexColors') || !features.has('normalMap') ||
      renderer.shadowCascades || renderer.clipPlaneCount || renderer.look || renderer.pixelGrid?.active ||
      (renderer.reversedDepth && !renderer.rasterCamera)) return null;
  for (const feature of features) if (!supported.has(feature) && !localFeature(feature)) return null;
  if (renderer.densePrograms?.source !== renderer.program) {
    releaseDensePrograms(renderer);
    renderer.densePrograms = { source: renderer.program };
  }
  const cache = renderer.densePrograms;
  if (cache.lit) cache.lit.bound = false;
  if (cache.unlit) cache.unlit.bound = false;
  return cache;
}

export function releaseDensePrograms(renderer) {
  const cache = renderer.densePrograms;
  if (!cache) return;
  if (cache.lit) renderer.backend.deleteProgram(cache.lit.program);
  if (cache.unlit) renderer.backend.deleteProgram(cache.unlit.program);
  renderer.densePrograms = null;
}

function build(renderer, unlit) {
  const backend = renderer.backend;
  const features = [...renderer.shaderFeatures].filter(feature => !omitted.has(feature) && !localFeature(feature));
  const vertex = createVertexShader(features);
  const camera = renderer.rasterCamera;
  const fragment = unlit ? unlitFragment : renderer.withViewTransform(createFragmentShader(features), 'main');
  const program = backend.compileProgram(camera ? camera.cameraRelativeVertex(vertex) : vertex, fragment);
  const uniforms = {};
  for (const key of [...Object.keys(renderer.uniforms), 'cameraOffset', 'cameraShift']) {
    uniforms[key] = backend.uniformLocation(program, key);
  }
  backend.initializeSampler2DUniforms(program, 1);
  return { program, uniforms, unlit };
}

function bindFrame(renderer, variant, frame, environment) {
  const backend = renderer.backend;
  const uniforms = variant.uniforms;
  const camera = renderer.rasterCamera;
  backend.uniformMatrix4fv(uniforms.viewProjection, camera ? renderer.rasterViewProjection : renderer.viewProjection);
  if (camera) {
    backend.uniform4fv(uniforms.cameraOffset, camera.cameraOffset);
    backend.uniform4fv(uniforms.cameraShift, camera.cameraShift);
  }
  backend.uniform1f(uniforms.exposure, frame.exposure ?? 1);
  backend.uniform1f(uniforms.hdrEnabled, renderer.hdr ? 1 : 0);
  if (variant.unlit) return;
  bindSurfaceLights(backend, uniforms, renderer.lighting, environment, renderer.world);
  backend.uniformMatrix4fv(uniforms.lightProjection, renderer.lightProjection);
  backend.uniform1f(uniforms.shadowBiasPerSlope, renderer.shadowBiasPerSlope);
  backend.uniform3fv(uniforms.eye, frame.eye);
  backend.uniform1f(uniforms.inspection, frame.inspection ? 1 : 0);
  backend.uniform1i(uniforms.pointLightCount, renderer.lighting.pointCount);
  uniformBlockOf(renderer, LIGHT_DATA_BLOCK).upload(variant.program);
}

// Check the committed tags, since one instanced draw can mix lit and unlit parts.
export function denseVariant(batch, stride) {
  if (batch.morph || batch.parts?.[0].material.snippet || batch.mapState[20]) return null;
  if (!batch.cullable || batch.alphaMode !== 'opaque' || batch.depthLayer || batch.flushOrder ||
      batch.indexCount * batch.instanceCount < MIN_DRAW_INDICES) return null;
  for (let i = 0; i < 5; i++) if (batch.mapState[i]) return null;
  let unlit = true;
  for (let offset = 31; offset < batch.instanceData.length; offset += stride) {
    const tag = batch.instanceData[offset];
    if (tag === 0) unlit = false;
    else if (tag !== materialTags.unlit) return null;
  }
  return unlit ? 'unlit' : 'lit';
}

export function drawDense(renderer, cache, batch, frame, environment, stride) {
  const key = denseVariant(batch, stride);
  if (!key || (key === 'unlit' && environment.fogUnlit)) return false;
  const original = renderer.uniforms;
  try {
    const variant = cache[key] ??= build(renderer, key === 'unlit');
    renderer.backend.useProgram(variant.program);
    if (!variant.bound) {
      bindFrame(renderer, variant, frame, environment);
      variant.bound = true;
    }
    renderer.uniforms = variant.uniforms;
    renderer.drawingDenseSurface = true;
    renderer.drawAlphaBatch(batch, true, true);
  } finally {
    renderer.drawingDenseSurface = false;
    renderer.uniforms = original;
    renderer.backend.useProgram(renderer.program);
  }
  return true;
}
