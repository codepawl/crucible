import { localBounds } from './oriented-size.js';

// Pure-CPU world bounds over single mesh nodes and hierarchical group subtrees.
// Shared across agent-scene, agent-relations, agent-align, and Wave 1/2 packages.

/** World-space axis-aligned bounds `{ min, max }` of geometry vertex positions through a column-major 4x4 matrix. */
export function boundsForGeometry(geometry, matrix) {
  const minimum = [Infinity, Infinity, Infinity];
  const maximum = [-Infinity, -Infinity, -Infinity];
  const positions = geometry.positions;
  for (let offset = 0; offset < positions.length; offset += 3) {
    for (let axis = 0; axis < 3; axis++) {
      const value = matrix[axis] * positions[offset]
        + matrix[4 + axis] * positions[offset + 1]
        + matrix[8 + axis] * positions[offset + 2]
        + matrix[12 + axis];
      minimum[axis] = Math.min(minimum[axis], value);
      maximum[axis] = Math.max(maximum[axis], value);
    }
  }
  return { min: minimum, max: maximum };
}

/** Conservative world-space AABB computed from a geometry's local AABB corners through a column-major 4x4 matrix. */
export function transformedLocalBounds(positions, matrix) {
  const local = localBounds(positions);
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let corner = 0; corner < 8; corner++) {
    const point = [0, 1, 2].map(axis => ((corner >> axis) & 1 ? local.max[axis] : local.min[axis]));
    for (let axis = 0; axis < 3; axis++) {
      const world = matrix[axis] * point[0]
        + matrix[4 + axis] * point[1]
        + matrix[8 + axis] * point[2]
        + matrix[12 + axis];
      min[axis] = Math.min(min[axis], world);
      max[axis] = Math.max(max[axis], world);
    }
  }
  return { min, max, center: min.map((value, axis) => (value + max[axis]) / 2) };
}

export function mergeBounds(first, second) {
  if (!first) {
    return second;
  }
  if (!second) {
    return first;
  }
  return {
    min: [
      Math.min(first.min[0], second.min[0]),
      Math.min(first.min[1], second.min[1]),
      Math.min(first.min[2], second.min[2]),
    ],
    max: [
      Math.max(first.max[0], second.max[0]),
      Math.max(first.max[1], second.max[1]),
      Math.max(first.max[2], second.max[2]),
    ],
  };
}

export function withCenter(bounds) {
  if (!bounds) {
    return null;
  }
  return {
    min: bounds.min,
    max: bounds.max,
    center: bounds.min.map((value, axis) => (value + bounds.max[axis]) / 2),
  };
}

export function buildChildrenMap(nodes) {
  const childrenByParent = new Map();
  for (const node of nodes) {
    if (node.parent !== null && node.parent !== undefined) {
      let list = childrenByParent.get(node.parent);
      if (!list) {
        list = [];
        childrenByParent.set(node.parent, list);
      }
      list.push(node);
    }
  }
  return childrenByParent;
}

/** Collect every descendant node (or the node itself) that carries a geometry, guarding against cycles. */
export function subtreeMeshNodes(nodeId, nodesById, childrenByParent) {
  const root = nodesById.get(nodeId);
  if (!root) {
    return [];
  }
  const meshes = [];
  const visited = new Set();
  const stack = [root];
  while (stack.length > 0) {
    const current = stack.pop();
    if (!current || visited.has(current.id)) {
      continue;
    }
    visited.add(current.id);
    if (current.geometry !== undefined) {
      meshes.push(current);
    }
    const children = childrenByParent.get(current.id);
    if (children) {
      for (let index = children.length - 1; index >= 0; index--) {
        stack.push(children[index]);
      }
    }
  }
  return meshes;
}

/** True when a node draws a geometry directly or owns at least one descendant that draws a geometry. */
export function hasSubtreeGeometry(nodeId, nodesById, childrenByParent) {
  return subtreeMeshNodes(nodeId, nodesById, childrenByParent).length > 0;
}

/**
 * Axis-aligned world bounds `{ min, max }` of a mesh node or recursive group subtree, or `null` when empty.
 * For `region !== undefined`, reads tagged faces from matching geometry descendants and throws if none match.
 */
export function nodeWorldBounds(nodeId, { nodesById, childrenByParent, getWorldMatrix, getGeometry, region, readRegion }) {
  const meshes = subtreeMeshNodes(nodeId, nodesById, childrenByParent);
  if (meshes.length === 0) {
    return null;
  }
  let combined = null;
  let lastRegionError = null;
  for (const meshNode of meshes) {
    const geometry = getGeometry(meshNode);
    if (!geometry || !geometry.positions || geometry.positions.length === 0) {
      continue;
    }
    let targetGeometry = geometry;
    if (region !== undefined) {
      try {
        targetGeometry = readRegion(geometry, region);
      } catch (error) {
        lastRegionError = error;
        continue;
      }
    }
    combined = mergeBounds(combined, boundsForGeometry(targetGeometry, getWorldMatrix(meshNode.id)));
  }
  if (!combined && lastRegionError) {
    throw lastRegionError;
  }
  return combined;
}

/**
 * Relation-solving hook for staged recipes: delegates to the registered relation solver while supplying exact
 * world bounds for mesh nodes and tagged face regions. Group bounds are unioned across mesh descendants.
 */
export function solveRecipeRelations(nodes, solveRelations, geometries, readRegion) {
  if (!nodes.some(node => node.relations?.length)) {
    return nodes;
  }
  return solveRelations(nodes, (node, worldMatrix, region) => {
    const geometry = geometries.get(node.geometry);
    const regionGeometry = region === undefined ? geometry : readRegion(geometry, region);
    return boundsForGeometry(regionGeometry, worldMatrix);
  });
}
