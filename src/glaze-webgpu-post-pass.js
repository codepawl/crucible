// The last pass of a WebGPU frame (#4361): it writes the post uniforms, meters the exposure when the frame asks for it, then draws the
// frame, bloom and grade to the swap chain. It lives here so the renderer file does not grow with each post effect.
import { WebGpuAutoExposure, isAutoExposureActive } from './glaze-webgpu-auto-exposure.js';
import { AUTO_EXPOSURE_SCALE_OFFSET, packPostUniforms } from './glaze-webgpu-post.js';

/**
 * Records the post pass of `renderer` into `encoder`, drawing to `swapView`. `frame` is the caller's frame and `effects` its resolved
 * effects. Returns the number of passes recorded.
 */
export function recordWebGpuPostPass(renderer, encoder, swapView, { width, height, effects, frame, pipeline = renderer.pipelines.postPipeline, volumePost = null }) {
  let passCount = 1;
  const time = frame.time ?? 0;
  const hasLook = Boolean(renderer.look);
  const linearOutput = Boolean(frame.linearOutput);
  const skipPreVolumeEffects = Boolean(volumePost?.postBindGroup);
  renderer.device.queue.writeBuffer(renderer.postUniformBuffer, 0, packPostUniforms(renderer.postUniformScratch, { width, height, effects, time, frame, hasLook, linearOutput, skipPreVolumeEffects }));
  if (isAutoExposureActive(frame.effects)) {
    renderer.autoExposureMeter ??= new WebGpuAutoExposure(renderer.device, { sampler: renderer.postSampler });
    passCount += renderer.autoExposureMeter.record(encoder, {
      sourceView: renderer.hdrResolveView,
      effects: frame.effects,
      frameExposure: frame.exposure ?? 1,
      time,
      destination: { buffer: renderer.postUniformBuffer, offset: AUTO_EXPOSURE_SCALE_OFFSET },
    });
  } else {
    renderer.autoExposureMeter?.reset();
  }
  const postPass = encoder.beginRenderPass({
    label: 'glaze-webgpu-post-pass',
    colorAttachments: [{
      view: swapView,
      clearValue: { r: 0, g: 0, b: 0, a: 1 },
      loadOp: 'clear',
      storeOp: 'store',
    }],
    timestampWrites: renderer.gpuTimer?.timestampWrites(false, true),
  });
  postPass.setPipeline(volumePost?.explosionPipeline ?? pipeline);
  postPass.setBindGroup(0, volumePost?.postBindGroup ?? renderer.postBindGroup);
  if (volumePost?.explosionBindGroup) postPass.setBindGroup(1, volumePost.explosionBindGroup);
  postPass.draw(3);
  postPass.end();
  return passCount;
}
