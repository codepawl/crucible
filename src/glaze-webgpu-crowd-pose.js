import { mat4, vec3 } from 'gl-matrix';
import { computeCrowd } from './glaze-webgpu-crowd-compute.js';
import { crowdSource, nativeCrowdTransform, hasCrowdSampler, sampleCrowd } from './flush-crowd.js';

// A registered sampler returns world positions. Use a private stream per actor
// so the usual model matrix, picking and shadows all see the same pose.
export function uploadCrowdPoses(renderer, frame) {
  if (!renderer.hasCrowd) return;
  const slots = new Map();
  let encoder;
  const transform = nativeCrowdTransform();
  const hasSource = Boolean(crowdSource());
  for (const batch of renderer.batches) {
    const part = batch.parts[0];
    if (!part.crowd) continue;
    const key = part.crowd;
    const slot = slots.get(key) ?? 0;
    slots.set(key, slot + 1);
    const hasSampler = hasCrowdSampler(part);
    if (!hasSampler && !hasSource) continue;
    if (transform && !hasSampler) {
      encoder ??= renderer.device.createCommandEncoder();
      computeCrowd(renderer, batch, transform, frame.time ?? 0, slot, encoder);
    } else uploadCrowdPose(renderer, batch, frame, slot);
  }
  if (encoder) renderer.device.queue.submit([encoder.finish()]);
}

function captureCrowdFeedback(renderer) {
  if (!renderer.crowdFeedback) {
    const factory = renderer.frameFlush?.crowdFeedback ?? renderer.crowdFeedbackFactory;
    if (!factory) {
      throw new TypeError('WebGPUGlazeRenderer: custom GLSL crowds need WebGPUGlazeRenderer.create or setCrowdFlushSampler.');
    }
    renderer.crowdFeedback = factory();
  }
  return renderer.crowdFeedback;
}

function uploadCrowdPose(renderer, batch, frame, slot) {
  const part = batch.parts[0];
  let positions;
  let capturedNormals = null;
  if (hasCrowdSampler(part)) {
    positions = sampleCrowd(part, frame);
  } else {
    const feedback = captureCrowdFeedback(renderer);
    if (feedback.samplePose) {
      const captured = feedback.samplePose(part, frame, slot);
      positions = captured.positions;
      capturedNormals = captured.normals;
    } else {
      positions = feedback.sample(part, frame, slot);
    }
  }
  const inverse = mat4.invert(mat4.create(), part.matrix);
  if (!positions || !inverse) throw new RangeError('WebGPU crowd pose needs a sampled pose and an invertible part matrix. Supply both or use WebGL2.');
  batch.crowdPose = positions;
  const local = batch.localPose ??= new Float32Array(positions.length);
  const point = vec3.create();
  for (let offset = 0; offset < positions.length; offset += 3) {
    vec3.transformMat4(point, positions.subarray(offset, offset + 3), inverse);
    local.set(point, offset);
  }
  let normals = capturedNormals;
  if (!normals) {
    normals = batch.localNormals ??= new Float32Array(positions.length);
    normals.fill(0);
    const { indices } = part.geometry;
    const edgeA = vec3.create();
    const edgeB = vec3.create();
    const vertex = index => local.subarray(3 * indices[index], 3 * indices[index] + 3);
    for (let offset = 0; offset < indices.length; offset += 3) {
      vec3.subtract(edgeA, vertex(offset + 1), vertex(offset));
      vec3.subtract(edgeB, vertex(offset + 2), vertex(offset));
      vec3.cross(edgeA, edgeA, edgeB);
      for (let corner = offset; corner < offset + 3; corner++) {
        const start = indices[corner] * 3;
        const target = normals.subarray(start, start + 3);
        vec3.add(target, target, edgeA);
      }
    }
    for (let offset = 0; offset < normals.length; offset += 3) {
      const normal = normals.subarray(offset, offset + 3);
      vec3.normalize(normal, normal);
    }
  }
  renderer.device.queue.writeBuffer(batch.positionBuffer, 0, local);
  renderer.device.queue.writeBuffer(batch.normalBuffer, 0, normals);
  if (batch.castShadow || batch.castsTintedShadow) renderer.shadowsDirty = true;
}
