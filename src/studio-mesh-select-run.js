// The library calls behind the Select by entries. Kept apart from the entry table so Studio loads the selection rules, the
// mesh checker and the topology walks only when a person first picks a row. Rule options are the library defaults: a 10 degree
// cone for a direction, 30 degrees for a sharp edge, every 2nd element, half at random with seed 1.
import './mesh-select-rules.js';
import { selectEdges, edgeFaces } from './mesh-bevel.js';
import { selectVertices } from './mesh-dissolve.js';
import { selectFaces } from './mesh-select.js';
import { selectByProblem } from './mesh-select-problems.js';
import { edgeLoop, edgeRing, growSelection, selectLinked, shrinkSelection } from './mesh-select-topology.js';
import './mesh-lint.js';

export const MAX_LOOP_SEEDS = 256;

const KIND_OF_MODE = Object.freeze({ vertex: 'verts', edge: 'edges', face: 'faces' });
const DIRECTIONS = Object.freeze({
  up: [0, 1, 0],
  down: [0, -1, 0],
  right: [1, 0, 0],
  left: [-1, 0, 0],
  front: [0, 0, 1],
  back: [0, 0, -1],
});
const AXES = Object.freeze({ x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] });

/** The rule that names exactly the picked elements, in the rule language of the picked kind. */
function pickedRule(mesh, mode, selected) {
  if (mode === 'face') return { faces: selected };
  if (mode === 'vertex') return { vertices: selected };
  return { edges: selected.map(edge => [mesh.edgeVertices[edge * 2], mesh.edgeVertices[edge * 2 + 1]]) };
}

function indicesOf(mask) {
  const indices = [];
  mask.forEach((flag, index) => {
    if (flag) indices.push(index);
  });
  return indices;
}

/** Runs one rule in the element kind of the mode and returns the picked indices. */
function runRule(mesh, mode, rule) {
  if (mode === 'face') return indicesOf(selectFaces(mesh, rule));
  if (mode === 'edge') return indicesOf(selectEdges(mesh, rule, edgeFaces(mesh)));
  return indicesOf(selectVertices(mesh, rule));
}

function sorted(indices) {
  return [...indices].sort((first, second) => first - second);
}

function walkFrom(label, step, mesh, selected) {
  if (selected.length > MAX_LOOP_SEEDS) {
    throw new RangeError(`${label} walks from at most ${MAX_LOOP_SEEDS} edges; ${selected.length} are selected. Select fewer edges first.`);
  }
  return sorted(new Set(selected.flatMap(edge => step(mesh, edge))));
}

const FIXED_RUNNERS = Object.freeze({
  sharp: ({ mesh, mode }) => runRule(mesh, mode, mode === 'face' ? { sharp_edges: { angle: 30 } } : { angle: 30 }),
  boundary: ({ mesh, mode, selected }) => runRule(mesh, mode, { boundary: pickedRule(mesh, mode, selected) }),
  loop: ({ mesh, selected }) => walkFrom('Edge loops', edgeLoop, mesh, selected),
  ring: ({ mesh, selected }) => walkFrom('Edge rings', edgeRing, mesh, selected),
  'vertex-loop': ({ mesh, selected }) => runRule(mesh, 'vertex', { loop: pickedRule(mesh, 'vertex', selected) }),
  'vertex-ring': ({ mesh, selected }) => runRule(mesh, 'vertex', { ring: pickedRule(mesh, 'vertex', selected) }),
  linked: ({ mesh, mode, selected }) => sorted(selectLinked(mesh, mode, selected)),
  grow: ({ mesh, mode, selected }) => sorted(growSelection(mesh, mode, selected)),
  shrink: ({ mesh, mode, selected }) => sorted(shrinkSelection(mesh, mode, selected)),
  checker: ({ mesh, mode, selected }) => runRule(mesh, mode, { checker: pickedRule(mesh, mode, selected), every: 2 }),
  random: ({ mesh, mode, selected }) => runRule(mesh, mode, { random: pickedRule(mesh, mode, selected), ratio: 0.5, seed: 1 }),
});

/** The function that returns the picked indices for an entry id, or null for an id the table does not know. */
export function runnerOf(id) {
  if (Object.hasOwn(FIXED_RUNNERS, id)) return FIXED_RUNNERS[id];
  const [family, first, second] = id.split(':');
  if (family === 'problem') return ({ mesh, mode }) => indicesOf(selectByProblem(mesh, { problem: first }, KIND_OF_MODE[mode]));
  if (family === 'direction' && DIRECTIONS[first]) return ({ mesh, mode }) => runRule(mesh, mode, { normal: DIRECTIONS[first], maxAngle: 10 });
  if (family === 'along' && AXES[first]) return ({ mesh, mode }) => runRule(mesh, mode, { along: AXES[first], maxAngle: 10 });
  if (family === 'mirror' && AXES[first]) return ({ mesh, mode, selected }) => runRule(mesh, mode, { mirror: pickedRule(mesh, mode, selected), axis: first });
  if (family === 'linked' && first) return ({ mesh, mode, selected }) => runRule(mesh, mode, { linked: pickedRule(mesh, mode, selected), delimit: first });
  if (family === 'side' && AXES[first]) return ({ mesh, mode, selected }) => runRule(mesh, mode, { side: pickedRule(mesh, mode, selected), axis: first, mode: second });
  if (family === 'similar') return ({ mesh, mode, selected }) => runRule(mesh, mode, { similar: { from: pickedRule(mesh, mode, selected), by: second } });
  return null;
}
