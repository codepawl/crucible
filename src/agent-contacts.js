import { worldPositionsOf } from './posed-bounds.js';
import { isLiveGeometry } from './live-geometry.js';
import { localBounds } from './oriented-size.js';
import { invalidField } from './field-error.js';
import { knownKeys } from './motion-validation.js';
import { contactDepth } from './agent-contact-depth.js';

const axes = [0, 1, 2];
const relations = ['clear', 'touch', 'attached'];
const maxFrames = 240;
const maxPairs = 8;

function integer(value, minimum, maximum, field) {
  if (!Number.isInteger(value) || value < minimum || value > maximum) {
    throw invalidField(field, value, `an integer from ${minimum} to ${maximum}`);
  }
  return value;
}

function checkPair(pair, index, ids) {
  const path = `measure.pairs[${index}]`;
  knownKeys(pair, ['from', 'to', 'relation', 'tolerance', 'fromPoint', 'toPoint'], path);
  if (!relations.includes(pair.relation)) throw invalidField(path + '.relation', pair.relation, relations.join(', '));
  if (pair.from === pair.to) throw invalidField(path, pair, 'two different node IDs');
  for (const side of ['from', 'to']) {
    if (!ids.has(pair[side])) throw invalidField(path + '.' + side, pair[side], 'an existing scene node ID');
    const point = pair[side + 'Point'];
    if (point === undefined) continue;
    if (pair.relation !== 'attached' || !Array.isArray(point) || point.length !== 3 || !axes.every(axis => Number.isFinite(point[axis]) && Math.abs(point[axis]) <= 1e6)) {
      throw invalidField(path + '.' + side + 'Point', point, 'a local [x,y,z] for attached only');
    }
  }
  const tolerance = pair.tolerance === undefined ? 0.0001 : pair.tolerance;
  if (!Number.isFinite(tolerance) || tolerance < 0) throw invalidField(path + '.tolerance', tolerance, 'a non-negative distance in metres');
  return { from: pair.from, to: pair.to, relation: pair.relation, tolerance, checked: 0, firstFrame: null, maxDeviation: 0 };
}

// Inspect scratch matrices and weights without publishing a frame, changing the playhead or rebaking light.
function contactPartsAt({ state, stagePose, publishShapeKeyWeights }, time, names) {
  const { graph, sampled, hiddenNodes } = stagePose(state, time, true);
  const parts = new Map();
  for (const name of names) {
    if (hiddenNodes.has(name)) continue;
    const node = state.recipe.nodes.find(entry => entry.id === name);
    if (node.assetPart) continue;
    const original = state.restParts.find(part => part.name === name);
    if (original?.collectionRender === false) continue;
    const part = { ...original, matrix: graph.getNode(name).worldMatrix };
    if (part.morph) {
      part.morph = { weights: part.morph.weights.slice() };
      publishShapeKeyWeights(part, sampled?.morphs);
    }
    if (part.skin) {
      const stage = state.skinStages.find(entry => entry.meshNodeId === name);
      if (stage) part.skin = stage.scratch;
      else part.unsupported = true;
    }
    const particle = state.recipe.particles?.systems.some(system => system.node === name);
    if (sampled?.geometries?.has(node.geometry) || particle || node.billboard || part.materialSlot !== undefined || node.instances) {
      part.unsupported = true;
    }
    parts.set(name, part);
  }
  return parts;
}

function anchor(part, point = [0, 0, 0]) {
  const matrix = part.matrix;
  return axes.map(axis => matrix[axis + 12] + point[0] * matrix[axis] + point[1] * matrix[axis + 4] + point[2] * matrix[axis + 8]);
}

function surface(part, budget) {
  if (part.surface) return part.surface;
  const { geometry, material } = part;
  if (!geometry?.indices?.length || isLiveGeometry(geometry) || part.unsupported || part.crowd || part.lods ||
      ['liquid', 'foliage', 'grass', 'water', 'fire', 'smoke'].includes(material?.tag) || material?.retro?.vertexSnap) return null;
  budget.elements -= (geometry.positions.length + geometry.indices.length) / 3;
  if (budget.elements < 0) throw budget;
  const positions = worldPositionsOf(part);
  if (!positions.every(Number.isFinite)) return null;
  part.surface = { positions, indices: geometry.indices, ...localBounds(positions) };
  return part.surface;
}

function measurePair(pair, parts, budget, meshGap) {
  if (budget.tests <= 0 || budget.elements < 0) throw budget;
  const first = parts.get(pair.from);
  const second = parts.get(pair.to);
  if (!first || !second) return 'Hidden or unavailable node';
  if (pair.relation === 'attached') {
    const a = anchor(first, pair.fromPoint);
    const b = anchor(second, pair.toPoint);
    const depth = Math.hypot(...axes.map(axis => a[axis] - b[axis]));
    return { depth, target: axes.map(axis => (a[axis] + b[axis]) / 2), size: depth };
  }
  const a = surface(first, budget);
  const b = surface(second, budget);
  if (!a || !b) return 'No CPU surface for this pose';
  const size = Math.max(...axes.map(axis => Math.max(a.max[axis] - a.min[axis], b.max[axis] - b.min[axis])));
  if (pair.relation === 'clear') return { ...contactDepth(a, b, budget), size };
  const result = meshGap(a, b, budget.tests);
  budget.tests -= result.pairsTested;
  if (!result.exact) throw budget;
  const target = axes.map(axis => (Math.max(a.min[axis], b.min[axis]) + Math.min(a.max[axis], b.max[axis])) / 2);
  return { depth: result.gap, target, size };
}

function recordSample(report, result, frame, fps) {
  if (typeof result === 'string') {
    report.unchecked ??= { firstFrame: frame, reason: result };
    return;
  }
  report.checked++;
  if (result.depth > report.tolerance + 1e-7) report.firstFrame ??= frame;
  if (result.depth <= report.maxDeviation) return;
  report.maxDeviation = result.depth;
  report.worstFrame = frame;
  if (report.firstFrame === null) return;
  const distance = Math.max(0.2, result.size * 1.5);
  const target = result.target;
  const eye = [target[0] + distance * 0.3, target[1] + distance * 0.15, target[2] + distance];
  report.review = { motionTime: frame / fps, camera: { eye, target } };
}

export function measureContacts(query, scene, meshGap) {
  const { recipe } = scene;
  knownKeys(query, ['kind', 'fps', 'startFrame', 'endFrame', 'pairs'], 'measure');
  const fps = integer(query.fps, 1, 120, 'measure.fps');
  const start = integer(query.startFrame === undefined ? 0 : query.startFrame, 0, 3600 * fps, 'measure.startFrame');
  const end = integer(query.endFrame, start, Math.min(3600 * fps, start + maxFrames - 1), 'measure.endFrame');
  if (!Array.isArray(query.pairs) || !query.pairs.length || query.pairs.length > maxPairs) {
    throw invalidField('measure.pairs', query.pairs, '1 to 8 pairs of nodes');
  }
  const ids = new Set(recipe.nodes.map(node => node.id));
  const pairs = Array.from(query.pairs, (pair, index) => checkPair(pair, index, ids));
  const names = new Set(pairs.flatMap(pair => [pair.from, pair.to]));
  const budget = { tests: 2000000, elements: 1000000 };
  for (let frame = start; frame <= end; frame++) {
    const parts = contactPartsAt(scene, frame / fps, names);
    for (const [index, pair] of pairs.entries()) {
      try {
        recordSample(pair, measurePair(query.pairs[index], parts, budget, meshGap), frame, fps);
      } catch (error) {
        if (error !== budget) throw error;
        recordSample(pair, 'Geometry budget exhausted. Use fewer frames or simpler meshes.', frame, fps);
      }
    }
  }
  if (!recipe.motion && !recipe.physics) {
    for (const pair of pairs) {
      if (pair.review) delete pair.review.motionTime;
    }
  }
  const complete = pairs.every(pair => !pair.unchecked);
  return { kind: 'contacts', unit: 'm', fps, startFrame: start, endFrame: end, complete, pairs };
}
