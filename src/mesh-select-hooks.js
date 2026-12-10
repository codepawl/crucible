// The topology and pattern selection rules (mesh-select-rules.js) register here when they load, so a bundle that never
// edits a mesh does not carry them. The mesh module (agent-mesh-engine.js) and the mesh entry (mesh.js) import them.
export const FACE_PATTERN_KEYS = Object.freeze(['linked', 'shrink', 'mirror', 'checker', 'random']);
export const EDGE_PATTERN_KEYS = Object.freeze(['loop', 'ring', 'checker', 'random']);
export const MAX_PATTERN_DEPTH = 16;

let patternRules = null;

/** Install `{ face(mesh, kind, node, inner, context, report), edge(mesh, rule, selectInner) }`, or null to clear. */
export function registerPatternRules(api) {
  patternRules = api;
}

export function getPatternRules() {
  return patternRules;
}

/** The registered rules, or an error that says how to load them; `keys` are the rule names that `rule` is checked for. */
export function requirePatternRules(rule, keys) {
  if (patternRules) return patternRules;
  const key = keys.find(name => rule[name] !== undefined);
  throw new Error(`The selection rule "${key}" needs the mesh module, which is not loaded yet; edit the mesh through scene_apply or import './mesh-select-rules.js' (the mesh entry does) first, or select by index.`);
}
