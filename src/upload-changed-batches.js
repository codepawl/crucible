// Publish a validated update once per batch, even when the animation touched many instances.
export function uploadChangedBatches(renderer, backend, count, shadows) {
  // A receiver may move inside a fitted shadow view. With explicit bounds
  // only actual caster writes (including shared skin and morph poses) matter.
  let refreshShadows = !renderer.shadowBounds?.target || !renderer.shadowBounds.extent ||
    renderer.updateSkins.size > 0 || renderer.updateMorphs.size > 0;
  for (const batch of renderer.updateBatches) {
    if (!batch.instanceDirty) continue;
    if (batch.castShadow) refreshShadows = true;
    backend.updateBuffer(batch.instanceBuffer, batch.instanceData);
    batch.instanceDirty = false;
    batch.instanceMoved = true;
  }
  for (const record of renderer.updateSkins) {
    // Each texture record belongs to one pose and keeps its padded upload buffer.
    const pose = record.pose;
    record.data.set(pose.jointMatrices);
    backend.uploadDataTexture2D(record.texture, { width: record.width, height: record.height, format: 'rgba32f', data: record.data });
  }
  for (const batch of renderer.batches ?? []) {
    if (batch.morph && renderer.updateMorphs.has(batch.morph)) batch.morphWeights.set(batch.morph.weights);
  }
  if (count && shadows) {
    if (refreshShadows || renderer.deferredShadowUpdate) renderer.shadowsDirty = true;
    renderer.deferredShadowUpdate = false;
  } else if (count && refreshShadows) renderer.deferredShadowUpdate = true;
}
