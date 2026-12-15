// The "Select by" entries of Studio mesh edit mode: each names the element modes it needs, the library rule it calls and its
// count message. This table holds only labels and modes, so Studio stays small; the library calls sit in
// studio-mesh-select-run.js, which loads on the first pick. Nothing here touches the page, so the table is tested without a DOM.

const ALL_MODES = Object.freeze(['vertex', 'edge', 'face']);
const NOUNS = Object.freeze({ vertex: ['vertex', 'vertices'], edge: ['edge', 'edges'], face: ['face', 'faces'] });

function entry(definition) {
  return Object.freeze({ needsSelection: false, needsChecker: false, ...definition, modes: Object.freeze([...definition.modes]) });
}

const PROBLEMS = [
  ['non-manifold-edge', 'Non-manifold edges', ALL_MODES],
  ['boundary-edge', 'Open edges', ALL_MODES],
  ['inconsistent-winding', 'Flipped faces', ALL_MODES],
  ['degenerate-face', 'Faces with no area', ALL_MODES],
  ['loose-vertex', 'Loose vertices', ['vertex']],
  ['folded-face', 'Folded edges', ALL_MODES],
  ['non-planar-quad', 'Bent quads', ALL_MODES],
  ['skewed-quad', 'Skewed quads', ALL_MODES],
  ['inverted-part', 'Parts turned inside out', ALL_MODES],
].map(([code, label, modes]) => entry({ id: `problem:${code}`, group: 'Problems', label, modes, needsChecker: true, rule: 'problem' }));

const DIRECTIONS = [
  ['up', 'Facing up'],
  ['down', 'Facing down'],
  ['right', 'Facing +X'],
  ['left', 'Facing -X'],
  ['front', 'Facing +Z'],
  ['back', 'Facing -Z'],
].map(([id, label]) => entry({ id: `direction:${id}`, group: 'Direction', label, modes: ['face'], rule: 'normal' }));

const EDGE_DIRECTIONS = ['x', 'y', 'z'].map(axis => entry({
  id: `along:${axis}`,
  group: 'Direction',
  label: `Edges along ${axis.toUpperCase()}`,
  modes: ['edge'],
  rule: 'along',
}));

const SHAPE = [
  entry({ id: 'sharp', group: 'Shape', label: 'Sharp edges', modes: ['face', 'edge'], rule: 'sharp_edges' }),
  entry({ id: 'boundary', group: 'Shape', label: 'Boundary of the selection', modes: ['face'], needsSelection: true, rule: 'boundary' }),
];

const SIMILAR = [
  ['face', 'normal', 'Faces with a similar normal'],
  ['face', 'area', 'Faces with a similar area'],
  ['face', 'sides', 'Faces with the same side count'],
  ['edge', 'length', 'Edges with a similar length'],
  ['edge', 'angle', 'Edges with a similar bend'],
  ['vertex', 'valence', 'Vertices with the same valence'],
  ['vertex', 'normal', 'Vertices with a similar normal'],
].map(([mode, by, label]) => entry({ id: `similar:${mode}:${by}`, group: 'Similar', label, modes: [mode], needsSelection: true, rule: 'similar' }));

const WALK = [
  entry({ id: 'loop', group: 'Walk', label: 'Edge loops of the selection', modes: ['edge'], needsSelection: true, rule: 'loop' }),
  entry({ id: 'ring', group: 'Walk', label: 'Edge rings of the selection', modes: ['edge'], needsSelection: true, rule: 'ring' }),
  entry({ id: 'vertex-loop', group: 'Walk', label: 'Vertex loops of the selection', modes: ['vertex'], needsSelection: true, rule: 'loop' }),
  entry({ id: 'vertex-ring', group: 'Walk', label: 'Vertex rings of the selection', modes: ['vertex'], needsSelection: true, rule: 'ring' }),
];

const EXPAND = [
  ['linked', 'Linked to the selection'],
  ['grow', 'Grow the selection'],
  ['shrink', 'Shrink the selection'],
].map(([id, label]) => entry({ id, group: 'Expand', label, modes: ALL_MODES, needsSelection: true, rule: id }));

const LINKED_UP_TO = [
  ['seam', 'Linked, up to seams'],
  ['sharp', 'Linked, up to sharp edges'],
  ['material', 'Linked, up to material borders'],
  ['uv', 'Linked, up to UV island borders'],
  ['angle', 'Linked, up to a 30 degree bend'],
].map(([border, label]) => entry({ id: `linked:${border}`, group: 'Expand', label, modes: ['face'], needsSelection: true, rule: 'linked' }));

const SIDE_MODE_LABELS = [['greater', 'past'], ['less', 'before'], ['aligned', 'level with']];

const SIDE = ['x', 'y', 'z'].flatMap(axis => SIDE_MODE_LABELS.map(([mode, words]) => entry({
  id: `side:${axis}:${mode}`,
  group: 'Pattern',
  label: `Faces ${words} the active face on ${axis.toUpperCase()}`,
  modes: ['face'],
  needsSelection: true,
  rule: 'side',
})));

const PATTERN = [
  entry({ id: 'checker', group: 'Pattern', label: 'Every 2nd element of the selection', modes: ['face', 'edge'], needsSelection: true, rule: 'checker' }),
  entry({ id: 'random', group: 'Pattern', label: 'Half of the selection at random', modes: ['face', 'edge'], needsSelection: true, rule: 'random' }),
  ...['x', 'y', 'z'].map(axis => entry({
    id: `mirror:${axis}`,
    group: 'Pattern',
    label: `Mirror across ${axis.toUpperCase()}`,
    modes: ['face'],
    needsSelection: true,
    rule: 'mirror',
  })),
];

/** Every entry, in the order a person looks for them: problems, directions, shape, similar, walk, expand, pattern. */
export const SELECT_BY_ENTRIES = Object.freeze([...PROBLEMS, ...DIRECTIONS, ...EDGE_DIRECTIONS, ...SHAPE, ...SIMILAR, ...WALK, ...EXPAND, ...LINKED_UP_TO, ...PATTERN, ...SIDE]);

export function selectEntryById(id) {
  return SELECT_BY_ENTRIES.find(candidate => candidate.id === id) ?? null;
}

/** Whether an entry can run now, and when it cannot, the reason a tooltip shows. `state` is { active, mode, selectedCount }. */
export function selectEntryAvailability(candidate, state) {
  if (!state.active) return { enabled: false, reason: 'Enter edit mode on a mesh to select by rule.' };
  if (!candidate.modes.includes(state.mode)) {
    return { enabled: false, reason: `Works in ${candidate.modes.join(' or ')} mode; this is ${state.mode} mode.` };
  }
  if (candidate.needsSelection && state.selectedCount === 0) {
    return { enabled: false, reason: `Select ${NOUNS[state.mode][1]} first; this rule starts from the selection.` };
  }
  return { enabled: true, reason: '' };
}

export function selectionMessage(mode, count) {
  const [singular, plural] = NOUNS[mode];
  return `${count} ${count === 1 ? singular : plural} selected`;
}

/**
 * Runs an entry on the edited mesh. `editor` is the mesh editor of Studio (mode, selection, cage.mesh, selectElements).
 * Replaces the selection, or adds to it when `extend` is true. Returns { ok, count, message }; a refusal carries the
 * library's own error text.
 */
export async function runSelectEntry(candidate, editor, { extend = false } = {}) {
  const mesh = editor?.active ? editor.cage?.mesh : null;
  const selection = editor?.selection;
  const state = { active: Boolean(mesh), mode: editor?.mode, selectedCount: selection?.indices.length ?? 0 };
  const availability = selectEntryAvailability(candidate, state);
  if (!availability.enabled) return { ok: false, count: 0, message: availability.reason };
  try {
    const { runnerOf } = await import('./studio-mesh-select-run.js');
    const found = runnerOf(candidate.id)({ mesh, mode: editor.mode, selected: selection.indices });
    const merged = extend ? [...new Set([...selection.indices, ...found])] : found;
    const count = editor.selectElements(editor.mode, merged);
    if (count === null) return { ok: false, count: 0, message: 'The edit is busy; try again when it is done.' };
    return { ok: true, count, message: selectionMessage(editor.mode, count) };
  } catch (error) {
    return { ok: false, count: 0, message: error.message };
  }
}
