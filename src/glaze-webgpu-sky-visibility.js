import { gpuBufferUsageFlags } from './glaze-webgpu-resources.js';

// Water reads this stream for foam. Lit surfaces use it for ambient occlusion and outdoor fill.
export function skyVisibilityOf(geometry, vertexCount) {
  const supplied = geometry.skyVisibility;
  if (supplied && supplied.length >= vertexCount) {
    return supplied instanceof Float32Array ? supplied : Float32Array.from(supplied);
  }
  return new Float32Array(vertexCount).fill(1);
}

export function attachSkyVisibility(renderer, geometries, levels, createBuffer) {
  let bytes = 0;
  geometries.forEach((geometry, index) => {
    if (levels[index].skyVisibilityBuffer) return;
    const skyVisibility = skyVisibilityOf(geometry, Math.floor(geometry.positions.length / 3));
    levels[index].skyVisibilityBuffer = createBuffer(renderer.device, skyVisibility, gpuBufferUsageFlags().VERTEX, 'glaze-webgpu-sky-visibility');
    renderer.gpuBuffers.push(levels[index].skyVisibilityBuffer);
    bytes += skyVisibility.byteLength;
  });
  return bytes;
}
