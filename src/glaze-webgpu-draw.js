import { drawRanked } from './glaze-webgpu-flush.js';
import { LIGHT_UV_LOCATION } from './glaze-webgpu-light-map.js';

// The indexed draw the WebGPU Glaze passes share: bind the vertex streams a pass reads, then draw `instanceCount` instances from `firstInstance`.

// A water surface also reads its sky visibility stream (src/glaze-webgpu-water.js).
export function drawIndexedGeometry(pass, geometry, instanceCount, firstInstance, { withNormal, withUv = false, withSkyVisibility = false, withTangent = false, withColor = false, groundVisibility = false, withWear = false, withLightMap = false }) {
  pass.setVertexBuffer(0, geometry.positionBuffer);
  if (withNormal) {
    pass.setVertexBuffer(1, geometry.normalBuffer);
    if (withUv) pass.setVertexBuffer(2, geometry.uvBuffer);
    if (withUv && geometry.lightUvBuffer) pass.setVertexBuffer(LIGHT_UV_LOCATION, geometry.lightUvBuffer);
  } else if (withUv) {
    pass.setVertexBuffer(1, geometry.secondBaseUv ? geometry.lightUvBuffer : geometry.uvBuffer);
  }
  if (withSkyVisibility) pass.setVertexBuffer(2 + Number(withUv) + Number(withLightMap), geometry.skyVisibilityBuffer);
  if (withTangent || withColor || groundVisibility || withWear) {
    const slot = 2 + Number(withUv) + Number(withLightMap) + Number(withSkyVisibility);
    if (withTangent) pass.setVertexBuffer(slot, geometry.tangentBuffer);
    if (withColor) pass.setVertexBuffer(slot + Number(withTangent), geometry.colorBuffer);
    if (withWear) pass.setVertexBuffer(slot + Number(withTangent) + Number(withColor), geometry.wearBuffer);
    if (groundVisibility) pass.setVertexBuffer(slot + Number(withTangent) + Number(withColor), geometry.skyVisibilityBuffer);
  }
  pass.setIndexBuffer(geometry.indexBuffer, 'uint32');
  if (withNormal) return drawRanked(pass, geometry, instanceCount, firstInstance);
  pass.drawIndexed(geometry.indexCount, instanceCount, 0, 0, firstInstance);
}
