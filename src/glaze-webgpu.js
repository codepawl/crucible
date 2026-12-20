import { WebGPUGlazeRenderer, supportsWebGpuGlazeScene } from './glaze-backend-webgpu.js';
import { isWebGpuAvailable } from './webgpu-device.js';

export * from './glaze-backend-webgpu.js';

async function createWebGl2Fallback(canvas, parts, rendererOptions) {
  const { CrucibleRenderer } = await import('./renderer.js');
  return new CrucibleRenderer(canvas, parts, rendererOptions);
}

/**
 * Creates a Glaze renderer at start-up. `auto` picks WebGPU only when `supportsWebGpuGlazeScene` finds nothing WebGPU would drop; otherwise WebGL2.
 */
export async function createGlazeRenderer(canvas, parts, options = {}) {
  const { backend = 'auto', ...rendererOptions } = options;
  if (backend === 'webgl2') return createWebGl2Fallback(canvas, parts, rendererOptions);
  if (backend !== 'auto' && backend !== 'webgpu') {
    throw new RangeError(`Glaze backend "${backend}" is unsupported. Pass "auto", "webgpu", or "webgl2".`);
  }
  const support = supportsWebGpuGlazeScene(parts, rendererOptions);
  if (backend === 'webgpu') {
    if (!isWebGpuAvailable()) {
      throw new Error('WebGPU is unavailable in this browser context. Use backend "webgl2" instead.');
    }
    if (!support.supported) {
      throw new Error(`WebGPU Glaze backend does not support this scene (${support.reasons.join('; ')}). Use backend "webgl2" instead.`);
    }
    return WebGPUGlazeRenderer.create(canvas, parts, rendererOptions);
  }
  if (isWebGpuAvailable() && support.supported) {
    try {
      return await WebGPUGlazeRenderer.create(canvas, parts, rendererOptions);
    } catch {
      return createWebGl2Fallback(canvas, parts, rendererOptions);
    }
  }
  return createWebGl2Fallback(canvas, parts, rendererOptions);
}
export { createWebGpuWaveField, webGpuWaterOptics } from './glaze-webgpu-wave-field.js';
export { createWebGpuWaterfall } from './glaze-webgpu-waterfall.js';
export { createWebGpuLiquidVolume } from './glaze-webgpu-liquid-volume.js';
export { createWebGpuFlip } from './glaze-webgpu-flip.js';
export { webGpuFlipSurface } from './glaze-webgpu-flip-surface.js';
export { createWebGpuFlipMesh } from './glaze-webgpu-flip-mesh.js';
export { webGpuFlipRefraction } from './glaze-webgpu-flip-refraction.js';
export { createWebGpuFlipSplash } from './glaze-webgpu-flip-splash.js';
export { createSplashFloat } from './glaze-webgpu-splash-contact.js';
export { createSurfaceRunoff, sampleRunoffSurface } from './glaze-webgpu-surface-runoff.js';
export { createSurfaceFilm } from './glaze-webgpu-surface-film.js';
export { createSolidShell, createTriangleBins } from './glaze-webgpu-solid-shell.js';
