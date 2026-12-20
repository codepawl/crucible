// The blended and additive draws of the WebGPU lit pass, in the order WebGL2 draws them (`drawBlendBatches` in
// src/renderer.js, #4363): blended parts back to front, then additive parts, then the same two again with the depth test
// off for materials with `depthTest: false`, so an overlay shows through everything drawn before it.

import { drawBlendRuns, sortBlendRuns } from './glaze-webgpu-blend-pass.js';
import { litVertexStreams } from './glaze-webgpu-tangents.js';
import { drawIndexedGeometry } from './glaze-webgpu-draw.js';
import { isWebGpuGlass } from './glaze-webgpu-glass.js';

const TRANSLUCENT_ALPHA_MODES = Object.freeze(['blend', 'add']);

// Each phase draws its batches in this order. Light adds in any order, so additive batches need no sort.
const TRANSLUCENT_PHASES = Object.freeze([
  { blendMode: 'blend', sorted: true },
  { blendMode: 'add', sorted: false },
  { blendMode: 'blend-overlay', sorted: true },
  { blendMode: 'add-overlay', sorted: false },
]);

// The shader writes a blended part premultiplied, so its specular is not faded by alpha (src/blend-output.js).
const PREMULTIPLIED_BLEND = Object.freeze({
  color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
  alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
});

// Source colour times its alpha is added to the frame and the destination alpha is kept: WebGL2's 'srcAlphaOne'.
const ADDITIVE_BLEND = Object.freeze({
  color: { srcFactor: 'src-alpha', dstFactor: 'one', operation: 'add' },
  alpha: { srcFactor: 'zero', dstFactor: 'one', operation: 'add' },
});

/**
 * The lit pipeline mode of a part: 'opaque' for opaque and mask materials, else 'blend' or 'add', with '-overlay' when the
 * material turns the depth test off. WebGL2 reads `depthTest` only for blended and additive parts, and so does this.
 */
export function translucentBlendMode(material) {
  const alphaMode = material?.alphaMode ?? 'opaque';
  if (!TRANSLUCENT_ALPHA_MODES.includes(alphaMode)) return 'opaque';
  return material.depthTest === false ? `${alphaMode}-overlay` : alphaMode;
}

/** The colour blend and depth state of a lit pipeline in one mode, as WebGL2 sets them before each kind of draw. */
export function litBlendState(blendMode, reversedDepth = false) {
  const depthCompare = reversedDepth ? 'greater' : 'less';
  if (blendMode === 'opaque' || blendMode === 'cutout') return { blend: undefined, depthWriteEnabled: true, depthCompare };
  const blend = blendMode.startsWith('add') ? ADDITIVE_BLEND : PREMULTIPLIED_BLEND;
  return { blend, depthWriteEnabled: false, depthCompare: blendMode.endsWith('-overlay') ? 'always' : depthCompare };
}

/** Why a part's blending stays on WebGL2, or nothing. */
export function webGpuTranslucentRefusals(part) {
  const material = part?.material;
  if (!material || typeof material !== 'object') return [];
  const reasons = [];
  if (material.depthTest === false && isWebGpuGlass(material)) reasons.push('depthTest false with transmission requires WebGL2 (#4363)');
  if (material.alphaMode === 'add' && material.boxMapScale > 0) reasons.push('box mapping with additive materials requires WebGL2 (#4360)');
  if (material.alphaMode === 'add' && material.tag === 'water') reasons.push('additive water requires WebGL2 (#4364)');
  return reasons;
}

/**
 * Why a scene's blending stays on WebGL2, or nothing. WebGL2 draws an additive part that lies behind glass into the picture
 * the glass reads (`drawAdditiveBehindShells`), and the WebGPU glass pass does not.
 */
export function webGpuTranslucentSceneRefusals(parts) {
  const additive = parts.some(part => part?.material?.alphaMode === 'add');
  if (!additive || !parts.some(part => isWebGpuGlass(part?.material))) return [];
  return ['additive parts beside transmissive glass require WebGL2 (#4363)'];
}

/** The translucent batches of a frame, split into the phases they draw in, empty phases left out. */
export function translucentPhases(batches) {
  const phases = [];
  for (const phase of TRANSLUCENT_PHASES) {
    const members = batches.filter(batch => batch.blendMode === phase.blendMode);
    if (members.length > 0) phases.push({ ...phase, batches: members });
  }
  return phases;
}

/**
 * Records the translucent batches of `backend.blendBatches` into the lit pass. `state` carries the bound pipeline key and
 * frame bind group in, and the draw and triangle counts out.
 */
export function recordTranslucentDraws(backend, pass, state, blendRunTotal) {
  for (const phase of translucentPhases(backend.blendBatches)) {
    if (phase.sorted) {
      const prepared = phase.blendMode === 'blend' && blendRunTotal !== undefined;
      const count = prepared ? blendRunTotal : sortBlendRuns(backend, phase.batches);
      drawBlendRuns(backend, pass, state, count);
      continue;
    }
    for (const batch of phase.batches) {
      drawTranslucentRange(backend, pass, state, batch, { instances: batch.water?.identity ?? batch.identityInstanceBindGroup, count: batch.instanceCount, first: 0 });
    }
  }
}

function drawTranslucentRange(backend, pass, state, batch, { instances, count, first }) {
  const resolved = backend.ensureLitPipeline(batch, batch.blendMode);
  if (resolved.key !== state.pipelineKey) {
    pass.setPipeline(resolved.pipeline);
    state.pipelineKey = resolved.key;
  }
  pass.setBindGroup(1, instances);
  const frameBindGroup = backend.frameBindGroupFor(batch);
  if (frameBindGroup !== state.frameBindGroup) {
    pass.setBindGroup(0, frameBindGroup);
    state.frameBindGroup = frameBindGroup;
  }
  pass.setBindGroup(2, batch.materialBindGroup);
  if (batch.deformed) pass.setBindGroup(3, batch.deform.bindGroup);
  drawIndexedGeometry(pass, batch, count, first, litVertexStreams(batch));
  state.drawCalls += 1;
  state.trianglesDrawn += (batch.indexCount / 3) * count;
}
