import { LIGHT_UV_LOCATION } from './glaze-webgpu-light-map.js';
import { vertexColorSlot } from './glaze-webgpu-vertex-colors.js';

// The backend uploads the vertex colour stream of each batch with this, so the stream and the draw that binds it come from one place.
export { attachVertexColors } from './glaze-webgpu-vertex-colors.js';

// The indexed draw the WebGPU Glaze passes share: bind the vertex streams a pass reads, then draw `instanceCount` instances from `firstInstance`.

// A water surface also reads its sky visibility stream (src/glaze-webgpu-water.js).
export function drawIndexedGeometry(pass, geometry, instanceCount, firstInstance, { withNormal, withUv, withSkyVisibility = false, withTangent = false, withLightMap = false }) {
  pass.setVertexBuffer(0, geometry.positionBuffer);
  if (withNormal) {
    pass.setVertexBuffer(1, geometry.normalBuffer);
    if (withUv) pass.setVertexBuffer(2, geometry.uvBuffer);
    if (withUv && geometry.lightUvBuffer) pass.setVertexBuffer(LIGHT_UV_LOCATION, geometry.lightUvBuffer);
  } else if (withUv) {
    pass.setVertexBuffer(1, geometry.uvBuffer);
  }
  if (withSkyVisibility) pass.setVertexBuffer(withUv ? 3 : 2, geometry.skyVisibilityBuffer);
  else if (withNormal && geometry.vertexColorBuffer) pass.setVertexBuffer(vertexColorSlot({ withUv, lightMap: Boolean(geometry.hasLightMap) }), geometry.vertexColorBuffer);
  // The tangent codes are the last stream of the lit pipeline, after the UVs, the light UVs and the water sky visibility.
  if (withTangent) pass.setVertexBuffer(2 + (withUv ? 1 : 0) + (withLightMap ? 1 : 0) + (withSkyVisibility || geometry.vertexColorBuffer ? 1 : 0), geometry.tangentBuffer);
  pass.setIndexBuffer(geometry.indexBuffer, 'uint32');
  pass.drawIndexed(geometry.indexCount, instanceCount, 0, 0, firstInstance);
}
