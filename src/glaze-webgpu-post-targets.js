// The optional targets of the WebGPU post pass: the bloom pyramid, the depth of field and motion blur scene textures and the occlusion target. Each is made
// on the first frame that needs it, so a scene without the effect pays nothing, and all are released when the frame size changes. The
// methods are installed on `WebGPUGlazeRenderer` so the renderer file stays at its size (#3381); they read the renderer's own fields.
import { WebGpuAmbientOcclusion } from './glaze-webgpu-ambient-occlusion.js';
import { WebGpuDepthOfField } from './glaze-webgpu-depth-of-field.js';
import { WebGpuMotionBlur } from './glaze-webgpu-motion-blur.js';
import { WebGpuBloomChain } from './glaze-webgpu-post.js';

export const postTargetMethods = {
  // The post pass reads the bloom pyramid and the occlusion target when a frame made them, and a white texel when it did not.
  createPostBindGroup() {
    this.fallbackPostView ??= this.fallbackBloomTexture.createView();
    return this.device.createBindGroup({
      label: 'glaze-webgpu-post-bind-group',
      layout: this.layouts.postBindGroupLayout,
      entries: [
        { binding: 0, resource: this.hdrResolveView },
        { binding: 1, resource: this.postSampler },
        { binding: 2, resource: { buffer: this.postUniformBuffer } },
        { binding: 3, resource: this.bloomChain?.resultView ?? this.fallbackPostView },
        { binding: 4, resource: this.ambientOcclusion?.view ?? this.fallbackPostView },
      ],
    });
  },

  releasePostTargets() {
    this.bloomChain?.dispose();
    this.depthOfField?.dispose();
    this.motionBlur?.dispose();
    this.ambientOcclusion?.dispose();
    this.bloomChain = null;
    this.depthOfField = null;
    this.motionBlur = null;
    this.ambientOcclusion = null;
  },

  ensureAmbientOcclusion() {
    if (this.ambientOcclusion) return;
    this.ambientOcclusion = new WebGpuAmbientOcclusion(this.device, { depthView: this.msaaDepthView, samples: this.samples, width: this.targetWidth, height: this.targetHeight, reversedDepth: this.reversedDepth });
    this.postBindGroup = this.createPostBindGroup();
  },

  ensureDepthOfField() {
    this.depthOfField ??= new WebGpuDepthOfField(this.device, {
      sampler: this.postSampler,
      depthView: this.msaaDepthView,
      samples: this.samples,
      width: this.targetWidth,
      height: this.targetHeight,
      colorFormat: this.hdrColorFormat,
      bytesPerPixel: this.hdrColorFormat === 'rgba16float' ? 8 : 4,
      reversedDepth: this.reversedDepth,
    });
  },

  ensureMotionBlur() {
    this.motionBlur ??= new WebGpuMotionBlur(this.device, {
      sampler: this.postSampler,
      depthView: this.msaaDepthView,
      samples: this.samples,
      width: this.targetWidth,
      height: this.targetHeight,
      colorFormat: this.hdrColorFormat,
      bytesPerPixel: this.hdrColorFormat === 'rgba16float' ? 8 : 4,
      reversedDepth: this.reversedDepth,
    });
  },

  ensureBloomChain() {
    if (this.bloomChain) return;
    this.bloomChain = new WebGpuBloomChain(this.device, { sampler: this.postSampler, sourceView: this.hdrResolveView, width: this.targetWidth, height: this.targetHeight });
    this.postBindGroup = this.createPostBindGroup();
  },
};
