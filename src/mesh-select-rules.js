import { allEdgeLoops, edgeRing, selectLinked } from './mesh-select-topology.js';
import { seededRandom } from './seeded-random.js';
import { EDGE_PATTERN_KEYS, MAX_PATTERN_DEPTH, VERTEX_PATTERN_KEYS, registerPatternRules } from './mesh-select-hooks.js';
import { elementCenters, lassoMask, linkedElementMask, stepMask } from './mesh-select-elements.js';
import { DELIMITED_SELECTION_NOTES, delimitedLinkedMask, sideMask } from './mesh-select-delimited.js';
import { vertexLoopMask, vertexRingMask } from './mesh-select-vertex-walks.js';
import { SLOT_SELECTION_NOTES, selectFaceLeaf, selectSimilarEdges, selectSimilarVertices } from './mesh-select-slots.js';

// Selection rules that walk the topology or pick by pattern. Face rules (mesh-select.js) and edge rules (mesh-bevel.js)
// hand their already evaluated inner selection to the functions here; every one is deterministic and linear in the mesh
// except the mirror, which hashes centroids into a grid.
//
//   face rule  { "linked": rule }                                  whole connected parts (faces joined through shared vertices) that hold a selected face
//   face rule  { "shrink": rule, "steps": 1 }                      drop faces that touch an unselected face or an open edge, repeated (undoes "grow")
//   face rule  { "mirror": rule, "axis": "x", "at": 0, "tolerance": 0.0001 }   the faces whose centres mirror the selected faces' centres
//   edge rule  { "loop": edgeRule }                                the edge loop through each selected edge
//   edge rule  { "ring": edgeRule }                                the edge ring through each selected edge
//   either     { "checker": rule, "every": 2, "offset": 0 }       every Nth selected element in index order, starting at offset
//   either     { "random": rule, "ratio": 0.25, "seed": 1 }        each selected element kept with probability ratio, from the seed

export const MAX_SHRINK_STEPS = 64;
export const MAX_CHECKER_EVERY = 1000000;
export const MAX_RING_SEEDS = 256;
export const MIRROR_AXES = Object.freeze(['x', 'y', 'z']);
export const DEFAULT_MIRROR_TOLERANCE = 1e-4;
const MIN_MIRROR_TOLERANCE = 1e-6;
const MAX_MIRROR_TOLERANCE = 1;
const RANDOM_CHANNEL = 0x5e1ec7;

export const PATTERN_SELECTION_NOTES = `Topology and pattern rules wrap another rule. Loops and rings are edge rules (edges, not select); there is no face loop rule. Face rules: {"linked":rule} (whole parts holding a selected face, joined through shared vertices), {"shrink":rule,"steps":1} (1 to 64; drops faces touching an unselected face or an open edge, so it undoes grow on an inner region), {"mirror":rule,"axis":"x","at":0,"tolerance":0.0001} (the faces whose centres mirror the selected ones across the plane axis = at; selected faces with no partner are counted, not selected). Edge rules: {"loop":edgeRule} and {"ring":edgeRule} (walk across quads, stop at poles, triangles and boundaries; a ring seed list holds at most ${MAX_RING_SEEDS} edges). Either kind: {"checker":rule,"every":2,"offset":0} (every Nth selected element in index order, every 1 to ${MAX_CHECKER_EVERY}, offset 0 to every-1) and {"random":rule,"ratio":0.25,"seed":1} (ratio 0 to 1, whole-number seed; same seed, same result). ${DELIMITED_SELECTION_NOTES} ${SLOT_SELECTION_NOTES}`;

function ruleError(name, message) {
  return new TypeError(`Selection rule ${name}: ${message}`);
}

function assertOnlyKeys(name, node, allowed) {
  const extra = Object.keys(node).filter(key => key !== name && !allowed.includes(key));
  if (extra.length) throw ruleError(name, `unknown fields ${extra.join(', ')}; this rule takes ${[name, ...allowed].join(', ')}.`);
}

function integerInRange(name, field, value, minimum, maximum) {
  if (!Number.isInteger(value) || value < minimum || value > maximum) {
    throw ruleError(name, `${field} must be a whole number from ${minimum} to ${maximum}; got ${JSON.stringify(value)}.`);
  }
  return value;
}

function checkerMask(inner, node) {
  assertOnlyKeys('checker', node, ['every', 'offset']);
  const every = integerInRange('checker', 'every', node.every ?? 2, 1, MAX_CHECKER_EVERY);
  const offset = integerInRange('checker', 'offset', node.offset ?? 0, 0, every - 1);
  const mask = new Uint8Array(inner.length);
  let position = 0;
  for (let element = 0; element < inner.length; element += 1) {
    if (!inner[element]) continue;
    if (position % every === offset) mask[element] = 1;
    position += 1;
  }
  return mask;
}

function randomMask(inner, node) {
  assertOnlyKeys('random', node, ['ratio', 'seed']);
  const ratio = node.ratio;
  if (!Number.isFinite(ratio) || ratio < 0 || ratio > 1) {
    throw ruleError('random', `ratio must be a number from 0 to 1 (0.25 keeps about a quarter); got ${JSON.stringify(ratio)}.`);
  }
  const seed = integerInRange('random', 'seed', node.seed ?? 1, -2147483648, 2147483647);
  const mask = new Uint8Array(inner.length);
  for (let element = 0; element < inner.length; element += 1) {
    if (inner[element] && seededRandom(element, RANDOM_CHANNEL, seed) < ratio) mask[element] = 1;
  }
  return mask;
}

function linkedMask(mesh, inner, node) {
  if (node.delimit !== undefined || node.angle !== undefined) return delimitedLinkedMask(mesh, inner, node);
  assertOnlyKeys('linked', node, []);
  const seeds = [];
  for (let face = 0; face < inner.length; face += 1) if (inner[face]) seeds.push(face);
  const mask = new Uint8Array(mesh.faceCount);
  if (seeds.length === 0) return mask;
  for (const face of selectLinked(mesh, 'face', seeds)) mask[face] = 1;
  return mask;
}

function shrinkMask(mesh, inner, node, adjacency) {
  assertOnlyKeys('shrink', node, ['steps']);
  const steps = integerInRange('shrink', 'steps', node.steps ?? 1, 1, MAX_SHRINK_STEPS);
  const mask = inner.slice();
  for (let step = 0; step < steps; step += 1) {
    const previous = mask.slice();
    for (let face = 0; face < mesh.faceCount; face += 1) {
      if (!previous[face]) continue;
      if (adjacency.openFaces[face] || adjacency.neighbors[face].some(neighbor => !previous[neighbor])) mask[face] = 0;
    }
  }
  return mask;
}

function cellKey(x, y, z) {
  return `${x},${y},${z}`;
}

export function mirrorMask(inner, node, centroids, report) {
  assertOnlyKeys('mirror', node, ['axis', 'at', 'tolerance']);
  const axisIndex = MIRROR_AXES.indexOf(node.axis ?? 'x');
  if (axisIndex === -1) throw ruleError('mirror', `axis must be one of ${MIRROR_AXES.join(', ')}; got ${JSON.stringify(node.axis)}.`);
  const at = node.at ?? 0;
  if (!Number.isFinite(at)) throw ruleError('mirror', `at is the position of the mirror plane on the axis and must be a finite number; got ${JSON.stringify(at)}.`);
  const tolerance = node.tolerance ?? DEFAULT_MIRROR_TOLERANCE;
  if (!Number.isFinite(tolerance) || tolerance < MIN_MIRROR_TOLERANCE || tolerance > MAX_MIRROR_TOLERANCE) {
    throw ruleError('mirror', `tolerance must be a number from ${MIN_MIRROR_TOLERANCE} to ${MAX_MIRROR_TOLERANCE}; got ${JSON.stringify(node.tolerance)}.`);
  }
  const cells = new Map();
  const cellOf = value => Math.floor(value / tolerance);
  for (let face = 0; face < inner.length; face += 1) {
    const key = cellKey(cellOf(centroids[face * 3]), cellOf(centroids[face * 3 + 1]), cellOf(centroids[face * 3 + 2]));
    if (!cells.has(key)) cells.set(key, []);
    cells.get(key).push(face);
  }
  const mask = new Uint8Array(inner.length);
  let unmatched = 0;
  for (let face = 0; face < inner.length; face += 1) {
    if (!inner[face]) continue;
    const target = [centroids[face * 3], centroids[face * 3 + 1], centroids[face * 3 + 2]];
    target[axisIndex] = 2 * at - target[axisIndex];
    const partner = nearestFace(cells, centroids, target, tolerance, cellOf);
    if (partner === -1) unmatched += 1;
    else mask[partner] = 1;
  }
  report.mirrorUnmatched = (report.mirrorUnmatched ?? 0) + unmatched;
  return mask;
}

function nearestFace(cells, centroids, target, tolerance, cellOf) {
  const [cellX, cellY, cellZ] = target.map(cellOf);
  let best = -1;
  let bestDistance = tolerance;
  for (let dx = -1; dx <= 1; dx += 1) {
    for (let dy = -1; dy <= 1; dy += 1) {
      for (let dz = -1; dz <= 1; dz += 1) {
        for (const face of cells.get(cellKey(cellX + dx, cellY + dy, cellZ + dz)) ?? []) {
          const distance = Math.hypot(centroids[face * 3] - target[0], centroids[face * 3 + 1] - target[1], centroids[face * 3 + 2] - target[2]);
          if (distance <= bestDistance) {
            best = face;
            bestDistance = distance;
          }
        }
      }
    }
  }
  return best;
}

/** The mask for one new face rule; `inner` is the evaluated inner selection. `report.mirrorUnmatched` counts mirror misses. */
export function selectFacePattern(mesh, kind, node, inner, context, report) {
  switch (kind) {
    case 'linked': return linkedMask(mesh, inner, node);
    case 'shrink': return shrinkMask(mesh, inner, node, context.adjacency);
    case 'mirror': return mirrorMask(inner, node, context.centroids, report);
    case 'side': return sideMask(inner, node, context.centroids);
    case 'lasso': return lassoMask(mesh, 'face', node, context.centroids);
    case 'checker': return checkerMask(inner, node);
    case 'slot':
    case 'faceSet': return selectFaceLeaf(mesh, kind, node);
    default: return randomMask(inner, node);
  }
}

function selectedEdges(mask) {
  const edges = [];
  for (let edge = 0; edge < mask.length; edge += 1) if (mask[edge]) edges.push(edge);
  return edges;
}

function loopMask(mesh, seeds) {
  const mask = new Uint8Array(mesh.edgeCount);
  if (seeds.length === 0) return mask;
  const wanted = new Set(seeds);
  for (const loop of allEdgeLoops(mesh)) {
    if (!loop.some(edge => wanted.has(edge))) continue;
    for (const edge of loop) mask[edge] = 1;
  }
  return mask;
}

function ringMask(mesh, seeds) {
  const mask = new Uint8Array(mesh.edgeCount);
  let traced = 0;
  for (const seed of seeds) {
    if (mask[seed]) continue;
    traced += 1;
    if (traced > MAX_RING_SEEDS) {
      throw ruleError('ring', `the seed edges lie on more than ${MAX_RING_SEEDS} different rings; pass fewer seed edges, for example one edge per ring.`);
    }
    for (const edge of edgeRing(mesh, seed)) mask[edge] = 1;
  }
  return mask;
}

/** An edge rule of loop, ring, checker or random; `selectInner` evaluates the inner edge rule to a mask over edges. */
export function selectEdgePattern(mesh, rule, selectInner, depth = 0) {
  if (depth >= MAX_PATTERN_DEPTH) throw new RangeError(`Edge rule nesting deeper than ${MAX_PATTERN_DEPTH}; flatten the loop, ring, checker and random wrappers.`);
  const kind = EDGE_PATTERN_KEYS.find(key => rule[key] !== undefined);
  if (kind === 'similar') return selectSimilarEdges(mesh, rule, selectInner);
  if (ELEMENT_RULE_KINDS.includes(kind)) return selectElementPattern(mesh, 'edge', rule, selectInner, kind);
  assertOnlyKeys(kind, rule, kind === 'checker' ? ['every', 'offset'] : kind === 'random' ? ['ratio', 'seed'] : []);
  const inner = selectInner(rule[kind]);
  if (kind === 'checker') return checkerMask(inner, rule);
  if (kind === 'random') return randomMask(inner, rule);
  const seeds = selectedEdges(inner);
  return kind === 'loop' ? loopMask(mesh, seeds) : ringMask(mesh, seeds);
}

const ELEMENT_RULE_KINDS = ['side', 'linked', 'mirror', 'grow', 'shrink', 'lasso'];

/** The new edge and vertex rules (side, linked, mirror, grow, shrink, lasso) plus, for vertices, checker and random. */
function selectElementPattern(mesh, elementKind, node, selectInner, kind) {
  if (kind === 'lasso') return lassoMask(mesh, elementKind, node);
  const inner = selectInner(node[kind]);
  switch (kind) {
    case 'side': return sideMask(inner, node, elementCenters(mesh, elementKind), elementKind, elementKind === 'edge' ? '{"edges":[[0,1]]}' : '{"vertices":[3]}');
    case 'linked': return linkedElementMask(mesh, elementKind, inner, node);
    case 'mirror': return mirrorMask(inner, node, elementCenters(mesh, elementKind), {});
    case 'checker': return checkerMask(inner, node);
    case 'random': return randomMask(inner, node);
    default: return stepMask(mesh, elementKind, kind, inner, node);
  }
}

/** A vertex rule of similar, side, linked, mirror, grow, shrink, checker, random or lasso; `selectInner` evaluates the inner vertex rule. */
export function selectVertexPattern(mesh, rule, selectInner, depth = 0) {
  if (depth >= MAX_PATTERN_DEPTH) throw new RangeError(`Vertex rule nesting deeper than ${MAX_PATTERN_DEPTH}; flatten the wrappers.`);
  const kind = VERTEX_PATTERN_KEYS.find(key => rule[key] !== undefined);
  if (kind === 'similar') return selectSimilarVertices(mesh, rule, selectInner);
  if (kind === 'loop') return vertexLoopMask(mesh, selectInner(rule.loop), rule);
  if (kind === 'ring') return vertexRingMask(mesh, selectInner(rule.ring), rule);
  if (kind === 'checker' || kind === 'random') assertOnlyKeys(kind, rule, kind === 'checker' ? ['every', 'offset'] : ['ratio', 'seed']);
  return selectElementPattern(mesh, 'vertex', rule, selectInner, kind);
}

registerPatternRules({ face: selectFacePattern, edge: selectEdgePattern, vertex: selectVertexPattern });
