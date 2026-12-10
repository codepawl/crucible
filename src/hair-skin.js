// Hair on a skinned surface: every strand keeps the face and barycentric position of its guide root, and at a time
// it is carried from the rest triangle's frame to the same triangle in the posed surface. The frame is the unit edge,
// the unit face normal and their cross product, so a strand turns with its face and its root stays on the surface.

import { cross, normalized } from './particles.js';
import { createSkinPose, updateSkinPose } from './skinning.js';
import { skinnedWorldPositions } from './skinning-pose.js';
import { invalidField } from './field-error.js';

const ZERO_AREA = 1e-18;

/** Throw when the surface node has no skin binding, naming what to add. */
export function skinBindingOf(follow, surfaceId, path) {
  const binding = follow?.skinBindingOf?.(surfaceId);
  if (!binding) {
    throw invalidField(`${path}.skinned`, true, `left out, or set skin { armature } on node ${surfaceId} (the surface) with an armatures entry, because the surface has no skin to follow`);
  }
  return binding;
}

function posedWorldPositions(binding, surfaceId, follow, time) {
  const jointCount = binding.boneIds.length;
  const jointWorlds = new Float32Array(jointCount * 16);
  binding.boneIds.forEach((boneId, joint) => jointWorlds.set(follow.matrixAt(boneId, time), joint * 16));
  const meshWorld = follow.matrixAt(surfaceId, time);
  const pose = createSkinPose(jointCount);
  updateSkinPose(pose, jointWorlds, binding.skin.inverseBindMatrices, meshWorld, binding.skin.bindMatrix);
  return skinnedWorldPositions(binding.geometry, meshWorld, pose.jointMatrices);
}

function vertexAt(positions, vertex) {
  return [positions[vertex * 3], positions[vertex * 3 + 1], positions[vertex * 3 + 2]];
}

function faceFrame(positions, indices, face) {
  const corners = [0, 1, 2].map(corner => vertexAt(positions, indices[face * 3 + corner]));
  const edge = corners[1].map((value, axis) => value - corners[0][axis]);
  const other = corners[2].map((value, axis) => value - corners[0][axis]);
  const normalVector = cross(edge, other);
  if (Math.hypot(...normalVector) < ZERO_AREA) return null;
  const tangent = normalized(edge);
  const normal = normalized(normalVector);
  return { corners, tangent, normal, bitangent: cross(normal, tangent) };
}

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

// A direction carried from the rest face frame to the posed one, the way each strand point is.
function carryVector(vector, rest, posed) {
  const along = [dot(vector, rest.tangent), dot(vector, rest.bitangent), dot(vector, rest.normal)];
  return [0, 1, 2].map(axis => along[0] * posed.tangent[axis] + along[1] * posed.bitangent[axis] + along[2] * posed.normal[axis]);
}

/**
 * Follow the skin: `restPositions` is the surface at rest in world space, `indices` its triangles. Returns
 * `at(strands, time)`, the strands carried onto the surface posed at `time`.
 */
export function createSkinFollower({ restPositions, indices, binding, surfaceId, follow }) {
  return function at(strands, time) {
    const posedPositions = posedWorldPositions(binding, surfaceId, follow, time);
    const frames = new Map();
    const framesOf = face => {
      if (!frames.has(face)) frames.set(face, { rest: faceFrame(restPositions, indices, face), posed: faceFrame(posedPositions, indices, face) });
      return frames.get(face);
    };
    const roots = new Float64Array(strands.count * 3);
    const surfaceNormals = new Float64Array(strands.count * 3);
    const controls = strands.controls.map((points, strand) => {
      const { rest, posed } = framesOf(strands.faces[strand]);
      if (!rest || !posed) {
        roots.set(points[0], strand * 3);
        surfaceNormals.set(strands.surfaceNormals.subarray(strand * 3, strand * 3 + 3), strand * 3);
        return points;
      }
      const anchorRest = strands.anchors.subarray(strand * 3, strand * 3 + 3);
      const anchorPosed = [0, 1, 2].map(axis => rest.corners.reduce((sum, _, corner) => sum + strands.barycentrics[strand * 3 + corner] * posed.corners[corner][axis], 0));
      const carried = points.map(point => {
        const offset = point.map((value, axis) => value - anchorRest[axis]);
        const along = [dot(offset, rest.tangent), dot(offset, rest.bitangent), dot(offset, rest.normal)];
        return anchorPosed.map((value, axis) => value + along[0] * posed.tangent[axis] + along[1] * posed.bitangent[axis] + along[2] * posed.normal[axis]);
      });
      roots.set(carried[0], strand * 3);
      surfaceNormals.set(carryVector(strands.surfaceNormals.subarray(strand * 3, strand * 3 + 3), rest, posed), strand * 3);
      return carried;
    });
    return { ...strands, roots, controls, surfaceNormals };
  };
}
