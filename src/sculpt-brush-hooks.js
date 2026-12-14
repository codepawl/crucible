// The surface brushes (sculpt-surface-brushes.js) register here when they load, so a bundle that never uses them does not
// carry them. The mesh entry (mesh.js) imports them; the sculpt mesh edit and the recipe check look here.

export const SURFACE_BRUSH_TYPES = Object.freeze(['clayThumb', 'boundary', 'color']);

let brushRules = null;

/** Install `{ types, prepare, createRun }`, or null to clear. */
export function registerSurfaceBrushes(api) {
  brushRules = api;
}

/** True for a stroke whose type is one of the surface brushes: clayThumb, boundary or color. */
export function isSurfaceBrushStroke(entry) {
  return entry !== null && typeof entry === 'object' && SURFACE_BRUSH_TYPES.includes(entry.type);
}

export function requireSurfaceBrushes(entry) {
  if (brushRules) return brushRules;
  throw new Error(`The sculpt brush "${String(entry.type).slice(0, 32)}" needs import "./sculpt-surface-brushes.js" first (the mesh entry loads it).`);
}
