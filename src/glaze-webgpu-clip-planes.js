// Clip planes on WebGPU (#4362): world-space planes that cut away what lies on their far side, in the colour pass, the
// shadow passes and the object ID pass, as src/clip-planes.js does on WebGL2. Every batch binds a small uniform block with the
// planes that cut it (its first part's own planes, else the renderer's) at binding 2 of the instance bind group.

import { FLOATS_PER_CLIP_PLANE, MAX_CLIP_PLANES, packClipPlanes } from './clip-plane-pack.js';
import { createBufferWithData, gpuBufferUsageFlags } from './glaze-webgpu-resources.js';

export const CLIP_BINDING = 2;
export const CLIP_COUNT_OFFSET = MAX_CLIP_PLANES * FLOATS_PER_CLIP_PLANE;
export const CLIP_BLOCK_FLOATS = CLIP_COUNT_OFFSET + 4;
export const CLIP_BLOCK_BYTES = CLIP_BLOCK_FLOATS * 4;

const NO_CLIP_PLANE_CODE = 'This renderer has no clip plane code. Fix: pass clipPlanes: [] in the renderer options (or give a part clipPlanes) so the shaders include it.';

/** The plane block and the test every shader that cuts includes: the vertex stage passes the world position, the fragment stage calls discardClipped. */
export function batchBindingsWgsl(extraFields = '') {
  return `struct ClipBlock {
  planes: array<vec4<f32>, ${MAX_CLIP_PLANES}>,
  count: vec4<u32>,${extraFields}
};
@group(1) @binding(${CLIP_BINDING}) var<uniform> clip: ClipBlock;
fn discardClipped(position: vec3<f32>) {
  for (var index = 0u; index < ${MAX_CLIP_PLANES}u; index += 1u) {
    if (index >= clip.count.x) {
      break;
    }
    if (dot(clip.planes[index].xyz, position) + clip.planes[index].w < 0.0) {
      discard;
    }
  }
}
`;
}

export const CLIP_BINDINGS_WGSL = batchBindingsWgsl();

/** True when the renderer needs the plane code: the `clipPlanes` option is set, or a part has planes of its own. */
export function clipPlanesWanted(options, parts) {
  return (options.clipPlanes ?? null) !== null || parts.some(part => (part.clipPlanes ?? null) !== null);
}

function sameBlock(left, right) {
  for (let index = 0; index < CLIP_BLOCK_FLOATS; index++) {
    if (!Object.is(left[index], right[index])) return false;
  }
  return true;
}

export class WebGpuClipPlanes {
  constructor(device, options, parts) {
    const { clipPlanes: planes = null } = options;
    const enabled = clipPlanesWanted(options, parts);
    this.device = device;
    this.enabled = enabled;
    this.checkParts(parts);
    this.values = new Float32Array(MAX_CLIP_PLANES * FLOATS_PER_CLIP_PLANE);
    this.count = enabled && planes !== null ? packClipPlanes(planes, this.values, 'clipPlanes') : 0;
    this.scratch = new Float32Array(CLIP_BLOCK_FLOATS);
    this.scratchCount = new Uint32Array(this.scratch.buffer, CLIP_COUNT_OFFSET * 4, 1);
    // A renderer without clip planes binds this block of zeros, which cuts nothing, to every batch.
    this.emptyBuffer = createBufferWithData(device, new Float32Array(CLIP_BLOCK_FLOATS), gpuBufferUsageFlags().UNIFORM, 'glaze-webgpu-no-clip-planes', CLIP_BLOCK_BYTES);
    this.buffers = [];
  }

  /** Use the shared empty block unless the batch needs clip planes or extra uniforms. */
  createBatchBuffer(extra = null) {
    // Surface wear parameters follow the plane block. Plane changes only rewrite the prefix.
    if (extra) {
      const data = new Float32Array(CLIP_BLOCK_FLOATS + extra.length);
      data.set(extra, CLIP_BLOCK_FLOATS);
      const buffer = createBufferWithData(this.device, data, gpuBufferUsageFlags().UNIFORM, 'glaze-webgpu-clip-and-wear');
      this.buffers.push(buffer);
      return buffer;
    }
    if (!this.enabled) return this.emptyBuffer;
    const buffer = this.device.createBuffer({ label: 'glaze-webgpu-clip-planes', size: CLIP_BLOCK_BYTES, usage: gpuBufferUsageFlags().UNIFORM | gpuBufferUsageFlags().COPY_DST });
    this.buffers.push(buffer);
    return buffer;
  }

  /** Cuts every part without planes of its own, until the next call. Validates before it changes anything. */
  setPlanes(planes) {
    if (!this.enabled) throw new Error(NO_CLIP_PLANE_CODE);
    const packed = new Float32Array(MAX_CLIP_PLANES * FLOATS_PER_CLIP_PLANE);
    const count = packClipPlanes(planes, packed, 'clipPlanes');
    this.values.set(packed);
    this.count = count;
  }

  /** A batch is built for one planes array, so a part that moved to another one needs a new renderer, as it needs replaceParts on WebGL2. */
  checkSameArray(part, batch) {
    if ((part.clipPlanes ?? null) === (batch.clipPlanes ?? null)) return;
    throw new Error(`Giving a part another clipPlanes array requires a new renderer: ${part.name}. Fix: edit the planes of the same array in place, or build a new WebGPUGlazeRenderer.`);
  }

  /** Part planes are checked when the renderer is built, so a bad array fails there and not mid-frame. */
  checkParts(parts) {
    const scratch = new Float32Array(MAX_CLIP_PLANES * FLOATS_PER_CLIP_PLANE);
    for (const part of parts) {
      if ((part.clipPlanes ?? null) !== null) packClipPlanes(part.clipPlanes, scratch, `Part "${part.name}" clipPlanes`);
    }
  }

  /**
   * Writes the planes of every batch whose block changed since the last call. Returns true when a batch that casts a shadow
   * changed, so the renderer draws its shadow maps again.
   */
  update(batches) {
    if (!this.enabled) return false;
    let castersChanged = false;
    for (const batch of batches) {
      if (batch.clipBuffer === this.emptyBuffer) continue;
      const own = batch.parts[0].clipPlanes ?? null;
      this.scratch.fill(0);
      if (own === null) {
        this.scratch.set(this.values);
        this.scratchCount[0] = this.count;
      } else {
        this.scratchCount[0] = packClipPlanes(own, this.scratch, `Part "${batch.parts[0].name}" clipPlanes`);
      }
      if (batch.clipBlock && sameBlock(batch.clipBlock, this.scratch)) continue;
      batch.clipBlock = Float32Array.from(this.scratch);
      this.device.queue.writeBuffer(batch.clipBuffer, 0, this.scratch.buffer, 0, CLIP_BLOCK_BYTES);
      if (!batch.floor && (batch.castShadow || batch.castsTintedShadow)) castersChanged = true;
    }
    return castersChanged;
  }

  dispose() {
    this.emptyBuffer.destroy?.();
    for (const buffer of this.buffers) buffer.destroy?.();
    this.buffers = [];
  }
}
