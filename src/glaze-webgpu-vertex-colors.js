// Geometry colours are linear RGB multipliers. Mixed LODs share a pipeline,
// so a level without colours needs a neutral stream only in a coloured batch.
export const COLOR_VERTEX_LAYOUT = {
  arrayStride: 12,
  attributes: [{ shaderLocation: 8, offset: 0, format: 'float32x3' }],
};

export function attachVertexColors(renderer, geometries, levels, createBuffer, vertexUsage) {
  let bytes = 0;
  for (const [index, geometry] of geometries.entries()) {
    const level = levels[index];
    if (level.colorBuffer) continue;
    if (geometry.colors && geometry.colors.length !== geometry.positions.length) {
      throw new RangeError('Geometry colors must contain RGB for every vertex.');
    }
    const colors = geometry.colors instanceof Float32Array
      ? geometry.colors
      : geometry.colors ? new Float32Array(geometry.colors) : new Float32Array(geometry.positions.length).fill(1);
    level.colorBuffer = createBuffer(renderer.device, colors, vertexUsage, 'glaze-webgpu-vertex-colors');
    renderer.gpuBuffers.push(level.colorBuffer);
    bytes += colors.byteLength;
  }
  return bytes;
}
