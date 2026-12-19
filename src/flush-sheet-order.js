import { mat4 } from 'gl-matrix';

// A flat sheet can be drawn once when its entire interval is behind the next
// sheet. Test every transformed vertex. Never infer order from a centre point.
export function sheetOrder(renderer, batches, view = renderer.view) {
  if (!view) return null;
  const entries = [];
  const modelView = mat4.create();
  for (const batch of batches) {
    if (batch.throughGlass) continue;
    if (batch.glass || batch.frameRanges || batch.depthLayer || batch.flushOrder || renderer.frameDraws?.has(batch.parts)) return null;
    for (const [slot, part] of batch.parts.entries()) {
      const { geometry, matrix, material } = part;
      if (part.skin || part.crowd || part.morph || part.assembly || (material.tag && material.tag !== 'surface')) return null;
      const { positions, indices } = geometry;
      if (!positions.length || !indices.length) continue;
      mat4.multiply(modelView, view, matrix);
      let near = -Infinity;
      let far = Infinity;
      const plane = positions[2];
      for (const index of indices) {
        const i = index * 3;
        if (indices.length > 3 && positions[i + 2] !== plane) return null;
        const z = modelView[2] * positions[i] + modelView[6] * positions[i + 1] + modelView[10] * positions[i + 2] + modelView[14];
        near = Math.max(near, z);
        far = Math.min(far, z);
      }
      if (!(near < 0)) return null;
      entries.push({ batch, slot, near, far });
    }
  }
  entries.sort((a, b) => a.far - b.far);
  for (let i = 1; i < entries.length; i++) {
    const previous = entries[i - 1];
    if (entries[i].far - previous.near <= Math.max(1, -previous.far) * 2 ** -19) return null;
  }
  return entries;
}

export function drawSheets(renderer, entries) {
  const changed = new Set();
  try {
    drawGroups(renderer, entries, changed);
  } finally {
    for (const batch of changed) {
      renderer.backend.updateBuffer(batch.instanceBuffer, batch.instanceData, 0, batch.instanceData.length);
    }
  }
}

function drawGroups(renderer, entries, changed) {
  for (let cursor = 0; cursor < entries.length;) {
    const { batch } = entries[cursor];
    const indices = [];
    while (cursor < entries.length && entries[cursor].batch === batch) indices.push(entries[cursor++].slot);
    renderer.backend.setRenderState({ blendMode: batch.alphaMode === 'add' ? 'srcAlphaOne' : 'premultiplied' });
    if (batch.instanceCount === 1) {
      renderer.drawAlphaBatch(batch, true);
      continue;
    }
    changed.add(batch);
    renderer.frameDraws.set(batch.parts, () => renderer.drawSelectedLevels(batch, { counts: [indices.length], indices: [indices] }));
    try {
      renderer.drawAlphaBatch(batch, true);
    } finally {
      renderer.frameDraws.delete(batch.parts);
    }
  }
}
