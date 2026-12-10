import { TAG_PREFIX, meshTags } from './mesh-data.js';
import { MATERIAL_SLOT_ATTRIBUTE } from './mesh-operations.js';
import { faceNormals } from './mesh-normals.js';
import { selectFaces } from './mesh-select.js';
import './mesh-select-rules.js';

// Turns a set of picked face numbers into a face selection rule that finds the same faces again after the mesh is rebuilt,
// because face numbers do not survive a rebuild and a rule such as "faces facing up" does. The rule is plain JSON for
// `selectFaces` and for every mesh edit that takes a `select` rule.
//
// Candidates run from the simplest to the most specific and each is judged by the library's own evaluator:
// all faces, a tag, a material slot, a face set, a normal direction, a box in object space, the connected part that holds
// the pick, then any two of those joined with `and`. The first that selects exactly the picked faces wins. Without one the
// result is the closest rule with its precision and recall and `exact: false`, plus the explicit indices as `fallback`
// (flagged `fragile`, since they break when the mesh is rebuilt).

export const DESCRIBE_SELECTION_LIMITS = Object.freeze({ maxFaces: 400_000, maxCandidates: 120, axisSnapDegrees: 8 });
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
      for (let axis = 0; axis < 3; axis++) {
        min[axis] = Math.min(min[axis], mesh.positions[base + axis]);
        max[axis] = Math.max(max[axis], mesh.positions[base + axis]);
      }
    }
  }
  // Rounded outward so the rule reads cleanly and still holds every picked face.
  return { min: min.map(value => Math.floor(value * 1e4) / 1e4), max: max.map(value => Math.ceil(value * 1e4) / 1e4) };
}

function normalRule(mesh, picked, list) {
  const normals = faceNormals(mesh).normals;
  const mean = [0, 0, 0];
  for (const face of list) for (let axis = 0; axis < 3; axis++) mean[axis] += normals[face * 3 + axis];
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
  // Halfway between the picked and the nearest other face keeps the rule right on a rebuilt mesh with slightly different normals.
  const nice = NICE_ANGLES.find(angle => angle >= widest + 0.5 && angle <= nearestOutside - 0.5);
  const midpoint = nearestOutside === Infinity ? 180 : (widest + nearestOutside) / 2;
  const maxAngle = nice ?? Math.min(180, Math.max(Math.ceil(widest * 10) / 10, Math.round(midpoint * 10) / 10));
  const rounded = direction.map(value => Math.round(value * 1e3) / 1e3);
  return { normal: rounded, maxAngle };
}

function seedBoxRule(mesh, face) {
  const { min, max } = faceBounds(mesh, [face]);
  return { inside: { min, max } };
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
    candidates.push({ rule: { inside: faceBounds(mesh, list) }, kind: 'inside' });
    candidates.push({ rule: { linked: seedBoxRule(mesh, first) }, kind: 'linked', seedBox: seedBoxRule(mesh, first).inside });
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
      return `inside the box ${['x', 'y', 'z'].map((name, axis) => `${name} ${shortNumber(min[axis])} to ${shortNumber(max[axis])}`).join(', ')}`;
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
 * The simplest selection rule that picks exactly `faceIndices` on `mesh`, with a plain sentence.
 * Returns { rule, exact, precision, recall, fragile, sentence, fallback? }. When no rule is exact, `rule` is the closest
 * one with its honest precision and recall and `fallback` holds the explicit indices (`fragile: true`).
 * options: { maxFaces, maxCandidates }.
 */
export function describeFaceSelection(mesh, faceIndices, options = {}) {
  const limits = { ...DESCRIBE_SELECTION_LIMITS, ...options };
  const picked = validatePick(mesh, faceIndices, limits);
  const list = pickedList(picked);
  const everything = { rule: { all: true }, exact: true, precision: 1, recall: 1, fragile: false };
  if (list.length === mesh.faceCount) return { ...everything, sentence: sentenceOf([], list.length, mesh.faceCount) };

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
  for (const trial of trials.slice(0, limits.maxCandidates)) {
    const measure = compare(trial.mask, picked);
    const rule = trial.parts.length === 1 ? trial.parts[0].rule : { and: trial.parts.map(part => part.rule) };
    const result = { rule, ...measure, parts: trial.parts };
    if (measure.precision === 1 && measure.recall === 1) {
      const verified = compare(selectFaces(mesh, rule), picked);
      if (verified.precision === 1 && verified.recall === 1) {
        return { rule, exact: true, precision: 1, recall: 1, fragile: false, sentence: sentenceOf(trial.parts, measure.selected, mesh.faceCount) };
      }
    }
    if (!closest || qualityOf(result) > qualityOf(closest)) closest = result;
  }
  const fallback = { rule: { faces: list }, fragile: true, sentence: `the ${list.length} ${plural(list.length, 'face', 'faces')} with these numbers, which change when the mesh is rebuilt` };
  if (!closest) return { ...fallback, exact: true, precision: 1, recall: 1 };
  return {
    rule: closest.rule,
    exact: false,
    precision: closest.precision,
    recall: closest.recall,
    fragile: false,
    sentence: `about ${sentenceOf(closest.parts, closest.selected, mesh.faceCount)}, which is ${closest.both} of the ${list.length} picked faces and ${closest.selected - closest.both} others`,
    fallback,
  };
}
