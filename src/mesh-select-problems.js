
// Select the elements of a problem that mesh_inspect reports, so a fix can act on all of them and not on the 8 samples.
//   { "problem": "non-manifold-edge" }   in a face rule (select), an edge rule (edges) or a vertex rule (verts)
// The element kind a problem is found on decides the rest: the edges of a face, the faces on an edge and the ends of an
// edge follow from it. Spatial checks keep only a bounded sample, so they cannot be selected.

// mesh-lint.js registers the checker when it loads, so bundles that never inspect a mesh do not carry the spatial checks.
let problemSelector = null;

export function setProblemSelector(selector) {
  problemSelector = selector;
}

const FACES_EDGES_VERTS = Object.freeze(['faces', 'edges', 'verts']);

const SELECTABLE_PROBLEMS = Object.freeze({
  'non-manifold-edge': { found: 'edge', kinds: FACES_EDGES_VERTS },
  'boundary-edge': { found: 'edge', kinds: FACES_EDGES_VERTS },
  'inconsistent-winding': { found: 'edge', kinds: FACES_EDGES_VERTS, flipFaces: true },
  'degenerate-face': { found: 'face', kinds: FACES_EDGES_VERTS },
  'inverted-part': { found: 'part', kinds: FACES_EDGES_VERTS },
  'loose-vertex': { found: 'vertex', kinds: ['verts'] },
  'folded-face': { found: 'edge', kinds: FACES_EDGES_VERTS, geometry: true },
  'non-planar-quad': { found: 'face', kinds: FACES_EDGES_VERTS, geometry: true },
  'skewed-quad': { found: 'face', kinds: FACES_EDGES_VERTS, geometry: true },
});

const NOT_SELECTABLE_PROBLEMS = Object.freeze({
  'intersecting-parts': 'it names pairs of parts and keeps a bounded number of them',
  'self-intersection': 'it names whole parts, not the faces that cross',
  'thin-wall': 'it keeps at most 256 sampled faces, so a selection would miss some',
  'floating-part': 'it names whole parts and keeps a bounded sample',
  asymmetric: 'it keeps at most 8 sampled vertices, so a selection would miss some',
});

const KIND_LABELS = Object.freeze({ faces: 'faces (select)', edges: 'edges', verts: 'vertices (verts)' });

/** The element kinds ('faces', 'edges', 'verts') a problem code can be selected as, or null when it cannot be selected. */
export function selectableKindsOf(code) {
  return Object.hasOwn(SELECTABLE_PROBLEMS, code) ? SELECTABLE_PROBLEMS[code].kinds : null;
}

function listSelectable() {
  return Object.keys(SELECTABLE_PROBLEMS).join(', ');
}

/** The capabilities text: every code, the element kinds it selects, and why the others cannot be selected. */
export const PROBLEM_SELECTION_NOTES = `{"problem": code} in a face rule (select), an edge rule (edges) or a vertex rule (verts) picks every element of what mesh_inspect reports for that code, not its 8 samples, in index order: faces on a found edge, edges of a found face and the ends of either follow from it. Codes (kinds): ${Object.entries(SELECTABLE_PROBLEMS).map(([code, spec]) => `${code} (${spec.kinds.map(kind => (kind === 'verts' ? 'vertices' : kind)).join(', ')})`).join('; ')}. inconsistent-winding selects the faces to flip, as mesh_inspect samples them. Not selectable: ${Object.entries(NOT_SELECTABLE_PROBLEMS).map(([code, reason]) => `${code} (${reason})`).join('; ')}. A code the mesh does not have selects nothing.`;

function unknownProblemError(code) {
  const refused = Object.hasOwn(NOT_SELECTABLE_PROBLEMS, code) ? NOT_SELECTABLE_PROBLEMS[code] : undefined;
  if (refused) return new RangeError(`Problem ${code} cannot be selected: ${refused}. Selectable codes: ${listSelectable()}.`);
  return new RangeError(`Unknown problem code ${JSON.stringify(code)}. Selectable codes: ${listSelectable()}. Not selectable: ${Object.keys(NOT_SELECTABLE_PROBLEMS).join(', ')}.`);
}

/**
 * Mask of the faces, edges or vertices (`kind` is 'faces', 'edges' or 'verts') of the problem named by `rule.problem`.
 * Throws a TypeError for a malformed rule and a RangeError that lists the codes for an unknown or unselectable one.
 */
export function selectByProblem(mesh, rule, kind) {
  const keys = Object.keys(rule);
  if (keys.length !== 1) throw new TypeError(`Problem rule takes only "problem", got ${keys.join(', ')}. Pass { "problem": "<code>" }; codes: ${listSelectable()}.`);
  const code = rule.problem;
  const spec = Object.hasOwn(SELECTABLE_PROBLEMS, code) ? SELECTABLE_PROBLEMS[code] : null;
  if (!spec) throw unknownProblemError(code);
  if (!spec.kinds.includes(kind)) {
    throw new RangeError(`Problem ${code} selects ${spec.kinds.map(allowed => KIND_LABELS[allowed]).join(', ')}; it has no ${KIND_LABELS[kind]}. Use the rule that selects those instead.`);
  }
  if (!problemSelector) throw new Error(`Selecting by problem needs the mesh checker, which is not loaded yet; run mesh_inspect on this mesh first, or select the ${kind} another way.`);
  return problemSelector(mesh, code, spec, kind);
}
