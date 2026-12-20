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

/**
 * The reason a part's vertex colours are not drawn as WebGL2 draws them, or null. The glTF colour alpha (`colorAlpha`) scales the
 * opacity on WebGL2, and the water and thin glass shaders of WebGPU do not read the stream, so those stay on WebGL2.
 */
export function vertexColorRefusal(part) {
  const geometries = [part?.geometry, ...(part?.lods ?? []).map(level => level?.geometry)].filter(Boolean);
  if (geometries.some(geometry => geometry.colorAlpha && !geometry.surfaceMasks)) return 'glTF vertex colour alpha (geometry.colorAlpha) requires WebGL2 (#4364)';
  const material = part?.material;
  if (material?.tag === 'water' && geometries.some(geometry => geometry.colors)) return 'vertex colours on water require WebGL2 (#4364)';
  if (material?.transmission > 0 && geometries.some(geometry => geometry.colors || geometry.skyVisibility)) return 'vertex colours or sky visibility on glass require WebGL2 (#4363)';
  return null;
}
