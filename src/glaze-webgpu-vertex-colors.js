// Vertex colours and sky visibility on the WebGPU Glaze renderer (#4490). The WebGL2 renderer is the reference (src/shaders.js,
// VERTEX_COLORS): one attribute carries `geometry.colors` as a tint of the surface colour and `geometry.skyVisibility` as the share
// of the sky a vertex sees, which scales the light the world gives the surface (the occlusion) and, outdoors, the fill lights. A
// floor sky trace (src/floor-sky-visibility.js) and a `vertex_color` mesh edit write them, so a floor darkens under a slab or round
// a lamp base. WebGPU reads both from one four-float stream, uploaded only for geometry that carries one of them. The support check
// imports this module too, so it imports nothing that talks to the GPU.

// GPUBufferUsage.VERTEX, read when the buffer is made so the module loads where WebGPU does not exist.
const vertexUsage = () => globalThis.GPUBufferUsage?.VERTEX ?? 0x0020;

/** The shader location of the stream, at the vertex input and between the stages: after the light map's second UV set (6). */
export const VERTEX_COLOR_LOCATION = 8;

export const VERTEX_COLOR_VERTEX_LAYOUT = {
  arrayStride: 16,
  attributes: [{ shaderLocation: VERTEX_COLOR_LOCATION, offset: 0, format: 'float32x4' }],
};

/** True when a geometry carries a vertex tint or a sky visibility for the shader to read. */
export function carriesVertexColors(geometry) {
  return Boolean(geometry?.colors || geometry?.skyVisibility);
}

/** The interleaved stream of a geometry: red, green and blue of `colors` (1 when it has none), then `skyVisibility` (1 when it has none). */
export function vertexColorStream(geometry) {
  const vertexCount = Math.floor(geometry.positions.length / 3);
  const stream = new Float32Array(vertexCount * 4).fill(1);
  for (let vertex = 0; vertex < vertexCount; vertex++) {
    for (let channel = 0; channel < 3 && geometry.colors; channel++) stream[vertex * 4 + channel] = geometry.colors[vertex * 3 + channel] ?? 1;
    if (geometry.skyVisibility) stream[vertex * 4 + 3] = geometry.skyVisibility[vertex] ?? 1;
  }
  return stream;
}

/**
 * Uploads the stream of each level of a batch (`levels` are the cached GPU geometries of `geometries`) when any level carries one,
 * so every level the batch draws has the stream its pipeline reads, and returns the bytes it added.
 */
export function attachVertexColors(renderer, geometries, levels, createBuffer) {
  if (!geometries.some(carriesVertexColors) && !levels.some(level => level.vertexColorBuffer)) return 0;
  let bytes = 0;
  geometries.forEach((geometry, index) => {
    if (levels[index].vertexColorBuffer) return;
    const stream = vertexColorStream(geometry);
    levels[index].vertexColorBuffer = createBuffer(renderer.device, stream, vertexUsage(), 'glaze-webgpu-vertex-colors');
    renderer.gpuBuffers.push(levels[index].vertexColorBuffer);
    bytes += stream.byteLength;
  });
  return bytes;
}

/** The vertex buffer slot of the stream: after position, normal, and with a textured shader the UVs and a light map's second UV set. */
export function vertexColorSlot({ withUv, lightMap }) {
  if (!withUv) return 2;
  return lightMap ? 4 : 3;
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
  if (material?.transmission > 0 && geometries.some(carriesVertexColors)) return 'vertex colours or sky visibility on glass require WebGL2 (#4363)';
  return null;
}

// The vertex stage passes the stream on. The fragment stage tints the surface colour where WebGL2 does, before the colour map and the
// unlit branch, scales the two fill lights outdoors, and multiplies the occlusion of the light the world gives the surface.
export const VERTEX_COLOR_INPUT_WGSL = `\n  @location(${VERTEX_COLOR_LOCATION}) vertexColor: vec4<f32>,`;
export const VERTEX_COLOR_OUTPUT_WGSL = `\n  @location(${VERTEX_COLOR_LOCATION}) vertexColor: vec4<f32>,`;
export const VERTEX_COLOR_ASSIGN_WGSL = '\n  output.vertexColor = vertexColor;';
export const VERTEX_COLOR_TINT_WGSL = '  color *= input.vertexColor.rgb;\n';
export const VERTEX_COLOR_FILL_WGSL = ' * mix(1.0, input.vertexColor.a, worldMode)';
export const VERTEX_COLOR_OCCLUSION_WGSL = '  occlusion *= input.vertexColor.a;\n';
