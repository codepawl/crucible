import { depthLayerOf, flushOrderOf, RANKS_PER_LAYER } from './depth-layer.js';

// All vertex streams advance per vertex. The high byte of firstInstance can therefore carry the draw rank
// without duplicating any vertices, instance records or pipelines. The low 24 bits index the visible list.
const INSTANCE_STRIDE = 2 ** 24;

export function rankedLevel(part, upload) {
  const order = flushOrderOf(part);
  const base = depthLayerOf(part) * RANKS_PER_LAYER;
  if (!order && !base) return upload(part.geometry);
  const geometry = order?.geometry ?? part.geometry;
  const gpu = upload(geometry, order);
  const ranges = order?.ranges ?? [{ start: 0, count: gpu.indexCount, rank: 0 }];
  return { ...gpu, draws: ranges.map(({ start, count, rank }) => ({ start, count, offset: (base + rank) * INSTANCE_STRIDE })) };
}

export function drawIndexedGeometry(pass, geometry, instanceCount, firstInstance, { withNormal, withUv }) {
  pass.setVertexBuffer(0, geometry.positionBuffer);
  if (withNormal) {
    pass.setVertexBuffer(1, geometry.normalBuffer);
    if (withUv) pass.setVertexBuffer(2, geometry.uvBuffer);
  } else if (withUv) {
    pass.setVertexBuffer(1, geometry.uvBuffer);
  }
  pass.setIndexBuffer(geometry.indexBuffer, 'uint32');
  if (withNormal) return drawRanked(pass, geometry, instanceCount, firstInstance);
  pass.drawIndexed(geometry.indexCount, instanceCount, 0, 0, firstInstance);
}

export function drawRanked(pass, geometry, count, first) {
  if (first + count > INSTANCE_STRIDE) throw new RangeError('Split the WebGPU batch into groups of at most 16777216 instances.');
  if (!geometry.draws) {
    pass.drawIndexed(geometry.indexCount, count, 0, 0, first);
    return 1;
  }
  for (const draw of geometry.draws) pass.drawIndexed(draw.count, count, draw.start, 0, first + draw.offset);
  return geometry.draws.length;
}

// Match applyDepthRank in the WebGL2 renderer. The lengths of the z and w rows of the camera's linear
// transform give the clip change per metre along the view direction for perspective and orthographic lenses.
export const RANKED_POSITION_WGSL = `
  var clipPosition = frame.viewProjection * world;
  let rank = f32(drawIndex >> 24u);
  if (rank > 0.0) {
    let rows = transpose(frame.viewProjection);
    let perMetre = vec2<f32>(length(rows[2].xyz), length(rows[3].xyz));
    let distance = max(clipPosition.w, 0.5);
    let lifted = vec2<f32>(clipPosition.z, distance) - rank * (0.0001 + 0.0000019073486328125 * distance) * perMetre;
    let metricLift = lifted.x / lifted.y - clipPosition.z / distance;
    clipPosition.z += metricLift * max(clipPosition.w, 0.0) - rank * 0.0000002384185791015625 * clipPosition.w;
  }
  clipPosition.z = 0.5 * (clipPosition.z + clipPosition.w);`;
