import { TAG_PREFIX, meshTags } from './mesh-data.js';
import { MATERIAL_SLOT_ATTRIBUTE } from './mesh-operations.js';
import { faceCentroids, faceNormals } from './mesh-normals.js';
import { selectFaces } from './mesh-select.js';
import { subdivideMesh } from './mesh-subdivide.js';
import './mesh-select-rules.js';

// Turns a set of picked face numbers into a face selection rule that finds the same faces again after the mesh is rebuilt,
// because face numbers do not survive a rebuild and a rule such as "faces facing up" does. The rule is plain JSON for
// `selectFaces` and for every mesh edit that takes a `select` rule.
//
// Candidates run from the simplest to the most specific and each is judged by the library's own evaluator:
// all faces, a tag, a material slot, a face set, a normal direction, a box in object space, the connected part that holds
// the pick, then any two of those joined with `and`. Margins are chosen to survive a rebuild (a wide angle, a padded box),
// not to fit as tightly as possible.
//
// `exact` says the rule selects exactly the picked faces on this mesh. `robust` says it also selects the same region (area
// within 2 percent, same centre) on copies of the mesh subdivided once and twice (flat, so areas compare); those copies are built only when the mesh has at most
// `robustFaceCap` faces (the copies have four and sixteen times as many, and building them plus two evaluations per exact candidate is the
// whole cost), and above the cap `robust` is false and `robustChecked` is false. A robust candidate beats a simpler fragile one.
// Without an exact rule the result is the closest rule with its precision and recall and `exact: false`, plus the explicit
// indices as `fallback` (flagged `fragile`, since they break when the mesh is rebuilt).

export const DESCRIBE_SELECTION_LIMITS = Object.freeze({ maxFaces: 400_000, maxCandidates: 120, axisSnapDegrees: 8, robustFaceCap: 20_000 });
const NICE_ANGLES = Object.freeze([1, 2, 3, 5, 8, 10, 15, 20, 25, 30, 40, 45, 60, 75, 90, 120, 150]);
const AXIS_WORDS = Object.freeze([
  { direction: [0, 1, 0], words: 'facing up' },
  { direction: [0, -1, 0], words: 'facing down' },
  { direction: [1, 0, 0], words: 'facing right' },
  { direction: [-1, 0, 0], words: 'facing left' },
  { direction: [0, 0, 1], words: 'facing the front' },
  { direction: [0, 0, -1], words: 'facing the back' },
]);
const FACE_SET_ATTRIBUTE = 'face_set';
const AREA_TOLERANCE = 0.02;
const CENTRE_TOLERANCE = 0.02;
const AXES = Object.freeze([0, 1, 2]);

function plural(count, one, many) {
  return count === 1 ? one : many;
}

function shortNumber(value) {
  return String(Number(value.toFixed(4)));
}

function validatePick(mesh, faceIndices, limits) {
  if (!mesh || !(mesh.faceOffsets instanceof Uint32Array || mesh.faceOffsets instanceof Int32Array || Array.isArray(mesh.faceOffsets)) || !Number.isInteger(mesh.faceCount)) {
    throw new TypeError('describeFaceSelection needs a polygon mesh (createMeshData) as its first argument.');
  }
  if (mesh.faceCount > limits.maxFaces) {
    throw new RangeError(`describeFaceSelection reads at most ${limits.maxFaces} faces; this mesh has ${mesh.faceCount}. Pass options.maxFaces to raise the cap or describe a smaller mesh.`);
  }
  if (!Array.isArray(faceIndices) || faceIndices.length === 0) {
    throw new TypeError('describeFaceSelection needs faceIndices, a nonempty array of face numbers.');
  }
  const picked = new Uint8Array(mesh.faceCount);
  for (const face of faceIndices) {
    if (!Number.isInteger(face) || face < 0 || face >= mesh.faceCount) {
      throw new RangeError(`Face index ${face} is outside 0..${mesh.faceCount - 1}; pass face numbers of this mesh.`);
    }
    picked[face] = 1;
  }
  return picked;
}

function pickedList(picked) {
  const list = [];
  for (let face = 0; face < picked.length; face++) if (picked[face]) list.push(face);
  return list;
}

function faceBounds(mesh, faces) {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (const face of faces) {
    for (let corner = mesh.faceOffsets[face]; corner < mesh.faceOffsets[face + 1]; corner++) {
      const base = mesh.cornerVertices[corner] * 3;
      for (const axis of AXES) {
        min[axis] = Math.min(min[axis], mesh.positions[base + axis]);
        max[axis] = Math.max(max[axis], mesh.positions[base + axis]);
      }
    }
  }
  return { min, max };
}

function meshSize(mesh) {
  const { min, max } = faceBounds(mesh, Array.from({ length: mesh.faceCount }, (_, face) => face));
  return Math.hypot(max[0] - min[0], max[1] - min[1], max[2] - min[2]) || 1;
}

function normalRule(mesh, picked, list) {
  const normals = faceNormals(mesh).normals;
  const mean = [0, 0, 0];
  for (const face of list) for (const axis of AXES) mean[axis] += normals[face * 3 + axis];
  const length = Math.hypot(...mean);
  if (length < 1e-6) return null;
  let direction = mean.map(value => value / length);
  for (const { direction: axisDirection } of AXIS_WORDS) {
    const cosine = direction[0] * axisDirection[0] + direction[1] * axisDirection[1] + direction[2] * axisDirection[2];
    if (Math.acos(Math.min(1, cosine)) * 180 / Math.PI <= DESCRIBE_SELECTION_LIMITS.axisSnapDegrees) {
      direction = axisDirection;
      break;
    }
  }
  let widest = 0;
  let nearestOutside = Infinity;
  for (let face = 0; face < mesh.faceCount; face++) {
    const cosine = normals[face * 3] * direction[0] + normals[face * 3 + 1] * direction[1] + normals[face * 3 + 2] * direction[2];
    const degrees = Math.acos(Math.max(-1, Math.min(1, cosine))) * 180 / Math.PI;
    if (picked[face]) widest = Math.max(widest, degrees);
    else nearestOutside = Math.min(nearestOutside, degrees);
  }
  // The largest nice angle that is at most half the gap to the nearest unpicked normal: wide enough for a rebuilt mesh whose
  // normals drift a little, and far enough from the other faces not to leak into them.
  const half = nearestOutside === Infinity ? 90 : widest + (nearestOutside - widest) / 2;
  const nice = [...NICE_ANGLES].reverse().find(angle => angle > widest && angle <= half);
  const maxAngle = nice ?? Math.min(180, Math.max(Math.ceil(widest * 10) / 10, Math.round(half * 10) / 10));
  return { normal: direction.map(value => Math.round(value * 1e3) / 1e3), maxAngle };
}

// Bounds written out to a grid a hundred thousandth of the mesh size wide, rounded away from the faces, so the numbers read cleanly
// and still hold every vertex of the picked faces.
function outwardBounds(min, max, size) {
  const step = 10 ** Math.floor(Math.log10(size * 1e-5));
  const decimals = Math.max(0, -Math.log10(step));
  const clean = value => Number(value.toFixed(decimals));
  return { min: min.map(value => clean(Math.floor(value / step) * step)), max: max.map(value => clean(Math.ceil(value / step) * step)) };
}

// A box is exact by construction: each side sits on the picked faces' own vertex bounds, so the children of a picked face, at any
// depth of subdivision, have centroids inside and the children of an unpicked neighbour have centroids outside. A side with no
// unpicked face beyond it (the edge of the mesh) moves out by a quarter of the mesh size so growth cannot escape.
function paddedBox(mesh, picked, list, size) {
  const bounds = faceBounds(mesh, list);
  const centroids = faceCentroids(mesh);
  const blockedBelow = [false, false, false];
  const blockedAbove = [false, false, false];
  for (let face = 0; face < mesh.faceCount; face++) {
    if (picked[face]) continue;
    for (const axis of AXES) {
      const others = AXES.filter(other => other !== axis);
      const reachable = others.every(other => centroids[face * 3 + other] >= bounds.min[other] && centroids[face * 3 + other] <= bounds.max[other]);
      if (!reachable) continue;
      const value = centroids[face * 3 + axis];
      if (value > bounds.max[axis]) blockedAbove[axis] = true;
      if (value < bounds.min[axis]) blockedBelow[axis] = true;
    }
  }
  const open = size / 4;
  const min = bounds.min.map((value, axis) => (blockedBelow[axis] ? value : value - open));
  const max = bounds.max.map((value, axis) => (blockedAbove[axis] ? value : value + open));
  return outwardBounds(min, max, size);
}

// The picked face nearest the centre of the pick seeds a connected-part rule; its box is that face's own vertex bounds.
function seedBoxRule(mesh, list, size) {
  const centroids = faceCentroids(mesh);
  const centre = AXES.map(axis => list.reduce((sum, face) => sum + centroids[face * 3 + axis], 0) / list.length);
  let seed = list[0];
  let nearest = Infinity;
  for (const face of list) {
    const distance = Math.hypot(...AXES.map(axis => centroids[face * 3 + axis] - centre[axis]));
    if (distance < nearest) {
      nearest = distance;
      seed = face;
    }
  }
  const { min, max } = faceBounds(mesh, [seed]);
  return { inside: outwardBounds(min, max, size) };
}

function leafCandidates(mesh, picked, list) {
  const candidates = [];
  const first = list[0];
  const faceAttributes = mesh.attributes?.face ?? {};
  if (list.length < mesh.faceCount) {
    for (const tag of meshTags(mesh)) {
      if (faceAttributes[TAG_PREFIX + tag].data[first]) candidates.push({ rule: { tag }, kind: 'tag', tag });
    }
    const slots = faceAttributes[MATERIAL_SLOT_ATTRIBUTE]?.data;
    if (slots) candidates.push({ rule: { slot: slots[first] }, kind: 'slot', slot: slots[first] });
    const faceSets = faceAttributes[FACE_SET_ATTRIBUTE];
    if (faceSets?.size === 1) candidates.push({ rule: { faceSet: faceSets.data[first] }, kind: 'faceSet', faceSet: faceSets.data[first] });
    const normal = normalRule(mesh, picked, list);
    if (normal) candidates.push({ rule: normal, kind: 'normal' });
    const box = paddedBox(mesh, picked, list, meshSize(mesh));
    candidates.push({ rule: { inside: box }, kind: 'inside' });
    const seedBox = seedBoxRule(mesh, list, meshSize(mesh));
    candidates.push({ rule: { linked: seedBox }, kind: 'linked', seedBox: seedBox.inside });
  }
  return candidates;
}

function safeMask(mesh, rule) {
  try {
    return selectFaces(mesh, rule);
  } catch {
    return null;
  }
}

function compare(mask, picked) {
  let both = 0;
  let selected = 0;
  let wanted = 0;
  for (let face = 0; face < picked.length; face++) {
    if (mask[face]) selected++;
    if (picked[face]) wanted++;
    if (mask[face] && picked[face]) both++;
  }
  return { both, selected, wanted, precision: selected === 0 ? 0 : both / selected, recall: wanted === 0 ? 0 : both / wanted };
}

function intersect(first, second) {
  const mask = new Uint8Array(first.length);
  for (let face = 0; face < first.length; face++) mask[face] = first[face] & second[face];
  return mask;
}

/** The area and the area-weighted centre of the faces a mask selects. */
function regionOf(mesh, mask) {
  const centroids = faceCentroids(mesh);
  let area = 0;
  const weighted = [0, 0, 0];
  for (let face = 0; face < mesh.faceCount; face++) {
    if (!mask[face]) continue;
    const start = mesh.faceOffsets[face];
    const end = mesh.faceOffsets[face + 1];
    const base = mesh.cornerVertices[start] * 3;
    let faceArea = 0;
    for (let corner = start + 1; corner + 1 < end; corner++) {
      const first = mesh.cornerVertices[corner] * 3;
      const second = mesh.cornerVertices[corner + 1] * 3;
      const edgeA = AXES.map(axis => mesh.positions[first + axis] - mesh.positions[base + axis]);
      const edgeB = AXES.map(axis => mesh.positions[second + axis] - mesh.positions[base + axis]);
      faceArea += 0.5 * Math.hypot(edgeA[1] * edgeB[2] - edgeA[2] * edgeB[1], edgeA[2] * edgeB[0] - edgeA[0] * edgeB[2], edgeA[0] * edgeB[1] - edgeA[1] * edgeB[0]);
    }
    area += faceArea;
    for (const axis of AXES) weighted[axis] += faceArea * centroids[face * 3 + axis];
  }
  return { area, centre: weighted.map(value => (area === 0 ? 0 : value / area)) };
}

function holdsOnFinerCopy(rule, original, finer, size) {
  const mask = safeMask(finer.mesh, rule);
  if (!mask) return false;
  const after = regionOf(finer.mesh, mask);
  const before = original;
  if (Math.abs(after.area - before.area) > AREA_TOLERANCE * Math.max(before.area, 1e-12)) return false;
  return Math.hypot(...AXES.map(axis => after.centre[axis] - before.centre[axis])) <= CENTRE_TOLERANCE * size;
}

function clauseOf(candidate) {
  switch (candidate.kind) {
    case 'normal': {
      const axis = AXIS_WORDS.find(({ direction }) => direction.every((value, index) => value === candidate.rule.normal[index]));
      return axis ? axis.words : `facing toward (${candidate.rule.normal.map(shortNumber).join(', ')})`;
    }
    case 'slot': return `using material slot ${candidate.slot}`;
    case 'faceSet': return `in face set ${candidate.faceSet}`;
    case 'tag': return `tagged ${candidate.tag}`;
    case 'inside': {
      const { min, max } = candidate.rule.inside;
      return `inside the box ${['x', 'y', 'z'].map((name, axis) => `${name} ${shortNumber(min[axis])} to ${shortNumber(max[axis])}`).join(', ')} in the part's own space`;
    }
    case 'linked': {
      const { min, max } = candidate.seedBox;
      const centre = min.map((value, axis) => shortNumber((value + max[axis]) / 2));
      return `in the connected part that holds the face near (${centre.join(', ')})`;
    }
    default: return '';
  }
}

function sentenceOf(parts, count, faceCount) {
  if (parts.length === 0) return `all ${faceCount} faces`;
  return `the ${count} ${plural(count, 'face', 'faces')} ${parts.map(clauseOf).join(' and ')}`;
}

function qualityOf(measure) {
  return measure.precision * measure.recall === 0 ? 0 : 2 * measure.precision * measure.recall / (measure.precision + measure.recall);
}

/**
 * The simplest robust selection rule that picks exactly `faceIndices` on `mesh`, with a plain sentence.
 * Returns { rule, exact, robust, robustChecked, precision, recall, fragile, sentence, fallback? }. When no rule is exact, `rule` is
 * the closest one with its honest precision and recall and `fallback` holds the explicit indices (`fragile: true`).
 * options: { maxFaces, maxCandidates, robustFaceCap }.
 */
export function describeFaceSelection(mesh, faceIndices, options = {}) {
  const limits = { ...DESCRIBE_SELECTION_LIMITS, ...options };
  const picked = validatePick(mesh, faceIndices, limits);
  const list = pickedList(picked);
  if (list.length === mesh.faceCount) {
    return { rule: { all: true }, exact: true, robust: true, robustChecked: false, precision: 1, recall: 1, fragile: false, sentence: sentenceOf([], list.length, mesh.faceCount) };
  }

  const size = meshSize(mesh);
  const checkRobust = mesh.faceCount <= limits.robustFaceCap;
  let copies = null;
  let original = null;
  const robustnessOf = rule => {
    if (!checkRobust) return false;
    if (!copies) {
      const once = subdivideMesh(mesh, { levels: 1, mode: 'simple' });
      copies = [once, subdivideMesh(once, { levels: 1, mode: 'simple' })];
      original = regionOf(mesh, picked);
    }
    return copies.every(copy => holdsOnFinerCopy(rule, original, { mesh: copy }, size));
  };

  const leaves = leafCandidates(mesh, picked, list)
    .map(candidate => ({ ...candidate, mask: safeMask(mesh, candidate.rule) }))
    .filter(candidate => candidate.mask);
  const trials = leaves.map(candidate => ({ parts: [candidate], mask: candidate.mask }));
  for (let first = 0; first < leaves.length; first++) {
    for (let second = first + 1; second < leaves.length; second++) {
      if (leaves[first].kind === leaves[second].kind) continue;
      trials.push({ parts: [leaves[first], leaves[second]], mask: intersect(leaves[first].mask, leaves[second].mask) });
    }
  }
  let closest = null;
  let firstExact = null;
  for (const trial of trials.slice(0, limits.maxCandidates)) {
    const measure = compare(trial.mask, picked);
    const rule = trial.parts.length === 1 ? trial.parts[0].rule : { and: trial.parts.map(part => part.rule) };
    const result = { rule, ...measure, parts: trial.parts };
    if (measure.precision === 1 && measure.recall === 1) {
      const verified = compare(selectFaces(mesh, rule), picked);
      if (verified.precision === 1 && verified.recall === 1) {
        const exact = { rule, exact: true, robust: robustnessOf(rule), robustChecked: checkRobust, precision: 1, recall: 1, fragile: false, sentence: sentenceOf(trial.parts, measure.selected, mesh.faceCount) };
        if (exact.robust) return exact;
        firstExact ??= exact;
        continue;
      }
    }
    if (!closest || qualityOf(result) > qualityOf(closest)) closest = result;
  }
  if (firstExact) return firstExact;
  const fallback = { rule: { faces: list }, fragile: true, sentence: `the ${list.length} ${plural(list.length, 'face', 'faces')} with these numbers, which change when the mesh is rebuilt` };
  if (!closest) return { ...fallback, exact: true, robust: false, robustChecked: checkRobust, precision: 1, recall: 1 };
  return {
    rule: closest.rule,
    exact: false,
    robust: false,
    robustChecked: checkRobust,
    precision: closest.precision,
    recall: closest.recall,
    fragile: false,
    sentence: `about ${sentenceOf(closest.parts, closest.selected, mesh.faceCount)}, which is ${closest.both} of the ${list.length} picked faces and ${closest.selected - closest.both} others`,
    fallback,
  };
}
