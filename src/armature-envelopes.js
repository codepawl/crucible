import { boneTails } from './rig.js';

// Bone envelopes: each bone of an armature of the recipe `armatures` list can carry { envelopeHeadRadius, envelopeTailRadius,
// envelopeDistance, envelopeWeight? }. A vertex gets full weight inside the capsule around the head to tail segment (the radius
// runs linearly from the head radius to the tail radius), a smoothstep falloff to zero across the envelope distance beyond it, and
// the bone's weight multiplier scales that. Each edit returns a new armature and never changes its input. Like the other bone
// flags these keys are library data: `normalizeArmatures` does not accept them (`stripBoneFlags` removes them) and no recipe
// field or tool reaches them.

export const MAX_ENVELOPE_BONES = 128;
export const MAX_ENVELOPE_LENGTH = 1e6;
export const MAX_ENVELOPE_MULTIPLIER = 100;
/** Vertices times bones one call evaluates (100,000 vertices with 200 bones). */
export const MAX_ENVELOPE_WORK = 20_000_000;
const INFLUENCES = 4;
const ZERO_LENGTH_SQUARED = 1e-18;
const UNREACHED_POLICIES = ['nearest', 'zero', 'error'];

function fail(tool, message) {
  return new RangeError(`${tool}: ${message}`);
}

function readArmature(tool, armature) {
  if (!armature || typeof armature !== 'object' || !Array.isArray(armature.bones) || armature.bones.length === 0 || armature.bones.length > MAX_ENVELOPE_BONES) {
    throw fail(tool, `needs an armature with 1 to ${MAX_ENVELOPE_BONES} bones, such as { id: "rig", bones: [{ name: "root", parent: null, head: [0, 0, 0], tail: [0, 1, 0] }] }; got ${JSON.stringify(armature)?.slice(0, 60)}.`);
  }
  return armature;
}

function readBounded(tool, value, label, limit) {
  if (!Number.isFinite(value) || value < 0 || value > limit) {
    throw fail(tool, `${label} must be a finite number from 0 to ${limit}; got ${JSON.stringify(value)}.`);
  }
  return value;
}

/**
 * Gives `bone` an envelope: `headRadius` and `tailRadius` (the tail radius defaults to the head radius) are the radii of the
 * full-weight capsule, `distance` (default 0, a hard edge) is how far beyond it the weight falls to zero, and `weight` (default 1)
 * multiplies the bone's weight where it competes with other bones. Radii and distance are from 0 to 1,000,000, the multiplier from
 * 0 to 100. A multiplier of 1 is not written.
 */
export function setBoneEnvelope(armature, bone, { headRadius, tailRadius = headRadius, distance = 0, weight = 1 } = {}) {
  const tool = 'setBoneEnvelope';
  readArmature(tool, armature);
  const index = armature.bones.findIndex(candidate => candidate.name === bone);
  if (index < 0) {
    const known = armature.bones.slice(0, 8).map(candidate => candidate.name).join(', ');
    throw fail(tool, `bone ${JSON.stringify(bone)} is not a bone of armature ${JSON.stringify(armature.id)}; pass one of: ${known}${armature.bones.length > 8 ? ', ...' : ''}.`);
  }
  const head = readBounded(tool, headRadius, 'headRadius', MAX_ENVELOPE_LENGTH);
  const tail = readBounded(tool, tailRadius, 'tailRadius', MAX_ENVELOPE_LENGTH);
  const reach = readBounded(tool, distance, 'distance', MAX_ENVELOPE_LENGTH);
  const multiplier = readBounded(tool, weight, 'weight', MAX_ENVELOPE_MULTIPLIER);
  const bones = armature.bones.map((candidate, position) => {
    if (position !== index) return candidate;
    const { envelopeWeight: _previous, ...rest } = candidate;
    const written = { ...rest, envelopeHeadRadius: head, envelopeTailRadius: tail, envelopeDistance: reach };
    if (multiplier !== 1) written.envelopeWeight = multiplier;
    return written;
  });
  return { ...armature, bones };
}

/** The envelope of each bone in bone order, or null for a bone that has none; the stored keys are checked again here. */
function readEnvelopes(tool, armature) {
  return armature.bones.map(bone => {
    if (bone.envelopeHeadRadius === undefined && bone.envelopeTailRadius === undefined && bone.envelopeDistance === undefined) return null;
    const label = `bone ${JSON.stringify(bone.name)}`;
    return {
      headRadius: readBounded(tool, bone.envelopeHeadRadius, `${label} envelopeHeadRadius`, MAX_ENVELOPE_LENGTH),
      tailRadius: readBounded(tool, bone.envelopeTailRadius, `${label} envelopeTailRadius`, MAX_ENVELOPE_LENGTH),
      distance: readBounded(tool, bone.envelopeDistance, `${label} envelopeDistance`, MAX_ENVELOPE_LENGTH),
      weight: readBounded(tool, bone.envelopeWeight ?? 1, `${label} envelopeWeight`, MAX_ENVELOPE_MULTIPLIER),
    };
  });
}

/** Names of the bones that carry an envelope, in bone order. */
export function bonesWithEnvelope(armature) {
  readArmature('bonesWithEnvelope', armature);
  return armature.bones.filter(bone => bone.envelopeHeadRadius !== undefined).map(bone => bone.name);
}

function readPositions(tool, positions, boneCount) {
  const valid = positions && typeof positions.length === 'number' && positions.length > 0 && positions.length % 3 === 0;
  if (!valid) throw fail(tool, `positions must be a Float32Array or array of x, y, z triples with at least one vertex; got ${positions?.length ?? JSON.stringify(positions)} values.`);
  const vertexCount = positions.length / 3;
  if (vertexCount * boneCount > MAX_ENVELOPE_WORK) {
    const allowed = Math.floor(MAX_ENVELOPE_WORK / boneCount);
    throw fail(tool, `${vertexCount} vertices with ${boneCount} bones is ${vertexCount * boneCount} pairs, over the limit of ${MAX_ENVELOPE_WORK}; pass at most ${allowed} vertices for this armature, or split the mesh.`);
  }
  for (let position = 0; position < positions.length; position++) {
    if (!Number.isFinite(positions[position])) throw fail(tool, `positions[${position}] (vertex ${Math.floor(position / 3)}) must be finite; got ${JSON.stringify(positions[position])}.`);
  }
  return vertexCount;
}

function smoothstep(fraction) {
  return fraction * fraction * (3 - 2 * fraction);
}

/** Per bone: head, segment, squared length and envelope, so the vertex loop does no lookups; null for a bone that gives no weight. */
function prepareCapsules(armature, envelopes) {
  const tails = boneTails(armature);
  return armature.bones.map((bone, index) => {
    const envelope = envelopes[index];
    if (bone.deform === false || envelope === null || envelope.weight === 0) return null;
    const along = [0, 1, 2].map(axis => tails[index][axis] - bone.head[axis]);
    const lengthSquared = along[0] * along[0] + along[1] * along[1] + along[2] * along[2];
    const isSphere = lengthSquared < ZERO_LENGTH_SQUARED;
    return { head: bone.head, along, lengthSquared: isSphere ? 0 : lengthSquared, envelope, reachSquaredLimit: (Math.max(envelope.headRadius, envelope.tailRadius) + envelope.distance) ** 2 };
  });
}

function capsuleWeight(capsule, x, y, z) {
  const { head, along, lengthSquared, envelope } = capsule;
  const dx = x - head[0];
  const dy = y - head[1];
  const dz = z - head[2];
  const fraction = lengthSquared === 0 ? 0 : Math.min(1, Math.max(0, (dx * along[0] + dy * along[1] + dz * along[2]) / lengthSquared));
  const offsetX = dx - along[0] * fraction;
  const offsetY = dy - along[1] * fraction;
  const offsetZ = dz - along[2] * fraction;
  const distanceSquared = offsetX * offsetX + offsetY * offsetY + offsetZ * offsetZ;
  if (distanceSquared > capsule.reachSquaredLimit) return 0;
  const radius = envelope.headRadius + (envelope.tailRadius - envelope.headRadius) * fraction;
  const distance = Math.sqrt(distanceSquared);
  if (distance <= radius) return envelope.weight;
  if (envelope.distance === 0 || distance >= radius + envelope.distance) return 0;
  return envelope.weight * smoothstep((radius + envelope.distance - distance) / envelope.distance);
}

function segmentDistanceSquared(bone, tail, x, y, z) {
  const along = [0, 1, 2].map(axis => tail[axis] - bone.head[axis]);
  const lengthSquared = along[0] * along[0] + along[1] * along[1] + along[2] * along[2];
  const dx = x - bone.head[0];
  const dy = y - bone.head[1];
  const dz = z - bone.head[2];
  const fraction = lengthSquared < ZERO_LENGTH_SQUARED ? 0 : Math.min(1, Math.max(0, (dx * along[0] + dy * along[1] + dz * along[2]) / lengthSquared));
  const offsetX = dx - along[0] * fraction;
  const offsetY = dy - along[1] * fraction;
  const offsetZ = dz - along[2] * fraction;
  return offsetX * offsetX + offsetY * offsetY + offsetZ * offsetZ;
}

/** The deforming bone whose head to tail segment is nearest the point; a tie goes to the lower bone index. */
function nearestDeformingBone(armature, tails, x, y, z) {
  let best = -1;
  let bestDistance = Infinity;
  armature.bones.forEach((bone, index) => {
    if (bone.deform === false) return;
    const distance = segmentDistanceSquared(bone, tails[index], x, y, z);
    if (distance < bestDistance) {
      best = index;
      bestDistance = distance;
    }
  });
  return best;
}

function writeVertex(influences, skinIndices, skinWeights, vertex) {
  influences.sort((first, second) => second.weight - first.weight || first.bone - second.bone);
  const kept = influences.slice(0, INFLUENCES);
  const total = kept.reduce((sum, influence) => sum + influence.weight, 0);
  kept.forEach((influence, slot) => {
    skinIndices[vertex * INFLUENCES + slot] = influence.bone;
    skinWeights[vertex * INFLUENCES + slot] = influence.weight / total;
  });
}

/**
 * Skin weights from bone envelopes: `positions` are x, y, z triples in the armature's space and the result is
 * `{ skinIndices, skinWeights, unreached }`, four joints per vertex with joint = bone index, so `{ ...geometry, skinIndices,
 * skinWeights }` goes straight into the skinning functions. A vertex has weight 1 from a bone while it is inside that bone's
 * capsule (the radius runs linearly from the head radius to the tail radius along the segment, measured to the nearest point of the
 * segment), and a smoothstep falloff to 0 across `envelopeDistance` beyond the radius. Each bone's weight is multiplied by its
 * `envelopeWeight`, the heaviest 4 are kept (lower bone index on a tie) and scaled to sum 1. A zero-length bone is a sphere of its
 * head radius. A bone without an envelope or marked `deform: false` gives no weight. `unreached` lists the vertices no envelope
 * reaches. `onUnreached` says what they get: 'nearest' (default) binds each fully to the deforming bone whose segment is
 * nearest (a tie goes to the lower bone index), 'zero' leaves all four weights 0, 'error' throws naming the first one and the
 * count. The work is vertices times bones, at most 20,000,000 (100,000 vertices with 200 bones, about a second); more is refused.
 */
export function computeEnvelopeSkinWeights(armature, positions, { onUnreached = 'nearest' } = {}) {
  const tool = 'computeEnvelopeSkinWeights';
  readArmature(tool, armature);
  if (!UNREACHED_POLICIES.includes(onUnreached)) throw fail(tool, `onUnreached must be one of ${UNREACHED_POLICIES.join(', ')}; got ${JSON.stringify(onUnreached)}.`);
  const envelopes = readEnvelopes(tool, armature);
  if (envelopes.every(envelope => envelope === null)) throw fail(tool, 'no bone carries an envelope; give at least one bone a headRadius with setBoneEnvelope.');
  if (armature.bones.every(bone => bone.deform === false)) throw fail(tool, 'every bone is marked deform: false, so nothing can carry weight; set deform back to true on at least one bone.');
  const vertexCount = readPositions(tool, positions, armature.bones.length);
  const capsules = prepareCapsules(armature, envelopes);
  const skinIndices = new Uint16Array(vertexCount * INFLUENCES);
  const skinWeights = new Float32Array(vertexCount * INFLUENCES);
  const unreached = [];
  for (let vertex = 0; vertex < vertexCount; vertex++) {
    const influences = [];
    for (let bone = 0; bone < capsules.length; bone++) {
      if (capsules[bone] === null) continue;
      const weight = capsuleWeight(capsules[bone], positions[vertex * 3], positions[vertex * 3 + 1], positions[vertex * 3 + 2]);
      if (weight > 0) influences.push({ bone, weight });
    }
    if (influences.length > 0) writeVertex(influences, skinIndices, skinWeights, vertex);
    else unreached.push(vertex);
  }
  if (unreached.length > 0 && onUnreached === 'error') {
    throw fail(tool, `${unreached.length} vertices are outside every envelope, the first is vertex ${unreached[0]}; pass onUnreached: "nearest" to bind them to the nearest deforming bone or "zero" to leave them unweighted, or grow a radius or a distance.`);
  }
  if (unreached.length > 0 && onUnreached === 'nearest') {
    const tails = boneTails(armature);
    for (const vertex of unreached) {
      skinIndices[vertex * INFLUENCES] = nearestDeformingBone(armature, tails, positions[vertex * 3], positions[vertex * 3 + 1], positions[vertex * 3 + 2]);
      skinWeights[vertex * INFLUENCES] = 1;
    }
  }
  return { skinIndices, skinWeights, unreached };
}
