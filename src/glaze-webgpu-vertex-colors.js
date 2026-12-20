// Geometry colours and vertex alpha ride together as linear RGBA multipliers in one stream.
// Mixed LODs share a pipeline, so an unpainted level gets neutral (1, 1, 1, 1) values only in a coloured batch.
export const COLOR_VERTEX_LAYOUT = {
  arrayStride: 16,
  attributes: [{ shaderLocation: 8, offset: 0, format: 'float32x4' }],
};

/** True when a geometry carries per-vertex alpha (glTF COLOR_0 alpha or particle/spray vertexOpacity). */
export function hasVertexAlphaChannel(geometry) {
  return Boolean(geometry?.vertexOpacity || (geometry?.colorAlpha && !geometry?.surfaceMasks));
}

/** True when a geometry needs the RGBA vertex stream (RGB colours, glTF colour alpha, or vertexOpacity). */
export function hasVertexColorStream(geometry) {
  return Boolean(geometry?.colors || hasVertexAlphaChannel(geometry));
}

/** Interleaves linear RGB colours (default white) with vertex alpha (vertexOpacity, clamped colorAlpha, or 1). */
export function packVertexColorData(geometry) {
  const vertexCount = Math.floor(geometry.positions.length / 3);
  if (geometry.colors && geometry.colors.length !== vertexCount * 3) {
    throw new RangeError('Geometry colors must contain RGB for every vertex.');
  }
  if (geometry.vertexOpacity && geometry.vertexOpacity.length !== vertexCount) {
    throw new RangeError('Geometry vertexOpacity must hold one value for every vertex.');
  }
  const useColorAlpha = !geometry.vertexOpacity && Boolean(geometry.colorAlpha) && !geometry.surfaceMasks;
  if (useColorAlpha && geometry.colorAlpha.length !== vertexCount) {
    throw new RangeError('Geometry colorAlpha must hold one value for every vertex.');
  }
  const colors = geometry.colors;
  const alphaSource = geometry.vertexOpacity ?? (useColorAlpha ? geometry.colorAlpha : null);
  const clampAlpha = useColorAlpha;
  const packed = new Float32Array(vertexCount * 4);
  for (let vertex = 0; vertex < vertexCount; vertex++) {
    const out = vertex * 4;
    if (colors) {
      packed[out] = colors[vertex * 3];
      packed[out + 1] = colors[vertex * 3 + 1];
      packed[out + 2] = colors[vertex * 3 + 2];
    } else {
      packed[out] = 1;
      packed[out + 1] = 1;
      packed[out + 2] = 1;
    }
    if (alphaSource) {
      const value = alphaSource[vertex];
      packed[out + 3] = clampAlpha ? Math.min(Math.max(value, 0), 1) : value;
    } else {
      packed[out + 3] = 1;
    }
  }
  return packed;
}

export function attachVertexColors(renderer, geometries, levels, createBuffer, vertexUsage) {
  let bytes = 0;
  for (const [index, geometry] of geometries.entries()) {
    const level = levels[index];
    if (level.colorBuffer) continue;
    const packed = packVertexColorData(geometry);
    level.colorBuffer = createBuffer(renderer.device, packed, vertexUsage, 'glaze-webgpu-vertex-colors');
    renderer.gpuBuffers.push(level.colorBuffer);
    bytes += packed.byteLength;
  }
  return bytes;
}

/**
 * The reason a part's vertex colours or alpha are not drawn as WebGL2 draws them, or null.
 * The thin glass shader of WebGPU does not read the stream yet, so glass with colours/alpha/skyVisibility stays on WebGL2.
 */
export function vertexColorRefusal(part) {
  const geometries = [part?.geometry, ...(part?.lods ?? []).map(level => level?.geometry)].filter(Boolean);
  const material = part?.material;
  if (material?.transmission > 0 && geometries.some(geometry => hasVertexColorStream(geometry) || geometry.skyVisibility)) {
    return 'vertex colours or sky visibility on glass require WebGL2 (#4363)';
  }
  return null;
}
