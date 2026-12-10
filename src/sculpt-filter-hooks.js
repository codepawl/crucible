// The whole-mesh sculpt filters (sculpt-filters.js) register here when they load, so a bundle that never filters a mesh
// does not carry them. The mesh entry (mesh.js) imports them; the sculpt mesh edit and the recipe check look here.

let filterRules = null;

/** Install `{ normalize, prepare, check, apply }`, or null to clear. */
export function registerSculptFilters(api) {
  filterRules = api;
}

/** A filter entry sits in the sculpt strokes list and names its filter: { filter: 'smooth' }. */
export function isSculptFilterEntry(entry) {
  return entry !== null && typeof entry === 'object' && !Array.isArray(entry) && entry.filter !== undefined;
}

export function requireSculptFilters(entry) {
  if (filterRules) return filterRules;
  throw new Error(`The sculpt filter "${String(entry.filter).slice(0, 32)}" needs the sculpt filter module: import './sculpt-filters.js' (the mesh entry loads it), or sculpt with strokes.`);
}
