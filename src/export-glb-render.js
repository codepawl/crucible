import { filterRenderableParts, isPartSkippedInRender } from './export-render-filter.js';

const TRANSFORM_TRACK_PROPERTIES = new Set(['translation', 'rotation', 'scale']);

function remapNodeMeshIds(nodes, oldToNewMeshIndex) {
  if (!Array.isArray(nodes)) return nodes;
  return nodes.map(node => {
    if (!node || !Array.isArray(node.meshIds)) return node;
    const meshIds = [];
    for (const meshId of node.meshIds) {
      const oldMeshIndex = typeof meshId === 'string' && meshId.startsWith('mesh-') ? Number(meshId.slice(5)) : NaN;
      if (!Number.isInteger(oldMeshIndex)) meshIds.push(meshId);
      else if (oldToNewMeshIndex.has(oldMeshIndex)) meshIds.push(`mesh-${oldToNewMeshIndex.get(oldMeshIndex)}`);
    }
    return { ...node, meshIds };
  });
}

function filterRenderableClips(clips, skippedNames, hasHierarchyNodes) {
  if (!Array.isArray(clips) || skippedNames.size === 0) return clips;
  const filteredClips = [];
  for (const clip of clips) {
    if (!clip || !Array.isArray(clip.tracks)) {
      filteredClips.push(clip);
      continue;
    }
    const tracks = clip.tracks.filter(track => {
      const targetName = track?.target ?? track?.node ?? track?.nodeId;
      if (typeof targetName !== 'string' || !skippedNames.has(targetName)) return true;
      return hasHierarchyNodes && TRANSFORM_TRACK_PROPERTIES.has(track?.property);
    });
    if (tracks.length > 0) filteredClips.push({ ...clip, tracks });
  }
  return filteredClips;
}

function filterRenderableVariants(variants, skippedNames) {
  if (!Array.isArray(variants) || skippedNames.size === 0) return variants;
  return variants.map(variant => {
    if (!variant?.materials || typeof variant.materials !== 'object' || Array.isArray(variant.materials)) return variant;
    const materials = Object.fromEntries(Object.entries(variant.materials).filter(([nodeId]) => !skippedNames.has(nodeId)));
    return { ...variant, materials };
  });
}

/** Filters GLB parts by render flag and remaps matching `nodes`, `clips` and `variants`. */
export function filterGlbRenderOptions(parts, options) {
  const keptParts = filterRenderableParts(parts, 'GLB');
  if (keptParts === parts) return { parts, options };
  const keptNames = new Set(keptParts.map(part => part?.name).filter(name => typeof name === 'string'));
  const skippedNames = new Set(parts.filter(isPartSkippedInRender).map(part => part?.name).filter(name => typeof name === 'string' && !keptNames.has(name)));
  const seenMeshNodes = new Set();
  const oldToNewMeshIndex = new Map();
  let oldMeshIndex = 0;
  let newMeshIndex = 0;
  for (const part of parts) {
    const isSlotDuplicate = part?.materialSlot !== undefined && seenMeshNodes.has(part.name);
    if (part?.materialSlot !== undefined && part?.name !== undefined) seenMeshNodes.add(part.name);
    if (isPartSkippedInRender(part)) {
      if (!isSlotDuplicate) oldMeshIndex += 1;
      continue;
    }
    if (!isSlotDuplicate) {
      oldToNewMeshIndex.set(oldMeshIndex, newMeshIndex);
      oldMeshIndex += 1;
      newMeshIndex += 1;
    }
  }
  const nodes = remapNodeMeshIds(options.nodes, oldToNewMeshIndex);
  return {
    parts: keptParts,
    options: {
      ...options,
      ...(nodes !== undefined ? { nodes } : {}),
      ...(options.clips !== undefined ? { clips: filterRenderableClips(options.clips, skippedNames, Array.isArray(nodes)) } : {}),
      ...(options.variants !== undefined ? { variants: filterRenderableVariants(options.variants, skippedNames) } : {}),
    },
  };
}
