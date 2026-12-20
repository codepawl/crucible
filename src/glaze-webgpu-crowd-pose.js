import { mat4, vec3 } from 'gl-matrix';
import { computeCrowd } from './glaze-webgpu-crowd-compute.js';
import { nativeCrowdTransform, hasCrowdSampler, sampleCrowd } from './flush-crowd.js';

// A registered sampler returns world positions. Use a private stream per actor
// so the usual model matrix, picking and shadows all see the same pose.
export function uploadCrowdPoses(renderer, frame) {
  if (!renderer.frameFlush?.mode) return;
  const slots = new Map();
  let encoder;
  for (const batch of renderer.batches) {
    const part = batch.parts[0];
    if (!part.crowd) continue;
    const key = part.crowd;
    const slot = slots.get(key) ?? 0;
    slots.set(key, slot + 1);
    const transform = nativeCrowdTransform();
    if (transform && !hasCrowdSampler(part)) {
      encoder ??= renderer.device.createCommandEncoder();
      computeCrowd(renderer, batch, transform, frame.time ?? 0, slot, encoder);
    } else uploadCrowdPose(renderer, batch, frame, slot);
  }
  if (encoder) renderer.device.queue.submit([encoder.finish()]);
}

function uploadCrowdPose(renderer, batch, frame, slot) {
  const part = batch.parts[0];
  const positions = hasCrowdSampler(part) ? sampleCrowd(part, frame)
    : (renderer.crowdFeedback ??= renderer.frameFlush.crowdFeedback()).sample(part, frame, slot);
  const inverse = mat4.invert(mat4.create(), part.matrix);
  if (!positions || !inverse) throw new RangeError('WebGPU crowd depth needs a sampled pose and an invertible part matrix. Supply both or use WebGL2.');
  batch.crowdPose = positions;
  const local = batch.localPose ??= new Float32Array(positions.length);
  const normals = batch.localNormals ??= new Float32Array(positions.length);
  const point = vec3.create();
  for (let i = 0; i < positions.length; i += 3) {
    vec3.transformMat4(point, positions.subarray(i, i + 3), inverse);
    local.set(point, i);
  }
  normals.fill(0);
  const { indices } = part.geometry;
  const a = vec3.create();
  const b = vec3.create();
  const vertex = index => local.subarray(3 * indices[index], 3 * indices[index] + 3);
  for (let i = 0; i < indices.length; i += 3) {
    vec3.subtract(a, vertex(i + 1), vertex(i));
    vec3.subtract(b, vertex(i + 2), vertex(i));
    vec3.cross(a, a, b);
    for (let corner = i; corner < i + 3; corner++) {
      const start = indices[corner] * 3;
      const target = normals.subarray(start, start + 3);
      vec3.add(target, target, a);
    }
  }
  for (let i = 0; i < normals.length; i += 3) {
    const normal = normals.subarray(i, i + 3);
    vec3.normalize(normal, normal);
  }
  renderer.device.queue.writeBuffer(batch.positionBuffer, 0, local);
  renderer.device.queue.writeBuffer(batch.normalBuffer, 0, normals);
  if (batch.castShadow || batch.castsTintedShadow) renderer.shadowsDirty = true;
}
