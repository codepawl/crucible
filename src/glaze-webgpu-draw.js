import { LIGHT_UV_LOCATION } from './glaze-webgpu-light-map.js';

// The indexed draw the WebGPU Glaze passes share: bind the vertex streams a pass reads, then draw `instanceCount` instances from `firstInstance`.

// A water surface also reads its sky visibility stream (src/glaze-webgpu-water.js).
export function drawIndexedGeometry(pass, geometry, instanceCount, firstInstance, { withNormal, withUv, withSkyVisibility = false }) {
  pass.setVertexBuffer(0, geometry.positionBuffer);
  if (withNormal) {
    pass.setVertexBuffer(1, geometry.normalBuffer);
    if (withUv) pass.setVertexBuffer(2, geometry.uvBuffer);
    if (withUv && geometry.lightUvBuffer) pass.setVertexBuffer(LIGHT_UV_LOCATION, geometry.lightUvBuffer);
  } else if (withUv) {
    pass.setVertexBuffer(1, geometry.uvBuffer);
  }
  if (withSkyVisibility) pass.setVertexBuffer(withUv ? 3 : 2, geometry.skyVisibilityBuffer);
  pass.setIndexBuffer(geometry.indexBuffer, 'uint32');
  pass.drawIndexed(geometry.indexCount, instanceCount, 0, 0, firstInstance);
}
