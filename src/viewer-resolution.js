import { createAdaptiveResolution, createGpuTimer } from './adaptive-quality.js';

const states = new WeakMap();
export function tuneViewerResolution(renderer, exporting) {
  if (exporting || !renderer) return;
  if (!states.has(renderer)) {
    states.set(renderer, {
      ratio: renderer.pixelRatio,
      quality: createAdaptiveResolution({ exporting, targetMilliseconds: 1000 / 30, minimumScale: 0.625 }),
    });
  }
  const { ratio, quality } = states.get(renderer);
  const next = ratio * quality.update(renderer.gpuMilliseconds ?? renderer.cpuMilliseconds);
  if (next === renderer.pixelRatio) return;
  renderer.pixelRatio = next;
  renderer.resize();
}

export { createGpuTimer };
