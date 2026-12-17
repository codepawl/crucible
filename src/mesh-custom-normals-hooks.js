// Lazy registration hook for custom corner normal ops (mesh-custom-normals.js), keeping core and mesh entries compact
// while Studio and agent scenes load custom normals on demand through agent-mesh-engine.js or loadCustomNormals().

let customNormalOps = null;

/** Install the custom normal operations table, or null to clear. */
export function registerCustomNormalOps(operations) {
  customNormalOps = operations;
}

/** True when mesh-custom-normals.js has loaded and registered its operations. */
export function customNormalOpsLoaded() {
  return customNormalOps !== null;
}

/** Returns the registered custom normal operations, or throws a hint naming loadCustomNormals(). */
export function requireCustomNormalOps(mode = 'custom') {
  if (customNormalOps) return customNormalOps;
  throw new Error(`normal_edit mode "${mode}" loads on demand: await loadCustomNormals() before running it.`);
}
