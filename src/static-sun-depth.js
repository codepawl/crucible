import { estimateFrameBytes } from './budget.js';

// A depth-only map can combine rigid and moving opaque casters by taking the nearest depth.
// Reuse the fixed layer only for a stationary light and a substantial static draw.
const MIN_STATIC_TRIANGLES = 250000;

export function prepareSunTarget(renderer, backend, size) {
  renderer.shadowTexture ??= backend.createTexture();
  const changed = size !== renderer.shadowMapSize;
  if (changed) {
    renderer.shadowMapSize = size;
    renderer.renderTargets.record('shadowMap', { width: size, height: size, format: 'DEPTH_COMPONENT24' });
  }
  backend.uploadDepthTexture2D(renderer.shadowTexture, changed ? size : null, size, { linear: true, compare: true, unit: 0 });
  renderer.shadowFramebuffer ??= backend.createFramebuffer();
  backend.attachDepthTexture(renderer.shadowFramebuffer, renderer.shadowTexture, renderer.shadowFramebufferCheckedSize !== size ? 'Shadow' : null);
  renderer.shadowFramebufferCheckedSize = size;
}

export function releaseStaticDepth(renderer, backend) {
  const cache = renderer.staticSunDepth;
  if (!cache) return;
  backend.deleteFramebuffer(cache.framebuffer);
  backend.deleteTexture(cache.texture);
  renderer.renderTargets.release('staticSunDepth');
  renderer.staticSunDepth = null;
}

function allocate(renderer, backend, size) {
  const texture = backend.createTexture();
  const framebuffer = backend.createFramebuffer();
  try {
    if (!texture || !framebuffer) return null;
    backend.uploadDepthTexture2D(texture, size, size);
    backend.attachDepthTexture(framebuffer, texture, 'Static sun');
    renderer.renderTargets.record('staticSunDepth', { width: size, height: size, format: 'DEPTH_COMPONENT24' });
    renderer.staticSunDepth = { texture, framebuffer, size };
    return renderer.staticSunDepth;
  } catch (error) {
    if (error.message !== 'Static sun framebuffer is incomplete.') throw error;
    return null;
  } finally {
    if (!renderer.staticSunDepth) {
      if (texture) backend.deleteTexture(texture);
      if (framebuffer) backend.deleteFramebuffer(framebuffer);
    }
    backend.bindTextureUnit(0, renderer.shadowTexture);
    backend.bindFramebuffer(renderer.shadowFramebuffer);
  }
}

function reusable(batch) {
  if (batch.instanceMoved || batch.alphaMode !== 'opaque' || batch.tintedShadow || batch.skin || batch.morph ||
      batch.crowd || batch.swayReach || batch.shadowLevels || batch.clipPlanes || !batch.cullable) return false;
  const material = batch.parts[0].material;
  return !material.snippet && (material.tag === 'gltf' || material.tag === 'unlit' || material.tag === 'surface' || material.tag === undefined);
}

function canSplit(renderer, backend, size) {
  if (size <= 1 || renderer.benchmark || renderer.shadowCascades || renderer.clipPlaneCount ||
      renderer.assemblyAmount || renderer.tintedShadowsActive || !backend.context?.blitFramebuffer) return false;
  if (!renderer.batches.some(batch => batch.castShadow && batch.instanceMoved)) return false;
  const frame = estimateFrameBytes(renderer.canvas.width, renderer.canvas.height, renderer.samples, size,
    { hdr: renderer.hdr, bloom: true, depth: renderer.depth });
  return frame + renderer.geometryBytes + renderer.textureBytes + size * size * 4 <= renderer.memoryBudgetMiB * 1048576;
}

function splitCasters(renderer) {
  const fixed = [];
  const moving = [];
  let triangles = 0;
  for (const batch of renderer.batches) {
    if (batch.floor || !batch.castShadow) continue;
    if (reusable(batch)) {
      fixed.push(batch);
      triangles += batch.indexCount * batch.instanceCount / 3;
    } else moving.push(batch);
  }
  return moving.length && triangles >= MIN_STATIC_TRIANGLES ? { fixed, moving } : null;
}

function matches(cache, renderer, fixed) {
  return cache.valid && cache.program === renderer.depthProgram && cache.culling === renderer.culling &&
    cache.projection.every((value, index) => value === renderer.lightProjection[index]) &&
    cache.fixed.length === fixed.length && fixed.every((batch, index) =>
      batch === cache.fixed[index] && batch.bounds === cache.bounds[index]);
}

export function drawSunDepth(renderer, backend, size) {
  const layers = canSplit(renderer, backend, size) && splitCasters(renderer);
  if (!layers || renderer.staticSunDepth?.size !== size) releaseStaticDepth(renderer, backend);
  const cache = layers && (renderer.staticSunDepth ?? allocate(renderer, backend, size));
  const projection = renderer.lightProjection;
  if (!cache) {
    backend.clearDepthBuffer(1);
    renderer.drawShadowCasters(projection, size, true);
    return;
  }
  const { fixed, moving } = layers;
  if (!matches(cache, renderer, fixed)) {
    cache.valid = false;
    backend.bindFramebuffer(cache.framebuffer);
    try {
      backend.clearDepthBuffer(1);
      renderer.drawShadowCasters(projection, size, true, fixed);
    } finally {
      backend.bindFramebuffer(renderer.shadowFramebuffer);
    }
    cache.fixed = fixed;
    cache.bounds = fixed.map(batch => batch.bounds);
    cache.projection = projection.slice();
    cache.program = renderer.depthProgram;
    cache.culling = renderer.culling;
    cache.valid = true;
  }
  backend.copyDepth({ source: cache.framebuffer, destination: renderer.shadowFramebuffer, width: size, height: size });
  backend.bindFramebuffer(renderer.shadowFramebuffer);
  renderer.drawShadowCasters(projection, size, true, moving);
}
