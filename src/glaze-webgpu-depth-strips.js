import { gpuBufferUsageFlags } from './glaze-webgpu-resources.js';

// A scissored pass keeps the original viewport, sample positions and derivatives.
// Store two rows of depth history per strip, reusing addresses after each replay.
export function stripBuffers(device, size) {
  const flags = gpuBufferUsageFlags();
  const create = () => device.createBuffer({ size, usage: flags.STORAGE | flags.COPY_DST });
  return [create(), create()];
}

export function stripSearch(renderer, rows) {
  const { samples, canvas: { width } } = renderer;
  const reversed = Boolean(renderer.reversedDepth);
  const sample = samples > 1 ? ', @builtin(sample_index) sampleIndex: u32' : '';
  const decode = reversed
    ? 'let stored = lastDepth[address(position, index)]; return select(bitcast<f32>(0x3f800001u - stored), 1.0, stored == 0u);'
    : 'return bitcast<f32>(lastDepth[address(position, index)]);';
  const compare = reversed
    ? `let stored = lastDepth[offset];
  let bound = select(select(bitcast<f32>(0x3f800001u - stored), 1.0, stored == 0u), 0.0, firstLayer);
  if (depth > bound) { atomicMax(&nextDepth[offset], 0x3f800001u - bitcast<u32>(depth)); }`
    : `let bound = select(bitcast<f32>(lastDepth[offset]), 1.0, firstLayer);
  if (depth < bound) { atomicMax(&nextDepth[offset], bitcast<u32>(depth)); }`;
  return `
@group(3) @binding(3) var<storage, read> lastDepth: array<u32>;
@group(3) @binding(8) var<storage, read_write> nextDepth: array<atomic<u32>>;
override firstLayer: bool = false;
fn address(position: vec4<f32>, index: u32) -> u32 {
  return ((u32(position.y) % ${rows}u) * ${width}u + u32(position.x)) * ${samples}u + index;
}
fn previous(position: vec4<f32>, index: u32) -> f32 {
  ${decode}
}
@fragment
fn findLayer(input: VertexOutput${sample}) {
  ${renderer.clip.enabled ? 'discardClipped(input.worldPosition);' : ''}
  let offset = address(input.clipPosition, ${samples > 1 ? 'sampleIndex' : '0u'});
  let depth = input.clipPosition.z;
  ${compare}
}
`;
}

export function replayStrips(layers, encoder, rows, limit, draw, composite, glass) {
  const { canvas: { width, height }, msaaDepthView } = layers.renderer;
  // A glass pixel can read a different strip. Freeze the background for a
  // whole layer and recompute each strip's earlier depths without compositing.
  const rounds = glass ? limit : 1;
  for (let round = 0; round < rounds; round++) {
    glass?.generateMips?.(encoder);
    for (let y = 0; y < height; y += rows) {
      const clip = pass => pass.setScissorRect(0, y, width, Math.min(rows, height - y));
      for (let layer = 0; layer < (glass ? round + 1 : limit); layer++) {
        encoder.clearBuffer(layers.targets[layer % 2]);
        const search = encoder.beginRenderPass({
          colorAttachments: [],
          depthStencilAttachment: { view: msaaDepthView, depthReadOnly: true },
        });
        clip(search);
        draw(search, layer === 0 ? 'first' : 'find', 1 - layer % 2);
        search.end();
        if (glass && layer < round) continue;
        const pass = composite(false);
        clip(pass);
        draw(pass, 'replay', layer % 2);
        pass.end();
      }
    }
    if (glass && round + 1 < limit) encoder.beginRenderPass({
      colorAttachments: [{ view: layers.renderer.msaaColorView, resolveTarget: glass.sceneView, loadOp: 'load', storeOp: 'store' }],
    }).end();
  }
  const last = composite(true);
  draw(last, 'light', 0);
  return last;
}
