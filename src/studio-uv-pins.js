// UV island pins live on the scene node as the custom property `uvPinnedFaces`: the lowest face index of each
// pinned island, comma separated. Face numbers do not move when islands are scaled or rotated, so a pin follows
// its island, and a recipe without pins carries no extra field and keeps its geometry bytes.
export const UV_PIN_PROPERTY = 'uvPinnedFaces';
const MAX_PIN_TEXT_LENGTH = 256;

export function parsePinnedFaces(properties) {
  const text = properties?.[UV_PIN_PROPERTY];
  if (typeof text !== 'string' || text.length === 0) return new Set();
  const faces = text.split(',').map(Number).filter(face => Number.isInteger(face) && face >= 0);
  return new Set(faces);
}

export function islandAnchorFace(island) {
  return island.faces.reduce((lowest, face) => Math.min(lowest, face), Infinity);
}

/** Pinned anchor faces that still are the lowest face of a current island; stale or out of range numbers are dropped. */
export function livePinnedFaces(islands, pinnedFaces) {
  const anchors = new Set(islands.map(islandAnchorFace));
  return new Set([...pinnedFaces].filter(face => anchors.has(face)));
}

/** Island indices whose anchor face is pinned. */
export function pinnedIslandIndices(islands, pinnedFaces) {
  const pinned = new Set();
  const livePins = livePinnedFaces(islands, pinnedFaces);
  for (const island of islands) {
    if (livePins.has(islandAnchorFace(island))) pinned.add(island.id);
  }
  return pinned;
}

/** Returns the node `properties` object after pinning or unpinning `islandIndices`; `null` when nothing is left to store. */
export function propertiesWithPins(properties, islands, islandIndices, pin) {
  const faces = livePinnedFaces(islands, parsePinnedFaces(properties));
  for (const index of islandIndices) {
    const island = islands[index];
    if (!island) continue;
    const anchor = islandAnchorFace(island);
    if (pin) faces.add(anchor);
    else faces.delete(anchor);
  }
  const { [UV_PIN_PROPERTY]: ignored, ...others } = properties ?? {};
  if (faces.size === 0) return Object.keys(others).length > 0 ? others : null;
  const text = [...faces].sort((first, second) => first - second).join(',');
  if (text.length > MAX_PIN_TEXT_LENGTH) {
    throw new RangeError(`At most about ${MAX_PIN_TEXT_LENGTH / 6} islands can be pinned on one node. Unpin some islands first.`);
  }
  return { ...others, [UV_PIN_PROPERTY]: text };
}
