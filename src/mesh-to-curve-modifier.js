import { registerModifierNormalizer, registerModifierRunner } from './mesh-modifiers.js';
import { createMeshData } from './mesh-data.js';
import { editField } from './mesh-edit-field.js';
import { meshEdgesToSplines } from './mesh-to-curve.js';

// To-curve modifier (#3739), as Blender's Mesh to Curve followed by a bevelled curve: the selected edge loops and chains
// of the mesh become poly splines (meshEdgesToSplines: in order, closed where the loop is) and the mesh is replaced by
// those splines swept with the `curve` geometry's round or custom profile. `edges` picks the edges the way
// meshEdgesToSplines does: an edge rule ({ "open": true }, { "angle": 30 }, ...), { group, minWeight } or
// { edges: [edge indices] }. The sweep fields radius, profile, taper, resolution and radialSegments are the `curve`
// geometry's, and it checks them.

// The sweep itself (modeling.js, large) registers from mesh-to-curve-sweep.js, which loads on demand with the recipe.
let sweepSplines = null;

export function registerToCurveSweep(sweep) {
  sweepSplines = sweep;
}

const SWEEP_FIELDS = Object.freeze(['radius', 'profile', 'taper', 'resolution', 'radialSegments']);

function normalizeToCurve(edit, normalized, index) {
  if (!edit.edges || typeof edit.edges !== 'object' || Array.isArray(edit.edges)) {
    throw editField(index, 'edges', edit.edges, 'an edge rule such as { "open": true }, { "group": "rim", "minWeight": 0.5 } or { "edges": [0, 1, 2] }');
  }
  normalized.edges = edit.edges;
  for (const field of SWEEP_FIELDS) {
    if (edit[field] !== undefined) normalized[field] = edit[field];
  }
}

function edgesToSplines(mesh, edges) {
  try {
    return meshEdgesToSplines(mesh, edges);
  } catch (error) {
    throw new error.constructor(`to_curve edges: ${error.message}`);
  }
}

function runToCurve(mesh, edit, { maxVertices, maxFaces }) {
  const splines = edgesToSplines(mesh, edit.edges);
  const options = Object.fromEntries(SWEEP_FIELDS.filter(field => edit[field] !== undefined).map(field => [field, edit[field]]));
  if (!sweepSplines) {
    throw new Error('to_curve needs the modeling code, which loads on demand: await loadAgentSceneModules(recipe) before applying the edit.');
  }
  const swept = sweepSplines(splines, { ...options, maxVertices: Math.max(1, maxVertices) }, 'edges');
  const faces = swept.indices.length / 3;
  if (faces > maxFaces) {
    throw new RangeError(`to_curve would make ${faces} faces, over the limit of ${maxFaces}. Use fewer edges, a lower resolution or radialSegments.`);
  }
  const faceOffsets = Uint32Array.from({ length: faces + 1 }, (unused, face) => face * 3);
  const result = createMeshData({ positions: swept.positions, faceOffsets, cornerVertices: swept.indices });
  return { mesh: result, result: { splines: splines.length, vertices: swept.positions.length / 3 } };
}

registerModifierNormalizer('to_curve', normalizeToCurve);
registerModifierRunner('to_curve', runToCurve);
