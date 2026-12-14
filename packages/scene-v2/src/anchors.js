import { mat3, vec3 } from 'gl-matrix';
import {
  buildChildrenMap,
  boundsForGeometry,
  mergeBounds,
  nodeWorldBounds,
  subtreeMeshNodes,
} from '../../../src/node-bounds.js';
import { orientedSize } from '../../../src/oriented-size.js';
import * as objectDataHooks from '../../../src/object-data-hooks.js';

// Auto Semantic Anchors for crucible.scene v2 mesh and group nodes.
// Computes world-space anchors: center, origin, 6 faces, 12 edges, 8 corners, tag:*, and custom node.anchors/ports.

const FACE_AXIS_TOKENS = Object.freeze({
  top: [1, 1],
  bottom: [1, -1],
  right: [0, 1],
  left: [0, -1],
  front: [2, 1],
  back: [2, -1],
});

export const CORE_ANCHOR_NAMES = Object.freeze(['center', 'origin']);
export const FACE_ANCHOR_NAMES = Object.freeze(['top', 'bottom', 'right', 'left', 'front', 'back']);
export const EDGE_ANCHOR_NAMES = Object.freeze([
  'top_front', 'top_back', 'top_left', 'top_right',
  'bottom_front', 'bottom_back', 'bottom_left', 'bottom_right',
  'front_left', 'front_right', 'back_left', 'back_right',
]);
export const CORNER_ANCHOR_NAMES = Object.freeze([
  'top_front_left', 'top_front_right', 'top_back_left', 'top_back_right',
  'bottom_front_left', 'bottom_front_right', 'bottom_back_left', 'bottom_back_right',
]);
export const SURFACE_ANCHOR_NAMES = Object.freeze([
  ...FACE_ANCHOR_NAMES,
  ...EDGE_ANCHOR_NAMES,
  ...CORNER_ANCHOR_NAMES,
]);
export const STANDARD_ANCHOR_NAMES = Object.freeze([
  ...CORE_ANCHOR_NAMES,
  ...SURFACE_ANCHOR_NAMES,
]);

const BOUNDS_ANCHOR_SET = new Set(['center', ...SURFACE_ANCHOR_NAMES]);

function createAnchorError(code, message) {
  const error = new RangeError(message);
  error.code = code;
  return error;
}

function directionFromBoundsAnchor(name) {
  if (name === 'center') {
    return [0, 0, 0];
  }
  const parts = name.split('_');
  if (parts.length < 1 || parts.length > 3) {
    return null;
  }
  const direction = [0, 0, 0];
  const seenAxes = new Set();
  for (const part of parts) {
    const token = FACE_AXIS_TOKENS[part];
    if (!token || seenAxes.has(token[0])) {
      return null;
    }
    seenAxes.add(token[0]);
    direction[token[0]] = token[1];
  }
  // Canonical order for edges/corners: (top|bottom)_(front|back)_(left|right)
  const expectedParts = [];
  if (direction[1] === 1) expectedParts.push('top');
  else if (direction[1] === -1) expectedParts.push('bottom');
  if (direction[2] === 1) expectedParts.push('front');
  else if (direction[2] === -1) expectedParts.push('back');
  if (direction[0] === -1) expectedParts.push('left');
  else if (direction[0] === 1) expectedParts.push('right');
  if (expectedParts.join('_') !== name) {
    return null;
  }
  return direction;
}

/** Parse a semantic anchor name into `{ kind, name, tagName?, subAnchor? }`, or `null` if invalid syntax. */
export function parseAnchorName(anchorName) {
  if (typeof anchorName !== 'string' || !anchorName.trim() || anchorName.length > 128) {
    return null;
  }
  if (anchorName === 'origin') {
    return { kind: 'origin', name: 'origin' };
  }
  if (anchorName === 'center') {
    return { kind: 'bounds', name: 'center', direction: [0, 0, 0] };
  }
  if (BOUNDS_ANCHOR_SET.has(anchorName)) {
    const direction = directionFromBoundsAnchor(anchorName);
    return direction ? { kind: 'bounds', name: anchorName, direction } : null;
  }
  if (anchorName.startsWith('tag:')) {
    const body = anchorName.slice(4);
    if (!body || !/\S/.test(body)) {
      return null;
    }
    const dotIndex = body.lastIndexOf('.');
    if (dotIndex > 0) {
      const candidateSub = body.slice(dotIndex + 1);
      if (BOUNDS_ANCHOR_SET.has(candidateSub)) {
        return {
          kind: 'tag',
          name: anchorName,
          tagName: body.slice(0, dotIndex),
          subAnchor: candidateSub,
        };
      }
    }
    return {
      kind: 'tag',
      name: anchorName,
      tagName: body,
      subAnchor: null,
    };
  }
  if (/\s/.test(anchorName)) {
    return null;
  }
  return { kind: 'custom', name: anchorName };
}

/** True when `anchorName` is a valid built-in semantic anchor (`center`, `origin`, face/edge/corner, `tag:*`) or valid custom identifier. */
export function isValidAnchorSyntax(anchorName) {
  return parseAnchorName(anchorName) !== null;
}

function anchorFromBounds(bounds, direction) {
  const center = [
    (bounds.min[0] + bounds.max[0]) / 2,
    (bounds.min[1] + bounds.max[1]) / 2,
    (bounds.min[2] + bounds.max[2]) / 2,
  ];
  const point = [0, 1, 2].map(axis => (
    direction[axis] === 1 ? bounds.max[axis]
      : direction[axis] === -1 ? bounds.min[axis]
        : center[axis]
  ));
  const length = Math.hypot(direction[0], direction[1], direction[2]);
  const normal = length > 0
    ? [direction[0] / length, direction[1] / length, direction[2] / length]
    : [0, 1, 0];
  return { point, normal, bounds: { min: [...bounds.min], max: [...bounds.max] } };
}

function normalizeNodeLookup(nodesById) {
  const mapped = new Map();
  for (const [id, node] of nodesById) {
    if (node.geometry === undefined && node.geo !== undefined) {
      mapped.set(id, { ...node, geometry: node.id });
    } else {
      mapped.set(id, node);
    }
  }
  return mapped;
}

function buildAnchorContext(context) {
  const nodesById = context.nodesById instanceof Map
    ? context.nodesById
    : new Map((context.nodes ?? []).map(node => [node.id, node]));
  const lookupNodesById = normalizeNodeLookup(nodesById);
  const childrenByParent = context.childrenByParent ?? buildChildrenMap([...lookupNodesById.values()]);
  const getWorldMatrix = context.getWorldMatrix;
  const getGeometry = node => {
    const original = nodesById.get(node.id) ?? node;
    const geometryKey = original.geometry ?? node.geometry;
    if (context.getGeometry) {
      return context.getGeometry(original);
    }
    if (context.geometries instanceof Map) {
      return context.geometries.get(geometryKey);
    }
    if (context.geometries && typeof context.geometries === 'object') {
      return context.geometries[geometryKey];
    }
    return undefined;
  };
  const readRegion = context.readRegion ?? (() => {
    try {
      return objectDataHooks.requireTaggedFaceReader();
    } catch {
      return null;
    }
  })();
  return { nodesById, lookupNodesById, childrenByParent, getWorldMatrix, getGeometry, readRegion };
}

function resolveCustomAnchor(node, anchorName, worldMatrix) {
  const spec = node.anchors?.[anchorName] ?? node.ports?.[anchorName];
  if (!spec) {
    return null;
  }
  const transformedPoint = vec3.transformMat4(vec3.create(), spec.position, worldMatrix);
  const point = [transformedPoint[0], transformedPoint[1], transformedPoint[2]];
  let normal = [0, 0, 0];
  let normalMatrix = null;
  if (spec.normal) {
    normalMatrix = mat3.normalFromMat4(mat3.create(), worldMatrix);
    if (!normalMatrix) {
      throw createAnchorError('INVALID_PARAM', `Node "${node.id}" has a singular transform that cannot transform anchor "${anchorName}" normal.`);
    }
    const worldNormal = vec3.transformMat3(vec3.create(), spec.normal, normalMatrix);
    const length = vec3.length(worldNormal);
    if (!(length > 1e-9)) {
      throw createAnchorError('INVALID_PARAM', `Anchor "${anchorName}" on "${node.id}" produced a zero normal.`);
    }
    normal = [worldNormal[0] / length, worldNormal[1] / length, worldNormal[2] / length];
  }
  let up;
  if (spec.up) {
    normalMatrix ??= mat3.normalFromMat4(mat3.create(), worldMatrix);
    if (!normalMatrix) {
      throw createAnchorError('INVALID_PARAM', `Node "${node.id}" has a singular transform that cannot transform anchor "${anchorName}" up vector.`);
    }
    const worldUp = vec3.transformMat3(vec3.create(), spec.up, normalMatrix);
    const length = vec3.length(worldUp);
    if (length > 1e-9) {
      up = [worldUp[0] / length, worldUp[1] / length, worldUp[2] / length];
    }
  }
  return { point, normal, ...(up ? { up } : {}) };
}

function averagedRegionNormal(regionGeometry, worldMatrix) {
  const normalMatrix = mat3.normalFromMat4(mat3.create(), worldMatrix);
  if (!normalMatrix) {
    return [0, 0, 0];
  }
  let sumX = 0;
  let sumY = 0;
  let sumZ = 0;
  if (regionGeometry.normals && regionGeometry.normals.length >= 3) {
    const normals = regionGeometry.normals;
    const sample = vec3.create();
    for (let offset = 0; offset < normals.length; offset += 3) {
      vec3.set(sample, normals[offset], normals[offset + 1], normals[offset + 2]);
      vec3.transformMat3(sample, sample, normalMatrix);
      const length = vec3.length(sample);
      if (length > 1e-9) {
        sumX += sample[0] / length;
        sumY += sample[1] / length;
        sumZ += sample[2] / length;
      }
    }
  } else if (regionGeometry.positions && regionGeometry.positions.length >= 9) {
    const positions = regionGeometry.positions;
    const indices = regionGeometry.indices;
    const triangleCount = indices ? Math.floor(indices.length / 3) : Math.floor(positions.length / 9);
    const edgeA = vec3.create();
    const edgeB = vec3.create();
    const cross = vec3.create();
    for (let triangle = 0; triangle < triangleCount; triangle++) {
      const i0 = (indices ? indices[triangle * 3] : triangle * 3) * 3;
      const i1 = (indices ? indices[triangle * 3 + 1] : triangle * 3 + 1) * 3;
      const i2 = (indices ? indices[triangle * 3 + 2] : triangle * 3 + 2) * 3;
      vec3.set(edgeA, positions[i1] - positions[i0], positions[i1 + 1] - positions[i0 + 1], positions[i1 + 2] - positions[i0 + 2]);
      vec3.set(edgeB, positions[i2] - positions[i0], positions[i2 + 1] - positions[i0 + 1], positions[i2 + 2] - positions[i0 + 2]);
      vec3.cross(cross, edgeA, edgeB);
      vec3.transformMat3(cross, cross, normalMatrix);
      sumX += cross[0];
      sumY += cross[1];
      sumZ += cross[2];
    }
  }
  const totalLength = Math.hypot(sumX, sumY, sumZ);
  if (!(totalLength > 1e-9)) {
    return [0, 0, 0];
  }
  return [sumX / totalLength, sumY / totalLength, sumZ / totalLength];
}

function resolveTagAnchor(node, parsed, helperContext) {
  const meshes = subtreeMeshNodes(node.id, helperContext.lookupNodesById, helperContext.childrenByParent);
  if (meshes.length === 0) {
    throw createAnchorError('INVALID_PARAM', `Empty group node "${node.id}" has no geometry for surface anchor "${parsed.name}".`);
  }
  if (typeof helperContext.readRegion !== 'function') {
    throw createAnchorError('INVALID_PARAM', `Cannot resolve tagged face anchor "${parsed.name}" on "${node.id}" without a readRegion reader.`);
  }
  let combined = null;
  let sumNormalX = 0;
  let sumNormalY = 0;
  let sumNormalZ = 0;
  let lastError = null;
  for (const meshNode of meshes) {
    const geometry = helperContext.getGeometry(meshNode);
    if (!geometry || !geometry.positions || geometry.positions.length === 0) {
      continue;
    }
    let regionGeometry;
    try {
      regionGeometry = helperContext.readRegion(geometry, parsed.tagName);
    } catch (error) {
      lastError = error;
      continue;
    }
    if (!regionGeometry || !regionGeometry.positions || regionGeometry.positions.length === 0) {
      continue;
    }
    const meshMatrix = helperContext.getWorldMatrix(meshNode.id);
    combined = mergeBounds(combined, boundsForGeometry(regionGeometry, meshMatrix));
    const normal = averagedRegionNormal(regionGeometry, meshMatrix);
    sumNormalX += normal[0];
    sumNormalY += normal[1];
    sumNormalZ += normal[2];
  }
  if (!combined) {
    const detail = lastError ? ` (${lastError.message})` : '';
    throw createAnchorError('UNKNOWN_REF', `Node "${node.id}" has no faces tagged "${parsed.tagName}"${detail}.`);
  }
  if (parsed.subAnchor) {
    const direction = directionFromBoundsAnchor(parsed.subAnchor);
    return anchorFromBounds(combined, direction);
  }
  const anchor = anchorFromBounds(combined, [0, 0, 0]);
  const normalLength = Math.hypot(sumNormalX, sumNormalY, sumNormalZ);
  if (normalLength > 1e-9) {
    anchor.normal = [sumNormalX / normalLength, sumNormalY / normalLength, sumNormalZ / normalLength];
  }
  return anchor;
}

/**
 * Compute deterministic world-space anchor `{ point, normal, up?, bounds? }` for a mesh or group node.
 * Supports `center`, `origin`, 6 faces, 12 edges, 8 corners, `tag:<name>`, `tag:<name>.<subAnchor>`, and custom `node.anchors`/`ports`.
 */
export function resolveNodeAnchor(nodeId, anchorName, context) {
  const helperContext = buildAnchorContext(context);
  const node = helperContext.nodesById.get(nodeId);
  if (!node) {
    throw createAnchorError('UNKNOWN_REF', `Unknown node "${nodeId}" when resolving anchor "${anchorName}".`);
  }
  const worldMatrix = helperContext.getWorldMatrix(nodeId);

  const custom = resolveCustomAnchor(node, anchorName, worldMatrix);
  if (custom) {
    const bounds = nodeWorldBounds(nodeId, {
      nodesById: helperContext.lookupNodesById,
      childrenByParent: helperContext.childrenByParent,
      getWorldMatrix: helperContext.getWorldMatrix,
      getGeometry: helperContext.getGeometry,
    });
    return bounds ? { ...custom, bounds } : custom;
  }

  const parsed = parseAnchorName(anchorName);
  if (!parsed) {
    throw createAnchorError('INVALID_PARAM', `Invalid anchor name "${String(anchorName)}" on node "${nodeId}".`);
  }
  if (parsed.kind === 'custom') {
    throw createAnchorError('UNKNOWN_REF', `Node "${nodeId}" does not define custom anchor "${anchorName}".`);
  }

  const bounds = nodeWorldBounds(nodeId, {
    nodesById: helperContext.lookupNodesById,
    childrenByParent: helperContext.childrenByParent,
    getWorldMatrix: helperContext.getWorldMatrix,
    getGeometry: helperContext.getGeometry,
  });

  if (parsed.kind === 'origin') {
    return {
      point: [worldMatrix[12], worldMatrix[13], worldMatrix[14]],
      normal: [0, 1, 0],
      ...(bounds ? { bounds } : { bounds: null }),
    };
  }

  if (parsed.kind === 'tag') {
    return resolveTagAnchor(node, parsed, helperContext);
  }

  if (!bounds) {
    if (parsed.name === 'center') {
      return {
        point: [worldMatrix[12], worldMatrix[13], worldMatrix[14]],
        normal: [0, 1, 0],
        bounds: null,
      };
    }
    throw createAnchorError('INVALID_PARAM', `Empty group node "${nodeId}" cannot resolve surface anchor "${anchorName}"; only "origin", "center", or custom anchors are valid without descendant geometry.`);
  }

  return anchorFromBounds(bounds, parsed.direction);
}

/** Compute world-space AABB `{ min, max }` of a mesh or group node, or `null` for an empty group. */
export function resolveNodeWorldBounds(nodeId, context) {
  const helperContext = buildAnchorContext(context);
  return nodeWorldBounds(nodeId, {
    nodesById: helperContext.lookupNodesById,
    childrenByParent: helperContext.childrenByParent,
    getWorldMatrix: helperContext.getWorldMatrix,
    getGeometry: helperContext.getGeometry,
  });
}

/** Measure oriented `[width, height, depth]` of a mesh node (via `orientedSize`) or group bounds extent. */
export function resolveNodeOrientedSize(nodeId, context) {
  const helperContext = buildAnchorContext(context);
  const node = helperContext.nodesById.get(nodeId);
  if (!node) {
    return null;
  }
  if (node.geometry !== undefined || node.geo !== undefined) {
    const geometry = helperContext.getGeometry(node);
    if (geometry?.positions?.length) {
      return orientedSize(geometry.positions, helperContext.getWorldMatrix(nodeId));
    }
  }
  const bounds = resolveNodeWorldBounds(nodeId, helperContext);
  if (!bounds) {
    return [0, 0, 0];
  }
  return [0, 1, 2].map(axis => bounds.max[axis] - bounds.min[axis]);
}

/** List all standard and custom anchor names available on `nodeId`. */
export function listNodeAnchors(nodeId, context) {
  const helperContext = buildAnchorContext(context);
  const node = helperContext.nodesById.get(nodeId);
  if (!node) {
    return [];
  }
  const customNames = [
    ...Object.keys(node.anchors ?? {}),
    ...Object.keys(node.ports ?? {}),
  ];
  const meshes = subtreeMeshNodes(nodeId, helperContext.lookupNodesById, helperContext.childrenByParent);
  const baseNames = meshes.length > 0 ? STANDARD_ANCHOR_NAMES : CORE_ANCHOR_NAMES;
  return [...new Set([...baseNames, ...customNames])];
}
