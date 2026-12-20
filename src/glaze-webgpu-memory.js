// The GPU memory the WebGPU renderer holds, split by what holds it. Kept out of glaze-backend-webgpu.js, which is over its size limit (#3381).

/** Bytes of geometry, textures, render targets and environments of `renderer`, which `memoryReport()` returns. */
export function webGpuMemoryReport(renderer, tintShadowMapSize) {
  const colorBytesPerPixel = renderer.hdr && renderer.hdrColorFormat === 'rgba16float' ? 8 : 4;
  const msaaFactor = renderer.samples > 1 ? renderer.samples : 1;
  const colorTargetBytes = renderer.samples > 1
    ? renderer.targetWidth * renderer.targetHeight * colorBytesPerPixel * msaaFactor
    : 0;
  const hdrResolveBytes = renderer.hdr ? renderer.targetWidth * renderer.targetHeight * colorBytesPerPixel : 0;
  const depthTargetBytes = renderer.targetWidth * renderer.targetHeight * 4 * msaaFactor;
  const shadowBytes = renderer.shadowMapSize * renderer.shadowMapSize * 4;
  const tintShadowBytes = renderer.tintShadowTexture ? tintShadowMapSize * tintShadowMapSize * 8 : 0;
  const bloomBytes = (renderer.bloomChain?.byteLength() ?? 0) + (renderer.depthOfField?.byteLength() ?? 0) + (renderer.motionBlur?.byteLength() ?? 0) + (renderer.ambientOcclusion?.byteLength() ?? 0);
  const cascadeBytes = renderer.cascades?.byteLength() ?? 0;
  const localShadowBytes = renderer.localShadows?.byteLength() ?? 0;
  const targetBytes = colorTargetBytes + hdrResolveBytes + bloomBytes + depthTargetBytes + shadowBytes + tintShadowBytes + cascadeBytes + localShadowBytes;
  const environmentBytes = (renderer.activeEnvironment?.bytes ?? 0) + (renderer.probes?.byteLength() ?? 0);
  return {
    geometryBytes: renderer.stats.geometryBytes,
    textureBytes: renderer.stats.textureBytes,
    targetBytes,
    environmentBytes,
    totalBytes: renderer.stats.geometryBytes + renderer.stats.textureBytes + targetBytes + environmentBytes,
  };
}
