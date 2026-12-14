import { mat3, mat4, quat, vec3 } from 'gl-matrix';
import { createDiagnosticBag, DEFAULT_MAX_FINDINGS } from '../../../src/diagnostic-bag.js';
import { buildChildrenMap, subtreeMeshNodes } from '../../../src/node-bounds.js';
import { columnLength } from '../../../src/oriented-size.js';
import { quaternionFromEuler } from '../../../src/rotation-euler.js';
import { createSceneBvhCache } from '../../../src/scene-bvh-cache.js';
import * as objectDataHooks from '../../../src/object-data-hooks.js';
import { parseAnchorName, resolveNodeAnchor, resolveNodeWorldBounds } from './anchors.js';
import { computeV2DependencyOrder, normalizePlaceList } from './schema.js';

// Pure-CPU topological 6-constraint DAG solver for crucible.scene v2.
// Supports rest_on, attach, align, keep_inside, clear_of, and offset/rotate with parent-space inverse transforms.

export const SOLVED_TOLERANCE = 2 ** -21;
export const MAX_CLEAR_OF_ITERATIONS = 8;

const DEGREE_TO_RADIAN = Math.PI / 180;
const AXIS_INDEX = Object.freeze({ x: 0, y: 1, z: 2 });
const AXIS_NAMES = Object.freeze(['x', 'y', 'z']);
const FOOTPRINT_SAMPLES = Object.freeze([
  [0.5, 0.5],
  [0.15, 0.15],
  [0.85, 0.15],
  [0.15, 0.85],
  [0.85, 0.85],
]);

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function normalizeRotationInput(rotation) {
  if (!rotation) {
    return [0, 0, 0, 1];
  }
  if (rotation.length === 3) {
    const out = quaternionFromEuler(
      quat.create(),
      rotation[0] * DEGREE_TO_RADIAN,
      rotation[1] * DEGREE_TO_RADIAN,
      rotation[2] * DEGREE_TO_RADIAN,
    );
    return [out[0], out[1], out[2], out[3]];
  }
  if (rotation.length === 4) {
    const length = Math.hypot(rotation[0], rotation[1], rotation[2], rotation[3]);
    if (!(length > 1e-12)) {
      return [0, 0, 0, 1];
    }
    if (Math.abs(length - 1) <= 2e-7) {
      return [rotation[0], rotation[1], rotation[2], rotation[3]];
    }
    return [rotation[0] / length, rotation[1] / length, rotation[2] / length, rotation[3] / length];
  }
  return [0, 0, 0, 1];
}

function localMatrixWithPivot(out, rotation, translation, scale, pivot) {
  mat4.fromRotationTranslationScale(out, rotation, translation, scale);
  if (pivot) {
    for (let axis = 0; axis < 3; axis++) {
      out[12 + axis] += pivot[axis] - out[axis] * pivot[0] - out[4 + axis] * pivot[1] - out[8 + axis] * pivot[2];
    }
  }
  return out;
}

function rotationQuaternionOfMatrix(matrix) {
  const col0 = vec3.normalize(vec3.create(), [matrix[0], matrix[1], matrix[2]]);
  const col1 = vec3.normalize(vec3.create(), [matrix[4], matrix[5], matrix[6]]);
  const col2 = vec3.normalize(vec3.create(), [matrix[8], matrix[9], matrix[10]]);
  const rotationMatrix = mat3.fromValues(
    col0[0], col0[1], col0[2],
    col1[0], col1[1], col1[2],
    col2[0], col2[1], col2[2],
  );
  return quat.normalize(quat.create(), quat.fromMat3(quat.create(), rotationMatrix));
}

function resolveSelfLocalFrame(node, anchorName, selfAnchor, currentWorldMatrix) {
  const customSpec = node.anchors?.[anchorName] ?? node.ports?.[anchorName];
  if (customSpec?.normal) {
    const length = Math.hypot(customSpec.normal[0], customSpec.normal[1], customSpec.normal[2]);
    const localNormal = [customSpec.normal[0] / length, customSpec.normal[1] / length, customSpec.normal[2] / length];
    let localUp;
    if (customSpec.up) {
      const upLength = Math.hypot(customSpec.up[0], customSpec.up[1], customSpec.up[2]);
      if (upLength > 1e-6) {
        localUp = [customSpec.up[0] / upLength, customSpec.up[1] / upLength, customSpec.up[2] / upLength];
      }
    }
    return { localNormal, localUp };
  }
  const parsed = parseAnchorName(anchorName);
  if (parsed?.kind === 'bounds' && parsed.direction) {
    const dirLength = Math.hypot(parsed.direction[0], parsed.direction[1], parsed.direction[2]);
    if (dirLength > 1e-6) {
      return {
        localNormal: [parsed.direction[0] / dirLength, parsed.direction[1] / dirLength, parsed.direction[2] / dirLength],
        localUp: undefined,
      };
    }
  }
  const worldQuat = rotationQuaternionOfMatrix(currentWorldMatrix);
  const invWorldQuat = quat.invert(quat.create(), worldQuat);
  const localNormalVec = vec3.transformQuat(vec3.create(), selfAnchor.normal, invWorldQuat);
  vec3.normalize(localNormalVec, localNormalVec);
  let localUp;
  if (selfAnchor.up) {
    const localUpVec = vec3.transformQuat(vec3.create(), selfAnchor.up, invWorldQuat);
    if (vec3.length(localUpVec) > 1e-6) {
      vec3.normalize(localUpVec, localUpVec);
      localUp = [localUpVec[0], localUpVec[1], localUpVec[2]];
    }
  }
  return {
    localNormal: [localNormalVec[0], localNormalVec[1], localNormalVec[2]],
    localUp,
  };
}

function defaultUpForNormal(normal) {
  const candidate = Math.abs(normal[1]) < 0.9 ? [0, 1, 0] : [0, 0, normal[1] >= 0 ? -1 : 1];
  const dotValue = candidate[0] * normal[0] + candidate[1] * normal[1] + candidate[2] * normal[2];
  const projected = vec3.fromValues(
    candidate[0] - dotValue * normal[0],
    candidate[1] - dotValue * normal[1],
    candidate[2] - dotValue * normal[2],
  );
  return vec3.normalize(projected, projected);
}

function anchorBasisMatrix(normal, upHint) {
  const forward = vec3.normalize(vec3.create(), normal);
  let up;
  if (upHint) {
    const dotValue = vec3.dot(upHint, forward);
    const projected = vec3.fromValues(
      upHint[0] - dotValue * forward[0],
      upHint[1] - dotValue * forward[1],
      upHint[2] - dotValue * forward[2],
    );
    up = vec3.length(projected) > 1e-6 ? vec3.normalize(projected, projected) : defaultUpForNormal(forward);
  } else {
    up = defaultUpForNormal(forward);
  }
  const right = vec3.cross(vec3.create(), up, forward);
  vec3.normalize(right, right);
  return mat3.fromValues(
    right[0], right[1], right[2],
    up[0], up[1], up[2],
    forward[0], forward[1], forward[2],
  );
}

function toleranceForValue(value) {
  return SOLVED_TOLERANCE * Math.max(1, Math.abs(value));
}

function isParentMatrixValid(parentWorld) {
  for (let axis = 0; axis < 3; axis++) {
    const length = columnLength(parentWorld, axis);
    if (!Number.isFinite(length) || length <= 1e-9) {
      return false;
    }
  }
  const determinant = mat4.determinant(parentWorld);
  return Number.isFinite(determinant) && Math.abs(determinant) > 1e-18;
}

function applyWorldDeltaToTranslation(node, worldDelta, parentWorld, bag) {
  const cleanedDelta = [
    Math.abs(worldDelta[0]) <= SOLVED_TOLERANCE ? 0 : worldDelta[0],
    Math.abs(worldDelta[1]) <= SOLVED_TOLERANCE ? 0 : worldDelta[1],
    Math.abs(worldDelta[2]) <= SOLVED_TOLERANCE ? 0 : worldDelta[2],
  ];
  if (cleanedDelta[0] === 0 && cleanedDelta[1] === 0 && cleanedDelta[2] === 0) {
    return false;
  }
  const inverseParent = mat4.invert(mat4.create(), parentWorld);
  if (!inverseParent || !isParentMatrixValid(parentWorld)) {
    bag.addError('INVALID_PARAM', {
      priority: 90,
      node_id: node.id,
      peer_node_id: node.parent ?? undefined,
      message: `Node "${node.id}" has a singular or zero-scale parent "${node.parent}" that cannot invert world translation.`,
      fix_hint: `Use positive nonzero scale on parent "${node.parent}".`,
    });
    return false;
  }
  const transformedDelta = vec3.transformMat4(vec3.create(), cleanedDelta, inverseParent);
  const transformedOrigin = vec3.transformMat4(vec3.create(), [0, 0, 0], inverseParent);
  const nextTranslation = [
    node.translation[0] + transformedDelta[0] - transformedOrigin[0],
    node.translation[1] + transformedDelta[1] - transformedOrigin[1],
    node.translation[2] + transformedDelta[2] - transformedOrigin[2],
  ];
  if (!nextTranslation.every(Number.isFinite)) {
    bag.addError('INVALID_PARAM', {
      priority: 90,
      node_id: node.id,
      message: `Solved translation for "${node.id}" is non-finite.`,
      fix_hint: 'Reduce constraint offsets or part dimensions.',
    });
    return false;
  }
  node.translation = nextTranslation;
  return true;
}

function applyWorldRotationToNode(node, worldRotationQuat, parentWorld, bag) {
  if (!isParentMatrixValid(parentWorld)) {
    bag.addError('INVALID_PARAM', {
      priority: 90,
      node_id: node.id,
      peer_node_id: node.parent ?? undefined,
      message: `Node "${node.id}" has a singular or zero-scale parent "${node.parent}" that cannot invert world rotation.`,
      fix_hint: `Use positive nonzero scale on parent "${node.parent}".`,
    });
    return false;
  }
  const parentRotationQuat = rotationQuaternionOfMatrix(parentWorld);
  const inverseParentRotation = quat.invert(quat.create(), parentRotationQuat);
  if (!inverseParentRotation) {
    bag.addError('INVALID_PARAM', {
      priority: 90,
      node_id: node.id,
      peer_node_id: node.parent ?? undefined,
      message: `Node "${node.id}" has a singular parent rotation.`,
      fix_hint: `Use valid transforms on parent "${node.parent}".`,
    });
    return false;
  }
  const localQuat = quat.normalize(quat.create(), quat.multiply(quat.create(), inverseParentRotation, worldRotationQuat));
  const dotCurrent = Math.abs(
    localQuat[0] * node.rotation[0]
    + localQuat[1] * node.rotation[1]
    + localQuat[2] * node.rotation[2]
    + localQuat[3] * node.rotation[3],
  );
  if (dotCurrent >= 1 - 1e-7) {
    return false;
  }
  node.rotation = [localQuat[0], localQuat[1], localQuat[2], localQuat[3]];
  return true;
}

function raycastMeshFootprintMaxY(meshNodes, footprintBounds, rayStartY, anchorContext, bvhCache) {
  const minX = footprintBounds.min[0];
  const maxX = footprintBounds.max[0];
  const minZ = footprintBounds.min[2];
  const maxZ = footprintBounds.max[2];
  let highestHitY = -Infinity;
  for (const meshNode of meshNodes) {
    const geometry = anchorContext.getGeometry(meshNode);
    if (!geometry || !geometry.positions?.length || !geometry.indices?.length) {
      continue;
    }
    const localIndex = bvhCache.getLocalMeshIndex(geometry);
    if (!localIndex) {
      continue;
    }
    const worldMatrix = anchorContext.getWorldMatrix(meshNode.id);
    if (!isParentMatrixValid(worldMatrix)) {
      continue;
    }
    for (const [fractionX, fractionZ] of FOOTPRINT_SAMPLES) {
      const rayX = minX + fractionX * (maxX - minX);
      const rayZ = minZ + fractionZ * (maxZ - minZ);
      try {
        const hit = localIndex.raycast(worldMatrix, {
          origin: [rayX, rayStartY, rayZ],
          direction: [0, -1, 0],
        });
        if (hit && Number.isFinite(hit.point?.[1]) && hit.point[1] > highestHitY) {
          highestHitY = hit.point[1];
        }
      } catch {
        // Ignore out-of-domain single ray samples and let remaining rays or fallback bounds handle placement.
      }
    }
  }
  return highestHitY > -Infinity ? highestHitY : null;
}

function parsePushAxis(pushAxis) {
  if (pushAxis === 'auto' || pushAxis === undefined) {
    return { mode: 'auto', axes: null, sign: 0 };
  }
  if (pushAxis.startsWith('+') || pushAxis.startsWith('-')) {
    return { mode: 'signed', axis: AXIS_INDEX[pushAxis.slice(1)], sign: pushAxis[0] === '+' ? 1 : -1 };
  }
  return { mode: 'axis', axis: AXIS_INDEX[pushAxis], sign: 0 };
}

function insideContainerAfterShift(bounds, shift, containerSpecs) {
  for (const container of containerSpecs) {
    for (const axisName of container.axes) {
      const axis = AXIS_INDEX[axisName];
      const nextMin = bounds.min[axis] + shift[axis];
      const nextMax = bounds.max[axis] + shift[axis];
      const tol = toleranceForValue(Math.max(Math.abs(bounds.min[axis]), Math.abs(bounds.max[axis])));
      if (nextMin < container.interiorMin[axis] - tol || nextMax > container.interiorMax[axis] + tol) {
        return false;
      }
    }
  }
  return true;
}

function boundsOverlapWithGap(first, second, activeAxes, gap, tolerance) {
  for (const axis of activeAxes) {
    const separation = Math.max(second.min[axis] - first.max[axis], first.min[axis] - second.max[axis]);
    if (separation >= gap - tolerance) {
      return false;
    }
  }
  return true;
}

function collectDescendantSet(nodeId, childrenById) {
  const descendants = new Set([nodeId]);
  const stack = [...(childrenById.get(nodeId) ?? [])];
  while (stack.length > 0) {
    const current = stack.pop();
    if (!current || descendants.has(current)) {
      continue;
    }
    descendants.add(current);
    const children = childrenById.get(current);
    if (children) {
      for (const childId of children) {
        stack.push(childId);
      }
    }
  }
  return descendants;
}

/**
 * Solve all `place` constraints in topological dependency order, updating node `translation` and unit XYZW `rotation`
 * in parent space while reporting conflicts or invalid transforms into `DiagnosticBag`.
 */
export function solveSceneV2Constraints({
  nodes = [],
  geometries = null,
  getGeometry = null,
  bvhCache = null,
  readRegion = null,
  authoredPoses = null,
  bag = null,
  maxFindings = DEFAULT_MAX_FINDINGS,
  ignore = null,
} = {}) {
  const ownsBag = !bag;
  const diagnosticBag = bag ?? createDiagnosticBag({ maxFindings, ignore });
  const cache = bvhCache ?? createSceneBvhCache();

  const clonedNodes = nodes.map(node => ({
    ...node,
    translation: node.translation ? [...node.translation] : [0, 0, 0],
    rotation: normalizeRotationInput(node.rotation),
    scale: node.scale ? [...node.scale] : [1, 1, 1],
  }));

  const nodesById = new Map(clonedNodes.map(node => [node.id, node]));
  const lookupNodesById = new Map();
  for (const node of clonedNodes) {
    lookupNodesById.set(node.id, node.geometry === undefined && node.geo !== undefined ? { ...node, geometry: node.id } : node);
  }

  const childrenById = new Map();
  for (const node of clonedNodes) {
    if (node.parent !== null && node.parent !== undefined) {
      let list = childrenById.get(node.parent);
      if (!list) {
        list = [];
        childrenById.set(node.parent, list);
      }
      list.push(node.id);
    }
  }
  const childrenNodesByParent = buildChildrenMap([...lookupNodesById.values()]);

  const resolveGeometry = node => {
    if (typeof getGeometry === 'function') {
      return getGeometry(node);
    }
    if (geometries instanceof Map) {
      return geometries.get(node.geometry);
    }
    if (isPlainObject(geometries)) {
      return geometries[node.geometry];
    }
    return undefined;
  };

  const worldMatrixCache = new Map();
  const identityMatrix = mat4.create();

  function getWorldMatrix(nodeId) {
    const cached = worldMatrixCache.get(nodeId);
    if (cached) {
      return cached;
    }
    const node = nodesById.get(nodeId);
    if (!node) {
      return identityMatrix;
    }
    const local = localMatrixWithPivot(mat4.create(), node.rotation, node.translation, node.scale, node.pivot);
    const world = node.parent !== null && node.parent !== undefined && nodesById.has(node.parent)
      ? mat4.multiply(local, getWorldMatrix(node.parent), local)
      : local;
    worldMatrixCache.set(nodeId, world);
    return world;
  }

  function invalidateSubtree(nodeId) {
    worldMatrixCache.delete(nodeId);
    const children = childrenById.get(nodeId);
    if (!children) {
      return;
    }
    for (const childId of children) {
      invalidateSubtree(childId);
    }
  }

  const anchorContext = {
    nodesById,
    childrenByParent: childrenNodesByParent,
    getWorldMatrix,
    getGeometry: resolveGeometry,
    readRegion: readRegion ?? undefined,
  };

  const order = computeV2DependencyOrder(clonedNodes, diagnosticBag);
  if (diagnosticBag.hasErrors) {
    return {
      ok: false,
      nodes: clonedNodes,
      order,
      ...(ownsBag ? diagnosticBag.toResult({ stage: 'solve', maxFindings }) : { findings: diagnosticBag.top(maxFindings), counts: diagnosticBag.counts }),
    };
  }

  const pendingPlaceIds = new Set(clonedNodes.filter(node => node.place !== undefined).map(node => node.id));

  for (const nodeId of order) {
    const node = nodesById.get(nodeId);
    if (!node) {
      continue;
    }
    const constraints = normalizePlaceList(node.place);
    if (!constraints || constraints.length === 0) {
      pendingPlaceIds.delete(nodeId);
      continue;
    }

    // Seed from authored base pose when tracked so offset/rotate never accumulate across repeated solves.
    if (authoredPoses) {
      const authored = authoredPoses.get(node.id);
      if (authored) {
        node.translation = authored.translation ? [...authored.translation] : [0, 0, 0];
        node.rotation = normalizeRotationInput(authored.rotation);
        invalidateSubtree(node.id);
      }
    }

    const parentWorld = node.parent !== null && node.parent !== undefined && nodesById.has(node.parent)
      ? getWorldMatrix(node.parent)
      : identityMatrix;

    if (!isParentMatrixValid(parentWorld)) {
      diagnosticBag.addError('INVALID_PARAM', {
        priority: 90,
        node_id: node.id,
        peer_node_id: node.parent ?? undefined,
        message: `Node "${node.id}" has a singular or zero-scale parent "${node.parent}".`,
        fix_hint: `Use positive nonzero scale on parent "${node.parent}".`,
      });
      pendingPlaceIds.delete(nodeId);
      continue;
    }

    const equalityConstraints = [];
    const transformConstraints = [];
    const keepInsideConstraints = [];
    const clearOfConstraints = [];
    for (const constraint of constraints) {
      if (constraint.kind === 'rest_on' || constraint.kind === 'attach' || constraint.kind === 'align') {
        equalityConstraints.push(constraint);
      } else if (constraint.kind === 'offset' || constraint.kind === 'rotate') {
        transformConstraints.push(constraint);
      } else if (constraint.kind === 'keep_inside') {
        keepInsideConstraints.push(constraint);
      } else if (constraint.kind === 'clear_of') {
        clearOfConstraints.push(constraint);
      }
    }

    const lockedAxes = new Set();
    let nodeFailed = false;

    const recordAnchorError = (error, peerId) => {
      const code = error?.code ?? 'INVALID_PARAM';
      diagnosticBag.addError(code, {
        priority: code === 'UNKNOWN_REF' ? 100 : 90,
        node_id: node.id,
        ...(peerId ? { peer_node_id: peerId } : {}),
        message: error.message,
      });
      nodeFailed = true;
    };

    // Phase 1: Equality constraints (attach, rest_on, align).
    for (const constraint of equalityConstraints) {
      if (nodeFailed) {
        break;
      }
      if (constraint.kind === 'attach') {
        for (const axis of [0, 1, 2]) {
          if (lockedAxes.has(axis)) {
            diagnosticBag.addError('CONFLICTING_CONSTRAINTS', {
              priority: 92,
              node_id: node.id,
              peer_node_id: constraint.to,
              message: `Node "${node.id}" attach conflicts with an earlier constraint locking the ${AXIS_NAMES[axis]} axis.`,
              fix_hint: 'Remove the conflicting equality constraint on the same axis.',
            });
            nodeFailed = true;
            break;
          }
          lockedAxes.add(axis);
        }
        if (nodeFailed) break;

        let targetAnchor;
        let selfAnchor;
        try {
          targetAnchor = resolveNodeAnchor(constraint.to, constraint.at ?? 'top', anchorContext);
          selfAnchor = resolveNodeAnchor(node.id, constraint.from ?? 'bottom', anchorContext);
        } catch (error) {
          recordAnchorError(error, constraint.to);
          break;
        }

        if (constraint.alignNormals !== false) {
          const selfLen = Math.hypot(selfAnchor.normal[0], selfAnchor.normal[1], selfAnchor.normal[2]);
          const targetLen = Math.hypot(targetAnchor.normal[0], targetAnchor.normal[1], targetAnchor.normal[2]);
          if (selfLen > 1e-6 && targetLen > 1e-6) {
            const selfNormal = vec3.fromValues(selfAnchor.normal[0] / selfLen, selfAnchor.normal[1] / selfLen, selfAnchor.normal[2] / selfLen);
            const targetNormal = vec3.fromValues(targetAnchor.normal[0] / targetLen, targetAnchor.normal[1] / targetLen, targetAnchor.normal[2] / targetLen);
            const desiredSelfNormal = vec3.negate(vec3.create(), targetNormal);
            const dotValue = vec3.dot(selfNormal, desiredSelfNormal);

            const rollDeg = constraint.roll ?? 0;
            let nextWorldQuat;
            if (rollDeg !== 0) {
              const fromName = constraint.from ?? 'bottom';
              const { localNormal, localUp } = resolveSelfLocalFrame(node, fromName, selfAnchor, getWorldMatrix(node.id));
              const selfBasis = anchorBasisMatrix(localNormal, localUp);
              const targetBasis = anchorBasisMatrix(desiredSelfNormal, targetAnchor.up);
              const rollQuat = quat.setAxisAngle(quat.create(), targetNormal, rollDeg * DEGREE_TO_RADIAN);
              const rollMatrix = mat3.fromQuat(mat3.create(), rollQuat);
              const rolledTargetBasis = mat3.multiply(mat3.create(), rollMatrix, targetBasis);
              const worldRotationMatrix = mat3.multiply(mat3.create(), rolledTargetBasis, mat3.transpose(mat3.create(), selfBasis));
              nextWorldQuat = quat.normalize(quat.create(), quat.fromMat3(quat.create(), worldRotationMatrix));
            } else {
              let alignQuat = quat.create();
              if (dotValue <= -1 + 1e-6) {
                const fallbackRef = Math.abs(selfNormal[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
                const orthogonalAxis = vec3.cross(vec3.create(), selfNormal, fallbackRef);
                vec3.normalize(orthogonalAxis, orthogonalAxis);
                quat.setAxisAngle(alignQuat, orthogonalAxis, Math.PI);
              } else if (dotValue < 1 - 1e-9) {
                quat.rotationTo(alignQuat, selfNormal, desiredSelfNormal);
                quat.normalize(alignQuat, alignQuat);
              }
              const currentWorldQuat = rotationQuaternionOfMatrix(getWorldMatrix(node.id));
              nextWorldQuat = quat.normalize(quat.create(), quat.multiply(quat.create(), alignQuat, currentWorldQuat));
            }
            if (applyWorldRotationToNode(node, nextWorldQuat, parentWorld, diagnosticBag)) {
              invalidateSubtree(node.id);
              try {
                selfAnchor = resolveNodeAnchor(node.id, constraint.from ?? 'bottom', anchorContext);
              } catch (error) {
                recordAnchorError(error, constraint.to);
                break;
              }
            }
          }
        }

        const offset = constraint.offset ?? 0;
        const targetPoint = vec3.scaleAndAdd(vec3.create(), targetAnchor.point, targetAnchor.normal, offset);
        const worldDelta = [
          targetPoint[0] - selfAnchor.point[0],
          targetPoint[1] - selfAnchor.point[1],
          targetPoint[2] - selfAnchor.point[2],
        ];
        const tol = toleranceForValue(Math.max(
          Math.abs(selfAnchor.point[0]), Math.abs(selfAnchor.point[1]), Math.abs(selfAnchor.point[2]),
          Math.abs(targetPoint[0]), Math.abs(targetPoint[1]), Math.abs(targetPoint[2]),
        ));
        if (Math.abs(worldDelta[0]) > tol || Math.abs(worldDelta[1]) > tol || Math.abs(worldDelta[2]) > tol) {
          if (applyWorldDeltaToTranslation(node, worldDelta, parentWorld, diagnosticBag)) {
            invalidateSubtree(node.id);
          }
        }
      } else if (constraint.kind === 'rest_on') {
        if (lockedAxes.has(1)) {
          diagnosticBag.addError('CONFLICTING_CONSTRAINTS', {
            priority: 92,
            node_id: node.id,
            peer_node_id: typeof constraint.to === 'string' ? constraint.to : undefined,
            message: `Node "${node.id}" rest_on conflicts with an earlier constraint locking the y axis.`,
            fix_hint: 'Remove the duplicate constraint locking Y on the same node.',
          });
          nodeFailed = true;
          break;
        }
        lockedAxes.add(1);

        let selfAnchor;
        let selfBounds;
        try {
          selfAnchor = resolveNodeAnchor(node.id, constraint.anchor ?? 'bottom', anchorContext);
          selfBounds = resolveNodeWorldBounds(node.id, anchorContext);
        } catch (error) {
          recordAnchorError(error);
          break;
        }

        let supportY;
        const offset = constraint.offset ?? 0;
        if (constraint.to === 'ground') {
          supportY = 0;
        } else if (constraint.to === undefined) {
          const excluded = collectDescendantSet(node.id, childrenById);
          const candidateMeshes = [];
          for (const candidate of clonedNodes) {
            if (excluded.has(candidate.id) || pendingPlaceIds.has(candidate.id)) {
              continue;
            }
            const geometry = resolveGeometry(candidate);
            if (!geometry?.positions?.length) {
              continue;
            }
            if (!selfBounds) {
              candidateMeshes.push(candidate);
              continue;
            }
            const candidateBounds = resolveNodeWorldBounds(candidate.id, anchorContext);
            if (!candidateBounds) {
              continue;
            }
            if (candidateBounds.max[0] >= selfBounds.min[0] - 1e-4 && candidateBounds.min[0] <= selfBounds.max[0] + 1e-4
              && candidateBounds.max[2] >= selfBounds.min[2] - 1e-4 && candidateBounds.min[2] <= selfBounds.max[2] + 1e-4) {
              candidateMeshes.push(candidate);
            }
          }
          if (constraint.surface !== 'bounds' && candidateMeshes.length > 0 && selfBounds) {
            const rayStartY = Math.max(selfBounds.max[1], selfBounds.min[1]) + 0.05;
            const hitY = raycastMeshFootprintMaxY(candidateMeshes, selfBounds, rayStartY, anchorContext, cache);
            supportY = hitY !== null ? hitY : 0;
          } else if (candidateMeshes.length > 0) {
            let maxBoundsY = -Infinity;
            for (const candidate of candidateMeshes) {
              const candidateBounds = resolveNodeWorldBounds(candidate.id, anchorContext);
              if (candidateBounds && candidateBounds.max[1] > maxBoundsY) {
                maxBoundsY = candidateBounds.max[1];
              }
            }
            supportY = maxBoundsY > -Infinity ? maxBoundsY : 0;
          } else {
            supportY = 0;
          }
        } else {
          let targetAnchor;
          let targetBounds;
          try {
            targetAnchor = resolveNodeAnchor(constraint.to, constraint.targetAnchor ?? 'top', anchorContext);
            targetBounds = resolveNodeWorldBounds(constraint.to, anchorContext);
          } catch (error) {
            recordAnchorError(error, constraint.to);
            break;
          }
          if (!targetBounds) {
            diagnosticBag.addError('INVALID_PARAM', {
              priority: 90,
              node_id: node.id,
              peer_node_id: constraint.to,
              message: `rest_on target "${constraint.to}" has no geometry bounds.`,
              fix_hint: 'Target a mesh or non-empty group node, or use "ground".',
            });
            nodeFailed = true;
            break;
          }
          const targetMeshes = subtreeMeshNodes(constraint.to, lookupNodesById, childrenNodesByParent);
          const footprint = selfBounds ?? { min: selfAnchor.point, max: selfAnchor.point };
          if (constraint.surface !== 'bounds' && targetMeshes.length > 0) {
            const rayStartY = Math.max(targetBounds.max[1], footprint.max[1]) + 1.0;
            const hitY = raycastMeshFootprintMaxY(targetMeshes, footprint, rayStartY, anchorContext, cache);
            supportY = hitY !== null ? hitY : targetAnchor.point[1];
          } else {
            supportY = targetAnchor.point[1];
          }
        }

        const targetY = supportY + offset;
        const deltaY = targetY - selfAnchor.point[1];
        const tol = toleranceForValue(Math.max(Math.abs(selfAnchor.point[1]), Math.abs(targetY)));
        if (Math.abs(deltaY) > tol) {
          if (applyWorldDeltaToTranslation(node, [0, deltaY, 0], parentWorld, diagnosticBag)) {
            invalidateSubtree(node.id);
          }
        }
      } else if (constraint.kind === 'align') {
        const axes = Array.isArray(constraint.axis) ? constraint.axis : [constraint.axis];
        const axisIndices = axes.map(axisName => AXIS_INDEX[axisName]);
        for (const axis of axisIndices) {
          if (lockedAxes.has(axis)) {
            diagnosticBag.addError('CONFLICTING_CONSTRAINTS', {
              priority: 92,
              node_id: node.id,
              peer_node_id: typeof constraint.to === 'string' ? constraint.to : undefined,
              message: `Node "${node.id}" align conflicts with an earlier constraint locking the ${AXIS_NAMES[axis]} axis.`,
              fix_hint: `Keep only one equality constraint claiming ${AXIS_NAMES[axis]} on "${node.id}".`,
            });
            nodeFailed = true;
            break;
          }
          lockedAxes.add(axis);
        }
        if (nodeFailed) break;

        const at = constraint.at ?? 'center';
        const targetAt = constraint.targetAt ?? at;
        const offset = constraint.offset ?? 0;

        let selfBounds = null;
        let selfAnchorPoint = null;
        try {
          if (at === 'min' || at === 'center' || at === 'max') {
            selfBounds = resolveNodeWorldBounds(node.id, anchorContext);
            if (!selfBounds) {
              throw new RangeError(`Empty group node "${node.id}" has no bounds for align at "${at}".`);
            }
          } else {
            selfAnchorPoint = resolveNodeAnchor(node.id, at, anchorContext).point;
          }
        } catch (error) {
          recordAnchorError(error);
          break;
        }

        let targetBounds = null;
        let targetAnchorPoint = null;
        if (typeof constraint.to === 'string') {
          try {
            if (targetAt === 'min' || targetAt === 'center' || targetAt === 'max') {
              targetBounds = resolveNodeWorldBounds(constraint.to, anchorContext);
              if (!targetBounds) {
                throw new RangeError(`Empty group node "${constraint.to}" has no bounds for align targetAt "${targetAt}".`);
              }
            } else {
              targetAnchorPoint = resolveNodeAnchor(constraint.to, targetAt, anchorContext).point;
            }
          } catch (error) {
            recordAnchorError(error, constraint.to);
            break;
          }
        }

        const worldDelta = [0, 0, 0];
        let shouldMove = false;
        for (const axis of axisIndices) {
          const selfCoord = selfAnchorPoint
            ? selfAnchorPoint[axis]
            : (at === 'min' ? selfBounds.min[axis] : at === 'max' ? selfBounds.max[axis] : (selfBounds.min[axis] + selfBounds.max[axis]) / 2);
          const targetCoord = typeof constraint.to === 'number'
            ? constraint.to
            : (targetAnchorPoint
                ? targetAnchorPoint[axis]
                : (targetAt === 'min' ? targetBounds.min[axis] : targetAt === 'max' ? targetBounds.max[axis] : (targetBounds.min[axis] + targetBounds.max[axis]) / 2));
          const wanted = targetCoord + offset;
          const shift = wanted - selfCoord;
          const tol = toleranceForValue(Math.max(Math.abs(selfCoord), Math.abs(wanted)));
          if (Math.abs(shift) > tol) {
            worldDelta[axis] = shift;
            shouldMove = true;
          }
        }
        if (shouldMove) {
          if (applyWorldDeltaToTranslation(node, worldDelta, parentWorld, diagnosticBag)) {
            invalidateSubtree(node.id);
          }
        }
      }
    }

    if (nodeFailed) {
      pendingPlaceIds.delete(nodeId);
      continue;
    }

    // Phase 2: offset / rotate adjustments applied after equality placement, before keep_inside / clear_of.
    for (const constraint of transformConstraints) {
      if (constraint.kind === 'rotate') {
        const [angleX, angleY, angleZ] = constraint.by;
        const deltaQuat = quaternionFromEuler(
          quat.create(),
          angleX * DEGREE_TO_RADIAN,
          angleY * DEGREE_TO_RADIAN,
          angleZ * DEGREE_TO_RADIAN,
        );
        if ((constraint.space ?? 'local') === 'world') {
          const currentWorldQuat = rotationQuaternionOfMatrix(getWorldMatrix(node.id));
          const nextWorldQuat = quat.normalize(quat.create(), quat.multiply(quat.create(), deltaQuat, currentWorldQuat));
          if (applyWorldRotationToNode(node, nextWorldQuat, parentWorld, diagnosticBag)) {
            invalidateSubtree(node.id);
          }
        } else {
          const nextLocalQuat = quat.normalize(quat.create(), quat.multiply(quat.create(), node.rotation, deltaQuat));
          node.rotation = [nextLocalQuat[0], nextLocalQuat[1], nextLocalQuat[2], nextLocalQuat[3]];
          invalidateSubtree(node.id);
        }
      } else if (constraint.kind === 'offset') {
        const space = constraint.space ?? 'world';
        let worldDelta;
        if (space === 'world') {
          worldDelta = constraint.by;
        } else if (space === 'local') {
          const nodeWorld = getWorldMatrix(node.id);
          worldDelta = [
            nodeWorld[0] * constraint.by[0] + nodeWorld[4] * constraint.by[1] + nodeWorld[8] * constraint.by[2],
            nodeWorld[1] * constraint.by[0] + nodeWorld[5] * constraint.by[1] + nodeWorld[9] * constraint.by[2],
            nodeWorld[2] * constraint.by[0] + nodeWorld[6] * constraint.by[1] + nodeWorld[10] * constraint.by[2],
          ];
        } else {
          let resolvedAnchor;
          try {
            resolvedAnchor = resolveNodeAnchor(node.id, constraint.anchor, anchorContext);
          } catch (error) {
            recordAnchorError(error);
            break;
          }
          const normalLength = Math.hypot(resolvedAnchor.normal[0], resolvedAnchor.normal[1], resolvedAnchor.normal[2]);
          const basis = normalLength > 1e-6
            ? anchorBasisMatrix(resolvedAnchor.normal, resolvedAnchor.up)
            : mat3.create();
          const transformed = vec3.transformMat3(vec3.create(), constraint.by, basis);
          worldDelta = [transformed[0], transformed[1], transformed[2]];
        }
        if (applyWorldDeltaToTranslation(node, worldDelta, parentWorld, diagnosticBag)) {
          invalidateSubtree(node.id);
        }
      }
    }

    if (nodeFailed) {
      pendingPlaceIds.delete(nodeId);
      continue;
    }

    // Phase 3a: keep_inside clamping & conflict checks.
    const containerSpecs = [];
    for (const constraint of keepInsideConstraints) {
      const containerBounds = resolveNodeWorldBounds(constraint.to, anchorContext);
      if (!containerBounds) {
        diagnosticBag.addError('INVALID_PARAM', {
          priority: 90,
          node_id: node.id,
          peer_node_id: constraint.to,
          message: `keep_inside target "${constraint.to}" is an empty group with no bounds.`,
          fix_hint: `Use a mesh or non-empty group as keep_inside target.`,
        });
        nodeFailed = true;
        break;
      }
      const selfBounds = resolveNodeWorldBounds(node.id, anchorContext);
      if (!selfBounds) {
        diagnosticBag.addError('INVALID_PARAM', {
          priority: 90,
          node_id: node.id,
          peer_node_id: constraint.to,
          message: `Empty group node "${node.id}" has no bounds for keep_inside.`,
          fix_hint: `Add geometry to "${node.id}" before using keep_inside.`,
        });
        nodeFailed = true;
        break;
      }
      const margin = typeof constraint.margin === 'number'
        ? [constraint.margin, constraint.margin, constraint.margin]
        : (constraint.margin ?? [0, 0, 0]);
      const axes = constraint.axes ?? ['x', 'y', 'z'];
      const interiorMin = [
        containerBounds.min[0] + margin[0],
        containerBounds.min[1] + margin[1],
        containerBounds.min[2] + margin[2],
      ];
      const interiorMax = [
        containerBounds.max[0] - margin[0],
        containerBounds.max[1] - margin[1],
        containerBounds.max[2] - margin[2],
      ];
      const spec = { to: constraint.to, axes, interiorMin, interiorMax };
      containerSpecs.push(spec);

      const clampDelta = [0, 0, 0];
      let needsMove = false;
      for (const axisName of axes) {
        const axis = AXIS_INDEX[axisName];
        const interiorExtent = interiorMax[axis] - interiorMin[axis];
        const selfExtent = selfBounds.max[axis] - selfBounds.min[axis];
        if (interiorExtent < -1e-6 || selfExtent > interiorExtent + 1e-6) {
          diagnosticBag.addError('CONFLICTING_CONSTRAINTS', {
            priority: 92,
            node_id: node.id,
            peer_node_id: constraint.to,
            measured: { axis: axisName, self_extent_m: selfExtent, interior_extent_m: interiorExtent },
            message: `Node "${node.id}" extent (${selfExtent.toFixed(4)} m) exceeds container "${constraint.to}" interior (${interiorExtent.toFixed(4)} m) on ${axisName}.`,
            fix_hint: `Shrink "${node.id}", enlarge "${constraint.to}", or reduce keep_inside margin.`,
          });
          nodeFailed = true;
          break;
        }
        const tol = toleranceForValue(Math.max(Math.abs(selfBounds.min[axis]), Math.abs(selfBounds.max[axis]), Math.abs(interiorMin[axis]), Math.abs(interiorMax[axis])));
        let shift = 0;
        if (selfBounds.min[axis] < interiorMin[axis] - tol) {
          shift = interiorMin[axis] - selfBounds.min[axis];
        } else if (selfBounds.max[axis] > interiorMax[axis] + tol) {
          shift = interiorMax[axis] - selfBounds.max[axis];
        }
        if (Math.abs(shift) > tol) {
          if (lockedAxes.has(axis)) {
            diagnosticBag.addError('CONFLICTING_CONSTRAINTS', {
              priority: 92,
              node_id: node.id,
              peer_node_id: constraint.to,
              measured: { axis: axisName, required_shift_m: shift },
              message: `Node "${node.id}" keep_inside requires clamping on ${axisName}, which is locked by an earlier equality constraint.`,
              fix_hint: `Adjust the locked constraint or exclude "${axisName}" from keep_inside.axes.`,
            });
            nodeFailed = true;
            break;
          }
          clampDelta[axis] = shift;
          needsMove = true;
        }
      }
      if (nodeFailed) break;
      if (needsMove) {
        if (applyWorldDeltaToTranslation(node, clampDelta, parentWorld, diagnosticBag)) {
          invalidateSubtree(node.id);
        }
      }
    }

    if (!nodeFailed && containerSpecs.length > 1) {
      const postBounds = resolveNodeWorldBounds(node.id, anchorContext);
      if (postBounds && !insideContainerAfterShift(postBounds, [0, 0, 0], containerSpecs)) {
        diagnosticBag.addError('CONFLICTING_CONSTRAINTS', {
          priority: 92,
          node_id: node.id,
          message: `Node "${node.id}" has multiple keep_inside containers whose interiors do not overlap sufficiently.`,
          fix_hint: 'Ensure keep_inside containers have overlapping interior bounds.',
        });
        nodeFailed = true;
      }
    }

    if (nodeFailed) {
      pendingPlaceIds.delete(nodeId);
      continue;
    }

    // Phase 3b: clear_of iterative multi-obstacle separation (capped at MAX_CLEAR_OF_ITERATIONS = 8).
    if (clearOfConstraints.length > 0) {
      const selfBoundsInitial = resolveNodeWorldBounds(node.id, anchorContext);
      if (!selfBoundsInitial) {
        diagnosticBag.addError('INVALID_PARAM', {
          priority: 90,
          node_id: node.id,
          message: `Empty group node "${node.id}" has no bounds for clear_of.`,
          fix_hint: `Add geometry to "${node.id}" before using clear_of.`,
        });
        pendingPlaceIds.delete(nodeId);
        continue;
      }

      const obstacles = [];
      for (const constraint of clearOfConstraints) {
        const targets = Array.isArray(constraint.to) ? constraint.to : [constraint.to];
        const mode = constraint.mode ?? '2d';
        const gap = constraint.gap ?? 0.02;
        const pushSpec = parsePushAxis(constraint.pushAxis ?? 'auto');
        const activeAxes = mode === '2d' ? [0, 2] : [0, 1, 2];

        for (const obstacleId of targets) {
          const obstacleBounds = resolveNodeWorldBounds(obstacleId, anchorContext);
          if (!obstacleBounds) {
            diagnosticBag.addError('INVALID_PARAM', {
              priority: 90,
              node_id: node.id,
              peer_node_id: obstacleId,
              message: `clear_of target "${obstacleId}" is an empty group with no bounds.`,
              fix_hint: 'Target a mesh or non-empty group node.',
            });
            nodeFailed = true;
            break;
          }
          obstacles.push({ obstacleId, obstacleBounds, mode, gap, pushSpec, activeAxes });
        }
        if (nodeFailed) break;
      }

      if (!nodeFailed) {
        let converged = false;
        let currentSelfBounds = selfBoundsInitial;

        for (let iteration = 0; iteration < MAX_CLEAR_OF_ITERATIONS; iteration++) {
          let movedThisPass = false;

          for (const obstacle of obstacles) {
            const tol = toleranceForValue(Math.max(
              Math.abs(currentSelfBounds.min[0]), Math.abs(currentSelfBounds.max[0]),
              Math.abs(currentSelfBounds.min[1]), Math.abs(currentSelfBounds.max[1]),
              Math.abs(currentSelfBounds.min[2]), Math.abs(currentSelfBounds.max[2]),
            ));
            if (!boundsOverlapWithGap(currentSelfBounds, obstacle.obstacleBounds, obstacle.activeAxes, obstacle.gap, tol)) {
              continue;
            }

            let candidateAxes;
            if (obstacle.pushSpec.mode === 'auto') {
              candidateAxes = obstacle.activeAxes.filter(axis => !lockedAxes.has(axis));
            } else {
              const requestedAxis = obstacle.pushSpec.axis;
              if (!obstacle.activeAxes.includes(requestedAxis) || lockedAxes.has(requestedAxis)) {
                candidateAxes = [];
              } else {
                candidateAxes = [requestedAxis];
              }
            }

            if (candidateAxes.length === 0) {
              diagnosticBag.addError('CONFLICTING_CONSTRAINTS', {
                priority: 92,
                node_id: node.id,
                peer_node_id: obstacle.obstacleId,
                message: `Node "${node.id}" clear_of against "${obstacle.obstacleId}" has no unconstrained push axis available.`,
                fix_hint: 'Unlock an active axis or choose a valid pushAxis.',
              });
              nodeFailed = true;
              break;
            }

            const candidates = [];
            for (const axis of candidateAxes) {
              const posShift = (obstacle.obstacleBounds.max[axis] + obstacle.gap) - currentSelfBounds.min[axis];
              const negShift = (obstacle.obstacleBounds.min[axis] - obstacle.gap) - currentSelfBounds.max[axis];
              const shifts = obstacle.pushSpec.mode === 'signed'
                ? [obstacle.pushSpec.sign > 0 ? posShift : negShift]
                : (Math.abs(posShift) <= Math.abs(negShift) ? [posShift, negShift] : [negShift, posShift]);

              for (const shiftAmount of shifts) {
                const delta = [0, 0, 0];
                delta[axis] = shiftAmount;
                const fitsContainers = containerSpecs.length === 0 || insideContainerAfterShift(currentSelfBounds, delta, containerSpecs);
                candidates.push({ axis, shiftAmount, delta, fitsContainers, magnitude: Math.abs(shiftAmount) });
              }
            }

            const validCandidates = candidates.filter(entry => entry.fitsContainers);
            if (validCandidates.length === 0) {
              diagnosticBag.addError('CONFLICTING_CONSTRAINTS', {
                priority: 92,
                node_id: node.id,
                peer_node_id: obstacle.obstacleId,
                message: `Node "${node.id}" clear_of push against "${obstacle.obstacleId}" violates keep_inside bounds.`,
                fix_hint: 'Enlarge the keep_inside container or adjust obstacle spacing.',
              });
              nodeFailed = true;
              break;
            }

            const deterministicOrder = { 0: 0, 2: 1, 1: 2 };
            validCandidates.sort((first, second) => {
              const deltaMag = first.magnitude - second.magnitude;
              if (Math.abs(deltaMag) > 1e-9) {
                return deltaMag;
              }
              return deterministicOrder[first.axis] - deterministicOrder[second.axis];
            });

            const chosen = validCandidates[0];
            if (applyWorldDeltaToTranslation(node, chosen.delta, parentWorld, diagnosticBag)) {
              invalidateSubtree(node.id);
              currentSelfBounds = resolveNodeWorldBounds(node.id, anchorContext);
              movedThisPass = true;
            }
          }

          if (nodeFailed) {
            break;
          }
          if (!movedThisPass) {
            converged = true;
            break;
          }
        }

        if (!nodeFailed && !converged) {
          const finalTol = toleranceForValue(Math.max(
            Math.abs(currentSelfBounds.min[0]), Math.abs(currentSelfBounds.max[0]),
            Math.abs(currentSelfBounds.min[1]), Math.abs(currentSelfBounds.max[1]),
            Math.abs(currentSelfBounds.min[2]), Math.abs(currentSelfBounds.max[2]),
          ));
          const stillOverlapping = obstacles.find(obstacle => (
            boundsOverlapWithGap(currentSelfBounds, obstacle.obstacleBounds, obstacle.activeAxes, obstacle.gap, finalTol)
          ));
          if (stillOverlapping) {
            diagnosticBag.addError('CONFLICTING_CONSTRAINTS', {
              priority: 92,
              node_id: node.id,
              peer_node_id: stillOverlapping.obstacleId,
              measured: { max_iterations: MAX_CLEAR_OF_ITERATIONS },
              message: `Node "${node.id}" clear_of failed to separate from "${stillOverlapping.obstacleId}" within ${MAX_CLEAR_OF_ITERATIONS} iterations.`,
              fix_hint: 'Spread out obstacles or constrain pushAxis to an unobstructed direction.',
            });
          }
        }
      }
    }

    pendingPlaceIds.delete(nodeId);
  }

  return {
    ok: !diagnosticBag.hasErrors,
    nodes: clonedNodes,
    order,
    ...(ownsBag ? diagnosticBag.toResult({ stage: 'solve', maxFindings }) : { findings: diagnosticBag.top(maxFindings), counts: diagnosticBag.counts }),
  };
}

objectDataHooks.registerV2ConstraintSolver?.(solveSceneV2Constraints);
