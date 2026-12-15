import { createDiagnosticBag, DEFAULT_MAX_FINDINGS } from '../../../src/diagnostic-bag.js';
import { buildChildrenMap, hasSubtreeGeometry } from '../../../src/node-bounds.js';
import { isValidAnchorSyntax, parseAnchorName } from './anchors.js';
import { MAX_CUTTER_WORK_VERTICES, validateGeoDescriptor, V2_GEO_TYPES } from './geo.js';

// Pure-CPU crucible.scene schemaVersion 2 validator, compiler gate, direct lazy-module emitter, and scene_apply field validator.

export const V2_MAX_NODES = 4096;
export const V2_MAX_GEOMETRIES = 256;
export const V2_MAX_MATERIALS = 256;
export const V2_MAX_CONSTRAINTS_PER_NODE = 8;
export const V2_MAX_ANCHORS_PER_NODE = 32;

const RULE_PRIORITY = Object.freeze({
  UNKNOWN_REF: 100,
  CYCLIC_CONSTRAINT: 95,
  CONFLICTING_CONSTRAINTS: 92,
  INVALID_PARAM: 90,
});

const TOP_LEVEL_FIELDS = new Set([
  'format', 'schemaVersion', 'geometries', 'materials', 'nodes',
  'armatures', 'camera', 'environment', 'effects', 'shadow',
  'motion', 'physics', 'cloth', 'timeline', 'particles', 'bake',
  'postPasses', 'postPassesAntialias', 'pixelGrid', 'game', 'output', 'collections',
]);

const NODE_ALLOWED_FIELDS = new Set([
  'id', 'parent', 'geo', 'geometry', 'material',
  'translation', 'rotation', 'scale', 'pivot',
  'anchors', 'ports', 'place', 'relations', 'lint_ignore',
  'label', 'properties', 'collections',
  'visible', 'castShadow', 'receiveShadow', 'holdout', 'shadowCatcher', 'shadowOnly',
  'rayVisibility', 'decal', 'depthLayer', 'blend', 'billboard', 'faceImages',
  'skin', 'asset', 'vegetation', 'clutter', 'grass', 'instances',
]);

const CONSTRAINT_KINDS = new Set([
  'rest_on', 'attach', 'align', 'keep_inside', 'clear_of', 'offset', 'rotate',
]);

const CONSTRAINT_ALLOWED_FIELDS = Object.freeze({
  rest_on: new Set(['kind', 'to', 'anchor', 'targetAnchor', 'surface', 'offset']),
  attach: new Set(['kind', 'to', 'from', 'at', 'offset', 'alignNormals', 'roll']),
  align: new Set(['kind', 'to', 'axis', 'at', 'targetAt', 'offset']),
  keep_inside: new Set(['kind', 'to', 'margin', 'axes']),
  clear_of: new Set(['kind', 'to', 'gap', 'mode', 'pushAxis']),
  offset: new Set(['kind', 'by', 'space', 'anchor']),
  rotate: new Set(['kind', 'by', 'space']),
});

const AXIS_INDEX = Object.freeze({ x: 0, y: 1, z: 2 });
const AXIS_NAMES = Object.freeze(['x', 'y', 'z']);
const PUSH_AXES = new Set(['auto', 'x', 'y', 'z', '+x', '-x', '+y', '-y', '+z', '-z']);

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isValidIdentifier(value) {
  return typeof value === 'string' && value.length >= 1 && value.length <= 128 && /\S/.test(value);
}

function isFiniteFloat32(value) {
  return typeof value === 'number' && Number.isFinite(value) && Number.isFinite(Math.fround(value));
}

function isFiniteTriple(value) {
  return Array.isArray(value) && value.length === 3 && value.every(isFiniteFloat32);
}

function isPositiveTriple(value) {
  return isFiniteTriple(value) && value.every(entry => entry > 0 && Math.fround(entry) > 0);
}

function isValidRotation(value) {
  if (!Array.isArray(value)) {
    return false;
  }
  if (value.length === 3) {
    return value.every(isFiniteFloat32);
  }
  if (value.length === 4 && value.every(isFiniteFloat32)) {
    const lengthSquared = value[0] * value[0] + value[1] * value[1] + value[2] * value[2] + value[3] * value[3];
    return lengthSquared > 1e-12;
  }
  return false;
}

function extractIgnoreRules(recipe, extraIgnore) {
  const merged = new Map();
  const normalizeList = value => {
    if (typeof value === 'string') {
      return value.split(',').map(entry => entry.trim()).filter(Boolean);
    }
    return Array.isArray(value) ? value : [];
  };
  const append = (nodeId, rules) => {
    const list = normalizeList(rules);
    if (!nodeId || list.length === 0) {
      return;
    }
    const existing = merged.get(nodeId) ?? [];
    merged.set(nodeId, [...existing, ...list]);
  };
  for (const node of recipe?.nodes ?? []) {
    if (!node || typeof node.id !== 'string') {
      continue;
    }
    append(node.id, node.lint_ignore);
    append(node.id, node.properties?.lint_ignore);
  }
  if (extraIgnore instanceof Map) {
    for (const [nodeId, rules] of extraIgnore) {
      append(nodeId, rules);
    }
  } else if (isPlainObject(extraIgnore)) {
    for (const [nodeId, rules] of Object.entries(extraIgnore)) {
      append(nodeId, rules);
    }
  }
  return merged.size > 0 ? merged : null;
}

function addInvalid(bag, fields) {
  bag.addError('INVALID_PARAM', { priority: RULE_PRIORITY.INVALID_PARAM, ...fields });
}

function addUnknownRef(bag, fields) {
  bag.addError('UNKNOWN_REF', { priority: RULE_PRIORITY.UNKNOWN_REF, ...fields });
}

function addConflict(bag, fields) {
  bag.addError('CONFLICTING_CONSTRAINTS', { priority: RULE_PRIORITY.CONFLICTING_CONSTRAINTS, ...fields });
}

function addCycle(bag, fields) {
  bag.addError('CYCLIC_CONSTRAINT', { priority: RULE_PRIORITY.CYCLIC_CONSTRAINT, ...fields });
}

function validateLintIgnoreField(value, path, nodeId, bag) {
  if (value === undefined) {
    return;
  }
  if (typeof value === 'string') {
    return;
  }
  if (!Array.isArray(value)) {
    addInvalid(bag, {
      node_id: nodeId,
      path,
      message: `Node "${nodeId}" lint_ignore must be a string or an array of rule codes.`,
      fix_hint: 'Pass a rule code string or an array of rule codes / { code, peer } objects.',
    });
    return;
  }
  for (let index = 0; index < value.length; index++) {
    const entry = value[index];
    if (typeof entry === 'string') {
      continue;
    }
    if (!isPlainObject(entry) || typeof entry.code !== 'string' || !entry.code.trim()) {
      addInvalid(bag, {
        node_id: nodeId,
        path: `${path}[${index}]`,
        message: `Invalid lint_ignore entry on node "${nodeId}".`,
        fix_hint: 'Use a rule code string or { code, peer? }.',
      });
    }
  }
}

function validateAnchorsMap(anchors, fieldName, path, nodeId, bag) {
  if (anchors === undefined) {
    return;
  }
  if (!isPlainObject(anchors)) {
    addInvalid(bag, {
      node_id: nodeId,
      path,
      message: `Node "${nodeId}" ${fieldName} must be an object mapping anchor names to { position, normal?, up? }.`,
      fix_hint: `Pass a plain object for ${fieldName}.`,
    });
    return;
  }
  const entries = Object.entries(anchors);
  if (entries.length > V2_MAX_ANCHORS_PER_NODE) {
    addInvalid(bag, {
      node_id: nodeId,
      path,
      measured: { count: entries.length, max: V2_MAX_ANCHORS_PER_NODE },
      message: `Node "${nodeId}" defines ${entries.length} ${fieldName}; maximum is ${V2_MAX_ANCHORS_PER_NODE}.`,
      fix_hint: `Keep at most ${V2_MAX_ANCHORS_PER_NODE} ${fieldName} on "${nodeId}".`,
    });
  }
  const allowedKeys = fieldName === 'ports'
    ? new Set(['position', 'normal', 'up', 'radius', 'category'])
    : new Set(['position', 'normal', 'up']);
  for (const [name, spec] of entries) {
    const entryPath = `${path}.${name}`;
    if (!name || name.length > 64 || !/\S/.test(name)) {
      addInvalid(bag, {
        node_id: nodeId,
        path: entryPath,
        message: `Anchor name "${name}" on "${nodeId}" must be 1 to 64 non-blank characters.`,
        fix_hint: 'Use a non-empty anchor name without leading/trailing whitespace.',
      });
      continue;
    }
    if (!isPlainObject(spec)) {
      addInvalid(bag, {
        node_id: nodeId,
        path: entryPath,
        message: `Anchor "${name}" on "${nodeId}" must be an object with position.`,
        fix_hint: 'Pass { position: [x, y, z], normal?: [nx, ny, nz], up?: [ux, uy, uz] }.',
      });
      continue;
    }
    for (const key of Object.keys(spec)) {
      if (!allowedKeys.has(key)) {
        addInvalid(bag, {
          node_id: nodeId,
          path: `${entryPath}.${key}`,
          message: `Unknown anchor field "${key}" on "${nodeId}.${fieldName}.${name}".`,
          fix_hint: `Allowed fields: ${[...allowedKeys].join(', ')}.`,
        });
      }
    }
    if (!isFiniteTriple(spec.position)) {
      addInvalid(bag, {
        node_id: nodeId,
        path: `${entryPath}.position`,
        message: `Anchor "${name}" on "${nodeId}" requires position: [x, y, z].`,
        fix_hint: 'Pass three finite numbers [x, y, z] in local node space.',
      });
    }
    let unitNormal = null;
    if (spec.normal !== undefined) {
      if (!isFiniteTriple(spec.normal)) {
        addInvalid(bag, {
          node_id: nodeId,
          path: `${entryPath}.normal`,
          message: `Anchor "${name}" on "${nodeId}" normal must be [nx, ny, nz].`,
          fix_hint: 'Pass a nonzero 3D vector [nx, ny, nz].',
        });
      } else {
        const length = Math.hypot(spec.normal[0], spec.normal[1], spec.normal[2]);
        if (!(length > 1e-6)) {
          addInvalid(bag, {
            node_id: nodeId,
            path: `${entryPath}.normal`,
            message: `Anchor "${name}" on "${nodeId}" normal must have nonzero length.`,
            fix_hint: 'Pass a nonzero direction such as [0, 1, 0].',
          });
        } else {
          unitNormal = [spec.normal[0] / length, spec.normal[1] / length, spec.normal[2] / length];
        }
      }
    } else if (fieldName === 'ports') {
      addInvalid(bag, {
        node_id: nodeId,
        path: `${entryPath}.normal`,
        message: `Port "${name}" on "${nodeId}" requires a normal vector.`,
        fix_hint: 'Pass normal: [nx, ny, nz].',
      });
    }
    if (spec.up !== undefined) {
      if (!isFiniteTriple(spec.up)) {
        addInvalid(bag, {
          node_id: nodeId,
          path: `${entryPath}.up`,
          message: `Anchor "${name}" on "${nodeId}" up must be [ux, uy, uz].`,
          fix_hint: 'Pass a nonzero 3D up vector not collinear with normal.',
        });
      } else {
        const length = Math.hypot(spec.up[0], spec.up[1], spec.up[2]);
        if (!(length > 1e-6)) {
          addInvalid(bag, {
            node_id: nodeId,
            path: `${entryPath}.up`,
            message: `Anchor "${name}" on "${nodeId}" up must have nonzero length.`,
            fix_hint: 'Pass a nonzero up direction such as [0, 1, 0].',
          });
        } else if (unitNormal) {
          const unitUp = [spec.up[0] / length, spec.up[1] / length, spec.up[2] / length];
          const dotValue = Math.abs(unitUp[0] * unitNormal[0] + unitUp[1] * unitNormal[1] + unitUp[2] * unitNormal[2]);
          if (dotValue >= 1 - 1e-6) {
            addInvalid(bag, {
              node_id: nodeId,
              path: `${entryPath}.up`,
              message: `Anchor "${name}" on "${nodeId}" up vector is collinear with normal.`,
              fix_hint: 'Choose an up vector perpendicular to normal.',
            });
          }
        }
      }
    }
  }
}

/** Normalize `node.place` into an array of constraint objects (or `null` when absent). */
export function normalizePlaceList(place) {
  if (place === undefined) {
    return null;
  }
  if (Array.isArray(place)) {
    return place;
  }
  if (isPlainObject(place)) {
    return [place];
  }
  return null;
}

function nodeProducesGeometry(node, lookupNodesById, childrenByParent) {
  if (!node) {
    return false;
  }
  if (node.asset !== undefined || node.vegetation !== undefined || node.clutter !== undefined
    || node.grass !== undefined || node.instances !== undefined || node.faceImages !== undefined) {
    return true;
  }
  return hasSubtreeGeometry(node.id, lookupNodesById, childrenByParent);
}

function validateAnchorRefOnNode(anchorName, targetNode, path, ownerNodeId, bag, lookupNodesById, childrenByParent) {
  const parsed = parseAnchorName(anchorName);
  if (!parsed) {
    addInvalid(bag, {
      node_id: ownerNodeId,
      path,
      message: `Invalid anchor name "${String(anchorName)}".`,
      fix_hint: 'Use center, origin, a face/edge/corner name, tag:<name>, or a custom anchor.',
    });
    return;
  }
  if (!targetNode) {
    return;
  }
  const hasCustom = Boolean(targetNode.anchors?.[anchorName] ?? targetNode.ports?.[anchorName]);
  if (parsed.kind === 'custom' && !hasCustom) {
    addUnknownRef(bag, {
      node_id: ownerNodeId,
      peer_node_id: targetNode.id,
      path,
      measured: { anchor: anchorName },
      message: `Node "${targetNode.id}" has no custom anchor "${anchorName}".`,
      fix_hint: `Declare "${anchorName}" in "${targetNode.id}".anchors or use a built-in semantic anchor.`,
    });
    return;
  }
  if ((parsed.kind === 'bounds' && parsed.name !== 'center') || parsed.kind === 'tag') {
    if (!hasCustom && !nodeProducesGeometry(targetNode, lookupNodesById, childrenByParent)) {
      addInvalid(bag, {
        node_id: ownerNodeId,
        peer_node_id: targetNode.id,
        path,
        message: `Empty group node "${targetNode.id}" cannot supply surface anchor "${anchorName}".`,
        fix_hint: `Use "origin" or "center", or add child mesh geometry to "${targetNode.id}".`,
      });
    }
  }
}

function validateConstraintSyntax(constraint, path, node, nodesById, bag, lookupNodesById, childrenByParent) {
  if (!isPlainObject(constraint)) {
    addInvalid(bag, {
      node_id: node?.id,
      path,
      message: 'Each place entry must be a constraint object.',
      fix_hint: 'Pass an object with kind: rest_on, attach, align, keep_inside, clear_of, offset, or rotate.',
    });
    return { valid: false, equalityAxes: [] };
  }
  const kind = constraint.kind;
  if (typeof kind !== 'string' || !CONSTRAINT_KINDS.has(kind)) {
    addInvalid(bag, {
      node_id: node?.id,
      path: `${path}.kind`,
      message: `Unknown constraint kind "${String(kind)}".`,
      fix_hint: `Use one of: ${[...CONSTRAINT_KINDS].join(', ')}.`,
    });
    return { valid: false, equalityAxes: [] };
  }
  const allowed = CONSTRAINT_ALLOWED_FIELDS[kind];
  for (const key of Object.keys(constraint)) {
    if (!allowed.has(key)) {
      addInvalid(bag, {
        node_id: node?.id,
        path: `${path}.${key}`,
        message: `Unknown field "${key}" on ${kind} constraint.`,
        fix_hint: `Allowed fields for ${kind}: ${[...allowed].join(', ')}.`,
      });
    }
  }

  const checkTargetNode = (targetId, fieldPath) => {
    if (typeof targetId !== 'string' || !isValidIdentifier(targetId)) {
      addInvalid(bag, {
        node_id: node?.id,
        path: fieldPath,
        message: `${kind}.to must be a valid node ID.`,
        fix_hint: 'Pass the string ID of a node in the recipe.',
      });
      return null;
    }
    if (nodesById) {
      if (node && targetId === node.id) {
        addCycle(bag, {
          node_id: node.id,
          path: fieldPath,
          measured: { cycle: [node.id, node.id] },
          message: `Node "${node.id}" constraint targets itself.`,
          fix_hint: `Target another node in ${kind}.to.`,
        });
        return null;
      }
      const target = nodesById.get(targetId);
      if (!target) {
        addUnknownRef(bag, {
          node_id: node?.id,
          path: fieldPath,
          measured: { ref: targetId },
          message: `Constraint on "${node?.id ?? 'node'}" targets unknown node "${targetId}".`,
          fix_hint: `Use an existing node ID in ${kind}.to.`,
        });
        return null;
      }
      return target;
    }
    return null;
  };

  if (kind === 'rest_on') {
    let targetNode = null;
    if (constraint.to !== undefined && constraint.to !== 'ground') {
      targetNode = checkTargetNode(constraint.to, `${path}.to`);
    }
    if (constraint.anchor !== undefined) {
      if (node && nodesById) {
        validateAnchorRefOnNode(constraint.anchor, node, `${path}.anchor`, node.id, bag, lookupNodesById, childrenByParent);
      } else if (!isValidAnchorSyntax(constraint.anchor)) {
        addInvalid(bag, { path: `${path}.anchor`, message: `Invalid anchor "${String(constraint.anchor)}".` });
      }
    }
    if (constraint.targetAnchor !== undefined) {
      if (targetNode) {
        validateAnchorRefOnNode(constraint.targetAnchor, targetNode, `${path}.targetAnchor`, node?.id, bag, lookupNodesById, childrenByParent);
      } else if (!isValidAnchorSyntax(constraint.targetAnchor)) {
        addInvalid(bag, { node_id: node?.id, path: `${path}.targetAnchor`, message: `Invalid targetAnchor "${String(constraint.targetAnchor)}".` });
      }
    }
    if (constraint.surface !== undefined && constraint.surface !== 'raycast' && constraint.surface !== 'bounds') {
      addInvalid(bag, {
        node_id: node?.id,
        path: `${path}.surface`,
        message: `rest_on.surface must be "raycast" or "bounds", got ${JSON.stringify(constraint.surface)}.`,
        fix_hint: 'Use "raycast" or "bounds".',
      });
    }
    if (constraint.offset !== undefined && !isFiniteFloat32(constraint.offset)) {
      addInvalid(bag, {
        node_id: node?.id,
        path: `${path}.offset`,
        message: 'rest_on.offset must be a finite number in metres.',
        fix_hint: 'Pass a finite number such as 0.01.',
      });
    }
    return { valid: true, equalityAxes: [1] };
  }

  if (kind === 'attach') {
    const targetNode = checkTargetNode(constraint.to, `${path}.to`);
    const fromAnchor = constraint.from ?? 'bottom';
    const atAnchor = constraint.at ?? 'top';
    if (node && nodesById) {
      validateAnchorRefOnNode(fromAnchor, node, `${path}.from`, node.id, bag, lookupNodesById, childrenByParent);
      if (targetNode) {
        validateAnchorRefOnNode(atAnchor, targetNode, `${path}.at`, node.id, bag, lookupNodesById, childrenByParent);
      }
    } else {
      if (constraint.from !== undefined && !isValidAnchorSyntax(constraint.from)) {
        addInvalid(bag, { path: `${path}.from`, message: `Invalid anchor "${String(constraint.from)}".` });
      }
      if (constraint.at !== undefined && !isValidAnchorSyntax(constraint.at)) {
        addInvalid(bag, { path: `${path}.at`, message: `Invalid anchor "${String(constraint.at)}".` });
      }
    }
    if (constraint.offset !== undefined && !isFiniteFloat32(constraint.offset)) {
      addInvalid(bag, { node_id: node?.id, path: `${path}.offset`, message: 'attach.offset must be a finite number.' });
    }
    if (constraint.alignNormals !== undefined && typeof constraint.alignNormals !== 'boolean') {
      addInvalid(bag, { node_id: node?.id, path: `${path}.alignNormals`, message: 'attach.alignNormals must be boolean.' });
    }
    if (constraint.roll !== undefined && !isFiniteFloat32(constraint.roll)) {
      addInvalid(bag, { node_id: node?.id, path: `${path}.roll`, message: 'attach.roll must be a finite angle in degrees.' });
    }
    return { valid: true, equalityAxes: [0, 1, 2] };
  }

  if (kind === 'align') {
    let targetNode = null;
    if (typeof constraint.to !== 'number') {
      targetNode = checkTargetNode(constraint.to, `${path}.to`);
    } else if (!isFiniteFloat32(constraint.to)) {
      addInvalid(bag, { node_id: node?.id, path: `${path}.to`, message: 'align.to numeric coordinate must be finite.' });
    }
    const rawAxes = Array.isArray(constraint.axis) ? constraint.axis : [constraint.axis];
    const axisList = [];
    if (!Array.isArray(rawAxes) || rawAxes.length === 0 || rawAxes.length > 3 || new Set(rawAxes).size !== rawAxes.length) {
      addInvalid(bag, {
        node_id: node?.id,
        path: `${path}.axis`,
        message: 'align.axis must be "x", "y", "z" or a unique array of 1 to 3 axes.',
        fix_hint: 'Pass "x", "y", "z", or e.g. ["x", "z"].',
      });
    } else {
      for (const axisName of rawAxes) {
        if (AXIS_INDEX[axisName] === undefined) {
          addInvalid(bag, {
            node_id: node?.id,
            path: `${path}.axis`,
            message: `Invalid align axis "${String(axisName)}".`,
            fix_hint: 'Use "x", "y", or "z".',
          });
        } else {
          axisList.push(AXIS_INDEX[axisName]);
        }
      }
    }
    const checkAlignPoint = (value, fieldPath, target) => {
      if (value === undefined || value === 'min' || value === 'center' || value === 'max') {
        return;
      }
      if (target && node && nodesById) {
        validateAnchorRefOnNode(value, target, fieldPath, node.id, bag, lookupNodesById, childrenByParent);
      } else if (!isValidAnchorSyntax(value)) {
        addInvalid(bag, { node_id: node?.id, path: fieldPath, message: `Invalid align point "${String(value)}".` });
      }
    };
    checkAlignPoint(constraint.at, `${path}.at`, node);
    if (typeof constraint.to !== 'number') {
      checkAlignPoint(constraint.targetAt, `${path}.targetAt`, targetNode);
    }
    if (constraint.offset !== undefined && !isFiniteFloat32(constraint.offset)) {
      addInvalid(bag, { node_id: node?.id, path: `${path}.offset`, message: 'align.offset must be a finite number.' });
    }
    return { valid: true, equalityAxes: axisList };
  }

  if (kind === 'keep_inside') {
    const targetNode = checkTargetNode(constraint.to, `${path}.to`);
    if (targetNode && nodesById && !nodeProducesGeometry(targetNode, lookupNodesById, childrenByParent)) {
      addInvalid(bag, {
        node_id: node?.id,
        peer_node_id: targetNode.id,
        path: `${path}.to`,
        message: `keep_inside target "${targetNode.id}" is an empty group with no bounds.`,
        fix_hint: `Point keep_inside.to to a mesh or non-empty group.`,
      });
    }
    if (constraint.margin !== undefined) {
      const marginValid = typeof constraint.margin === 'number'
        ? isFiniteFloat32(constraint.margin) && constraint.margin >= 0
        : isFiniteTriple(constraint.margin) && constraint.margin.every(entry => entry >= 0);
      if (!marginValid) {
        addInvalid(bag, {
          node_id: node?.id,
          path: `${path}.margin`,
          message: 'keep_inside.margin must be a non-negative number or [mx, my, mz].',
          fix_hint: 'Pass 0.05 or [0.05, 0, 0.05].',
        });
      }
    }
    if (constraint.axes !== undefined) {
      if (!Array.isArray(constraint.axes) || constraint.axes.length === 0 || constraint.axes.length > 3
        || !constraint.axes.every(axisName => AXIS_INDEX[axisName] !== undefined)
        || new Set(constraint.axes).size !== constraint.axes.length) {
        addInvalid(bag, {
          node_id: node?.id,
          path: `${path}.axes`,
          message: 'keep_inside.axes must be a non-empty array of unique "x", "y", "z".',
          fix_hint: 'Pass e.g. ["x", "z"].',
        });
      }
    }
    return { valid: true, equalityAxes: [] };
  }

  if (kind === 'clear_of') {
    const targets = Array.isArray(constraint.to) ? constraint.to : [constraint.to];
    if (!Array.isArray(targets) || targets.length === 0 || targets.length > 256) {
      addInvalid(bag, {
        node_id: node?.id,
        path: `${path}.to`,
        message: 'clear_of.to must be a node ID or non-empty array of node IDs.',
        fix_hint: 'Pass a target ID or ["obstacle_a", "obstacle_b"].',
      });
    } else {
      for (let index = 0; index < targets.length; index++) {
        checkTargetNode(targets[index], Array.isArray(constraint.to) ? `${path}.to[${index}]` : `${path}.to`);
      }
    }
    if (constraint.gap !== undefined && (!isFiniteFloat32(constraint.gap) || constraint.gap < 0)) {
      addInvalid(bag, { node_id: node?.id, path: `${path}.gap`, message: 'clear_of.gap must be a non-negative finite number.' });
    }
    if (constraint.mode !== undefined && constraint.mode !== '2d' && constraint.mode !== '3d') {
      addInvalid(bag, { node_id: node?.id, path: `${path}.mode`, message: 'clear_of.mode must be "2d" or "3d".' });
    }
    if (constraint.pushAxis !== undefined && !PUSH_AXES.has(constraint.pushAxis)) {
      addInvalid(bag, {
        node_id: node?.id,
        path: `${path}.pushAxis`,
        message: `Invalid clear_of.pushAxis "${String(constraint.pushAxis)}".`,
        fix_hint: 'Use auto, x, y, z, +x, -x, +y, -y, +z, or -z.',
      });
    }
    return { valid: true, equalityAxes: [] };
  }

  if (kind === 'offset') {
    if (!isFiniteTriple(constraint.by)) {
      addInvalid(bag, {
        node_id: node?.id,
        path: `${path}.by`,
        message: 'offset.by must be [dx, dy, dz] finite metres.',
        fix_hint: 'Pass three finite numbers [dx, dy, dz].',
      });
    }
    const space = constraint.space ?? 'world';
    if (space !== 'world' && space !== 'local' && space !== 'anchor') {
      addInvalid(bag, {
        node_id: node?.id,
        path: `${path}.space`,
        message: 'offset.space must be "world", "local", or "anchor".',
        fix_hint: 'Use "world", "local", or "anchor".',
      });
    }
    if (space === 'anchor') {
      if (constraint.anchor === undefined) {
        addInvalid(bag, {
          node_id: node?.id,
          path: `${path}.anchor`,
          message: 'offset with space "anchor" requires an anchor name.',
          fix_hint: 'Pass anchor: "top" or another valid anchor name.',
        });
      } else if (node && nodesById) {
        validateAnchorRefOnNode(constraint.anchor, node, `${path}.anchor`, node.id, bag, lookupNodesById, childrenByParent);
      } else if (!isValidAnchorSyntax(constraint.anchor)) {
        addInvalid(bag, { path: `${path}.anchor`, message: `Invalid anchor "${String(constraint.anchor)}".` });
      }
    } else if (constraint.anchor !== undefined && !isValidAnchorSyntax(constraint.anchor)) {
      addInvalid(bag, { node_id: node?.id, path: `${path}.anchor`, message: `Invalid anchor "${String(constraint.anchor)}".` });
    }
    return { valid: true, equalityAxes: [] };
  }

  if (kind === 'rotate') {
    if (!isFiniteTriple(constraint.by)) {
      addInvalid(bag, {
        node_id: node?.id,
        path: `${path}.by`,
        message: 'rotate.by must be [rx, ry, rz] finite degrees.',
        fix_hint: 'Pass three finite Euler angles in degrees.',
      });
    }
    if (constraint.space !== undefined && constraint.space !== 'local' && constraint.space !== 'world') {
      addInvalid(bag, {
        node_id: node?.id,
        path: `${path}.space`,
        message: 'rotate.space must be "local" or "world".',
        fix_hint: 'Use "local" or "world".',
      });
    }
    return { valid: true, equalityAxes: [] };
  }

  return { valid: false, equalityAxes: [] };
}

function isDescendantOf(nodeId, ancestorId, nodesById) {
  let current = nodesById.get(nodeId)?.parent ?? null;
  const visited = new Set();
  while (current !== null && current !== undefined && !visited.has(current)) {
    if (current === ancestorId) {
      return true;
    }
    visited.add(current);
    current = nodesById.get(current)?.parent ?? null;
  }
  return false;
}

function isGroupLikeNode(node) {
  return Boolean(node && node.geo === undefined && node.geometry === undefined);
}

function collectConstraintTargetIds(node) {
  const targets = [];
  const constraints = normalizePlaceList(node?.place) ?? [];
  for (const constraint of constraints) {
    if (!isPlainObject(constraint)) {
      continue;
    }
    if (constraint.kind === 'rest_on' && typeof constraint.to === 'string' && constraint.to !== 'ground') {
      targets.push(constraint.to);
    } else if ((constraint.kind === 'attach' || constraint.kind === 'keep_inside') && typeof constraint.to === 'string') {
      targets.push(constraint.to);
    } else if (constraint.kind === 'align' && typeof constraint.to === 'string') {
      targets.push(constraint.to);
    } else if (constraint.kind === 'clear_of') {
      const list = Array.isArray(constraint.to) ? constraint.to : [constraint.to];
      for (const entry of list) {
        if (typeof entry === 'string') {
          targets.push(entry);
        }
      }
    }
  }
  for (const relation of node?.relations ?? []) {
    if (relation && relation.kind !== 'level' && typeof relation.to === 'string') {
      targets.push(relation.to);
    }
  }
  return targets;
}

function collectGroupDescendants(groupId, childrenByParent) {
  const descendants = [];
  const visited = new Set([groupId]);
  const stack = [...(childrenByParent.get(groupId) ?? [])];
  while (stack.length > 0) {
    const current = stack.pop();
    if (!current || visited.has(current.id)) {
      continue;
    }
    visited.add(current.id);
    descendants.push(current.id);
    const children = childrenByParent.get(current.id);
    if (children) {
      for (let index = children.length - 1; index >= 0; index--) {
        stack.push(children[index]);
      }
    }
  }
  return descendants;
}

function hasUntargetedRestOn(node) {
  const constraints = normalizePlaceList(node?.place);
  if (!constraints) {
    return false;
  }
  return constraints.some(constraint => isPlainObject(constraint) && constraint.kind === 'rest_on' && constraint.to === undefined);
}

/**
 * Compute deterministic topological order of `nodes` across parent chains, `place` target edges,
 * and group descendant-to-consumer edges, deferring nodes with untargeted `rest_on` (`to === undefined`)
 * after other placed nodes unless explicitly depended upon, and recording `CYCLIC_CONSTRAINT` into `bag`.
 */
export function computeV2DependencyOrder(nodes, bag = null) {
  const nodesById = new Map();
  const indexById = new Map();
  const orderedIds = [];
  for (let index = 0; index < nodes.length; index++) {
    const node = nodes[index];
    if (node && typeof node.id === 'string' && !nodesById.has(node.id)) {
      nodesById.set(node.id, node);
      indexById.set(node.id, index);
      orderedIds.push(node.id);
    }
  }
  const childrenByParent = buildChildrenMap([...nodesById.values()]);
  const finished = new Set();
  const stack = [];
  const reportedCycles = new Set();

  function reportCycle(cycle) {
    if (!bag) {
      return;
    }
    const key = [...cycle].sort().join('|');
    if (reportedCycles.has(key)) {
      return;
    }
    reportedCycles.add(key);
    addCycle(bag, {
      node_id: cycle[0],
      measured: { cycle },
      message: `Dependency cycle detected: ${cycle.join(' -> ')}.`,
      fix_hint: `Break the parent or constraint cycle involving "${cycle[0]}".`,
    });
  }

  function visit(nodeId) {
    if (finished.has(nodeId)) {
      return;
    }
    const stackIndex = stack.indexOf(nodeId);
    if (stackIndex !== -1) {
      reportCycle([...stack.slice(stackIndex), nodeId]);
      return;
    }
    const node = nodesById.get(nodeId);
    if (!node) {
      return;
    }
    stack.push(nodeId);
    if (node.parent !== null && node.parent !== undefined && nodesById.has(node.parent)) {
      visit(node.parent);
    }
    for (const targetId of collectConstraintTargetIds(node)) {
      if (!nodesById.has(targetId)) {
        continue;
      }
      if (targetId === nodeId) {
        reportCycle([nodeId, nodeId]);
        continue;
      }
      const targetNode = nodesById.get(targetId);
      if (isGroupLikeNode(targetNode) && isDescendantOf(nodeId, targetId, nodesById)) {
        reportCycle([nodeId, targetId, nodeId]);
        continue;
      }
      visit(targetId);
      if (isGroupLikeNode(targetNode)) {
        for (const descendantId of collectGroupDescendants(targetId, childrenByParent)) {
          visit(descendantId);
        }
      }
    }
    stack.pop();
    finished.add(nodeId);
  }

  for (const nodeId of orderedIds) {
    visit(nodeId);
  }

  // Kahn topological sort with priority (tier, recipeIndex): tier 1 defers untargeted rest_on nodes.
  const dependentsById = new Map(orderedIds.map(id => [id, new Set()]));
  const inDegree = new Map(orderedIds.map(id => [id, 0]));
  const addEdge = (fromId, toId) => {
    if (fromId === toId || !dependentsById.has(fromId) || !dependentsById.has(toId)) {
      return;
    }
    const dependents = dependentsById.get(fromId);
    if (!dependents.has(toId)) {
      dependents.add(toId);
      inDegree.set(toId, inDegree.get(toId) + 1);
    }
  };

  for (const nodeId of orderedIds) {
    const node = nodesById.get(nodeId);
    if (node.parent !== null && node.parent !== undefined && nodesById.has(node.parent)) {
      addEdge(node.parent, nodeId);
    }
    for (const targetId of collectConstraintTargetIds(node)) {
      if (!nodesById.has(targetId)) {
        continue;
      }
      addEdge(targetId, nodeId);
      const targetNode = nodesById.get(targetId);
      if (isGroupLikeNode(targetNode)) {
        for (const descendantId of collectGroupDescendants(targetId, childrenByParent)) {
          addEdge(descendantId, nodeId);
        }
      }
    }
  }

  const tierById = new Map(orderedIds.map(id => [id, hasUntargetedRestOn(nodesById.get(id)) ? 1 : 0]));
  const ready = [];
  for (const nodeId of orderedIds) {
    if (inDegree.get(nodeId) === 0) {
      ready.push(nodeId);
    }
  }
  const compareReady = (leftId, rightId) => {
    const tierDelta = tierById.get(leftId) - tierById.get(rightId);
    if (tierDelta !== 0) {
      return tierDelta;
    }
    return indexById.get(leftId) - indexById.get(rightId);
  };
  ready.sort(compareReady);

  const order = [];
  const emitted = new Set();
  while (ready.length > 0) {
    const currentId = ready.shift();
    order.push(currentId);
    emitted.add(currentId);
    let inserted = false;
    for (const dependentId of dependentsById.get(currentId)) {
      const nextDegree = inDegree.get(dependentId) - 1;
      inDegree.set(dependentId, nextDegree);
      if (nextDegree === 0) {
        ready.push(dependentId);
        inserted = true;
      }
    }
    if (inserted) {
      ready.sort(compareReady);
    }
  }

  if (order.length < orderedIds.length) {
    for (const nodeId of orderedIds) {
      if (!emitted.has(nodeId)) {
        order.push(nodeId);
      }
    }
  }
  return order;
}

function collectGeoModules(geo, modules) {
  if (!isPlainObject(geo)) {
    return;
  }
  switch (geo.type) {
    case 'csg':
      modules.add('mesh');
      collectGeoModules(geo.base, modules);
      collectGeoModules(geo.cutter, modules);
      return;
    case 'mesh':
      modules.add('mesh');
      if (geo.base) collectGeoModules(geo.base, modules);
      return;
    case 'array':
      modules.add('mesh');
      if (geo.curve) modules.add('modeling');
      collectGeoModules(geo.item, modules);
      return;
    case 'sweep':
    case 'lathe':
    case 'extrude':
    case 'tube':
    case 'curve':
    case 'sdf':
    case 'cloud':
    case 'line':
      modules.add('modeling');
      return;
    case 'text':
      modules.add('text');
      return;
    case 'terrain':
      modules.add('terrain');
      return;
    case 'floorPlan':
      modules.add('floorPlan');
      return;
    case 'fragment':
      modules.add('fracture');
      return;
    case 'dented':
      modules.add('vehicleDamage');
      return;
    default:
      return;
  }
}

/**
 * Emit required lazy-load module names directly from a parsed `crucible.scene` v2 recipe
 * without calling `JSON.stringify` regex scanning.
 */
export function v2ModulesNeeded(recipe) {
  const modules = new Set(['sceneV2']);
  if (!isPlainObject(recipe)) {
    return [...modules];
  }
  for (const geometry of Array.isArray(recipe.geometries) ? recipe.geometries : []) {
    collectGeoModules(geometry, modules);
  }
  for (const node of Array.isArray(recipe.nodes) ? recipe.nodes : []) {
    if (!isPlainObject(node)) {
      continue;
    }
    if (node.geo) collectGeoModules(node.geo, modules);
    if (node.place !== undefined || node.relations !== undefined || node.ports !== undefined) {
      modules.add('relations');
    }
    if (node.asset !== undefined || node.faceImages !== undefined) modules.add('assets');
    if (node.vegetation !== undefined) modules.add('vegetation');
    if (node.clutter !== undefined) modules.add('clutter');
    if (node.grass !== undefined) modules.add('grass');
    if (node.billboard !== undefined) modules.add('textBillboard');
    if (node.collections !== undefined) modules.add('collections');
    if (node.instances !== undefined) modules.add('mesh');
    if (node.properties?.locked !== undefined || node.properties?.lockedAxes !== undefined) {
      modules.add('locks');
    }
  }
  for (const material of Array.isArray(recipe.materials) ? recipe.materials : []) {
    if (!isPlainObject(material)) {
      continue;
    }
    if (material.pattern !== undefined || material.layers !== undefined) modules.add('patterns');
    if (material.preset !== undefined) modules.add('materialPresets');
    if (material.text !== undefined) modules.add('textPanel');
    if (material.subsurface !== undefined) modules.add('subsurfaceShader');
    if (material.surfaceCover !== undefined) modules.add('surfaceCover');
    if (material.retro !== undefined) modules.add('retroShader');
    if (material.waterGlint !== undefined) modules.add('glitterShader');
    if (material.emissionMask !== undefined) modules.add('emissionMask');
    if (material.snippet !== undefined) modules.add('materialSnippet');
    if ((material.anisotropy ?? 0) > 0 || (material.iridescence ?? 0) > 0 || (material.softEdge ?? 0) > 0) {
      modules.add('layerShaders');
    }
    if ((material.transmission ?? 0) > 0 || material.tag === 'liquid' || material.tag === 'foam' || material.preset === 'glass') {
      modules.add('liquidShader');
    }
    if ((material.toon ?? 0) > 0 || material.toonRim || material.toonBase) modules.add('lineArt');
    if (material.tag === 'water' || material.waterPreset || material.absorption || material.turbidity || material.caustics || material.waterRamp) {
      modules.add('worldMaterials');
    }
    if ((material.metallic ?? 0) >= 0.5) modules.add('reflections');
    if (material.heightScale !== undefined && material.heightScale > 0) modules.add('heightParallaxShader');
    if (material.detailNormalMap !== undefined) modules.add('detailNormalShader');
    if (material.bakeFrom !== undefined) modules.add('bakeDetail');
    if (material.map !== undefined || material.colorMap !== undefined || material.normalMap !== undefined
      || material.roughnessMap !== undefined || material.metallicMap !== undefined || material.occlusionMap !== undefined
      || material.heightMap !== undefined || material.detailNormalMap !== undefined || material.textureSet !== undefined
      || material.bakeFrom !== undefined) {
      modules.add('assets');
    }
  }
  if (recipe.motion !== undefined && recipe.motion !== null) modules.add('motion');
  if (recipe.physics !== undefined && recipe.physics !== null) modules.add('physics');
  if (recipe.cloth !== undefined && recipe.cloth !== null) modules.add('cloth');
  if (recipe.particles !== undefined && recipe.particles !== null) modules.add('particles');
  if (recipe.timeline !== undefined && recipe.timeline !== null) modules.add('timeline');
  if (recipe.bake !== undefined && recipe.bake !== null) {
    modules.add('bake');
    modules.add('bakeDeferred');
  }
  if (recipe.postPasses !== undefined || recipe.postPassesAntialias !== undefined) modules.add('userPass');
  if (recipe.pixelGrid !== undefined && recipe.pixelGrid !== null) modules.add('pixelGrid');
  if (recipe.game !== undefined && recipe.game !== null) modules.add('game');
  if (recipe.collections !== undefined) modules.add('collections');

  const environment = recipe.environment;
  if (isPlainObject(environment)) {
    if (environment.sky?.type === 'physical' || environment.sky?.type === 'gradient') modules.add('physicalSky');
    if (environment.skybox !== undefined) modules.add('skybox');
    if (environment.reflectionHdri !== undefined) modules.add('reflectionEnvironment');
    if (environment.lines !== undefined && environment.lines !== null) modules.add('lineArt');
    if (environment.rain !== undefined && environment.rain !== null) modules.add('rain');
    if (environment.puddles !== undefined && environment.puddles !== null) modules.add('waterReflection');
    if (environment.viewTransform !== undefined || environment.look !== undefined) modules.add('viewTransform');
    if (environment.volumeFog !== undefined || environment.localVolumes !== undefined) modules.add('fogShader');
    if (environment.keyAffects !== undefined) modules.add('lightLinking');
    for (const lightField of ['pointLights', 'spotLights', 'areaLights']) {
      for (const light of Array.isArray(environment[lightField]) ? environment[lightField] : []) {
        if (light?.affects !== undefined) modules.add('lightLinking');
        if (light?.parent !== undefined || light?.face !== undefined) modules.add('lightParenting');
      }
    }
    if (environment.shadowCascades !== undefined || (Array.isArray(environment.areaLights) && environment.areaLights.length > 0)) {
      modules.add('cascades');
    }
  }

  const effects = recipe.effects;
  if (isPlainObject(effects)) {
    if (effects.bloom !== undefined) modules.add('bloomPyramid');
    if ((effects.motionBlur?.objects ?? 0) > 0) modules.add('objectMotionBlur');
    const postStepKeys = ['colorBalance', 'colorCorrection', 'sunRays', 'glare', 'lensDistortion', 'stylize', 'composite', 'localToneMapping', 'autoExposure', 'distortion', 'flash'];
    if (postStepKeys.some(key => effects[key] !== undefined)) modules.add('postSteps');
  }
  return [...modules];
}

function validateRecipeCore(recipe, options, stage) {
  const maxFindings = options?.maxFindings ?? DEFAULT_MAX_FINDINGS;
  const ignore = extractIgnoreRules(recipe, options?.ignore);
  const bag = createDiagnosticBag({ maxFindings, ignore });
  const neededModules = v2ModulesNeeded(recipe);

  if (!isPlainObject(recipe)) {
    addInvalid(bag, { path: 'recipe', message: 'Recipe must be a plain JSON object.' });
    return { ...bag.toResult({ stage, maxFindings }), neededModules, order: [] };
  }

  for (const key of Object.keys(recipe)) {
    if (!TOP_LEVEL_FIELDS.has(key)) {
      addInvalid(bag, {
        path: key,
        message: `Unknown top-level recipe field "${key}".`,
        fix_hint: 'Remove the unknown field or check scene_capabilities.',
      });
    }
  }
  if (recipe.format !== 'crucible.scene') {
    addInvalid(bag, {
      path: 'format',
      measured: { value: recipe.format },
      message: `Recipe format must be "crucible.scene", got ${JSON.stringify(recipe.format)}.`,
      fix_hint: 'Set format to "crucible.scene".',
    });
  }
  if (recipe.schemaVersion !== 2) {
    addInvalid(bag, {
      path: 'schemaVersion',
      measured: { value: recipe.schemaVersion },
      message: `v2 validator requires schemaVersion 2, got ${JSON.stringify(recipe.schemaVersion)}.`,
      fix_hint: 'Set schemaVersion to 2.',
    });
  }

  const geometryIds = new Set();
  if (recipe.geometries !== undefined) {
    if (!Array.isArray(recipe.geometries) || recipe.geometries.length > V2_MAX_GEOMETRIES) {
      addInvalid(bag, {
        path: 'geometries',
        message: `geometries must be an array of at most ${V2_MAX_GEOMETRIES} entries.`,
        fix_hint: 'Provide an array of geometry definitions or omit geometries when using inline node.geo.',
      });
    } else {
      for (let index = 0; index < recipe.geometries.length; index++) {
        const entry = recipe.geometries[index];
        if (!isPlainObject(entry) || !isValidIdentifier(entry.id)) {
          addInvalid(bag, {
            path: `geometries[${index}].id`,
            message: `Geometry at index ${index} has an invalid or missing id.`,
            fix_hint: 'Give every geometry entry a unique non-empty id.',
          });
          continue;
        }
        if (geometryIds.has(entry.id)) {
          addInvalid(bag, {
            path: `geometries[${index}].id`,
            message: `Duplicate geometry id "${entry.id}".`,
            fix_hint: `Rename duplicate geometry "${entry.id}".`,
          });
        }
        geometryIds.add(entry.id);
        const geoCheck = validateGeoDescriptor(entry, { path: `geometries[${index}]`, allowId: true, maxVertices: MAX_CUTTER_WORK_VERTICES });
        if (!geoCheck.ok) {
          addInvalid(bag, {
            path: geoCheck.error?.fieldPath ?? `geometries[${index}]`,
            message: geoCheck.error.message,
            fix_hint: `Fix geometry "${entry.id}" parameters.`,
          });
        }
      }
    }
  }

  const materialIds = new Set();
  const hasExplicitMaterials = recipe.materials !== undefined;
  if (hasExplicitMaterials) {
    if (!Array.isArray(recipe.materials) || recipe.materials.length > V2_MAX_MATERIALS) {
      addInvalid(bag, {
        path: 'materials',
        message: `materials must be an array of at most ${V2_MAX_MATERIALS} entries.`,
        fix_hint: 'Pass an array of material objects or omit materials to use "default".',
      });
    } else {
      for (let index = 0; index < recipe.materials.length; index++) {
        const material = recipe.materials[index];
        if (!isPlainObject(material) || !isValidIdentifier(material.id)) {
          addInvalid(bag, {
            path: `materials[${index}].id`,
            message: `Material at index ${index} has an invalid or missing id.`,
            fix_hint: 'Give every material a unique non-empty string id.',
          });
          continue;
        }
        if (materialIds.has(material.id)) {
          addInvalid(bag, {
            path: `materials[${index}].id`,
            message: `Duplicate material id "${material.id}".`,
            fix_hint: `Rename duplicate material "${material.id}".`,
          });
        }
        materialIds.add(material.id);
      }
    }
  }

  if (!Array.isArray(recipe.nodes) || recipe.nodes.length > V2_MAX_NODES) {
    addInvalid(bag, {
      path: 'nodes',
      message: `nodes must be an array of 0 to ${V2_MAX_NODES} node objects.`,
      fix_hint: 'Provide recipe.nodes as an array of node objects.',
    });
    return { ...bag.toResult({ stage, maxFindings }), neededModules, order: [] };
  }

  const nodesById = new Map();
  const lookupNodesById = new Map();
  for (let index = 0; index < recipe.nodes.length; index++) {
    const node = recipe.nodes[index];
    if (!isPlainObject(node) || !isValidIdentifier(node.id)) {
      addInvalid(bag, {
        path: `nodes[${index}].id`,
        message: `Node at index ${index} has an invalid or missing id.`,
        fix_hint: 'Give every node a unique non-blank id (1 to 128 chars).',
      });
      continue;
    }
    if (nodesById.has(node.id)) {
      addInvalid(bag, {
        node_id: node.id,
        path: `nodes[${index}].id`,
        message: `Duplicate node id "${node.id}".`,
        fix_hint: `Rename duplicate node "${node.id}".`,
      });
      continue;
    }
    nodesById.set(node.id, node);
    lookupNodesById.set(node.id, node.geometry === undefined && node.geo !== undefined ? { ...node, geometry: node.id } : node);
  }
  const childrenByParent = buildChildrenMap([...lookupNodesById.values()]);

  for (let index = 0; index < recipe.nodes.length; index++) {
    const node = recipe.nodes[index];
    if (!isPlainObject(node) || !isValidIdentifier(node.id)) {
      continue;
    }
    const nodePath = `nodes[${index}]`;
    for (const key of Object.keys(node)) {
      if (!NODE_ALLOWED_FIELDS.has(key)) {
        addInvalid(bag, {
          node_id: node.id,
          path: `${nodePath}.${key}`,
          message: `Unknown field "${key}" on node "${node.id}".`,
          fix_hint: `Remove unknown field "${key}" from "${node.id}".`,
        });
      }
    }

    if (node.parent !== undefined && node.parent !== null) {
      if (!isValidIdentifier(node.parent)) {
        addInvalid(bag, {
          node_id: node.id,
          path: `${nodePath}.parent`,
          message: `Node "${node.id}" has invalid parent id.`,
          fix_hint: 'Set parent to null or an existing node ID.',
        });
      } else if (node.parent === node.id) {
        addCycle(bag, {
          node_id: node.id,
          path: `${nodePath}.parent`,
          measured: { cycle: [node.id, node.id] },
          message: `Node "${node.id}" cannot parent itself.`,
          fix_hint: `Set parent of "${node.id}" to null or another node ID.`,
        });
      } else if (!nodesById.has(node.parent)) {
        addUnknownRef(bag, {
          node_id: node.id,
          path: `${nodePath}.parent`,
          measured: { ref: node.parent },
          message: `Node "${node.id}" references missing parent "${node.parent}".`,
          fix_hint: `Set parent of "${node.id}" to null or an existing node ID.`,
        });
      }
    }

    const hasInlineGeo = node.geo !== undefined;
    const hasSharedGeometry = node.geometry !== undefined;
    if (hasInlineGeo && hasSharedGeometry) {
      addInvalid(bag, {
        node_id: node.id,
        path: `${nodePath}.geo`,
        message: `Node "${node.id}" sets both geo and geometry; they are mutually exclusive.`,
        fix_hint: 'Keep either inline geo or shared geometry ID, not both.',
      });
    } else if (hasInlineGeo) {
      const geoCheck = validateGeoDescriptor(node.geo, { path: `${nodePath}.geo`, allowId: false, maxVertices: MAX_CUTTER_WORK_VERTICES });
      if (!geoCheck.ok) {
        addInvalid(bag, {
          node_id: node.id,
          path: geoCheck.error?.fieldPath ?? `${nodePath}.geo`,
          message: geoCheck.error.message,
          fix_hint: `Fix inline geo on "${node.id}".`,
        });
      }
    } else if (hasSharedGeometry) {
      if (!isValidIdentifier(node.geometry) || !geometryIds.has(node.geometry)) {
        addUnknownRef(bag, {
          node_id: node.id,
          path: `${nodePath}.geometry`,
          measured: { ref: node.geometry },
          message: `Node "${node.id}" references missing geometry "${String(node.geometry)}".`,
          fix_hint: `Add geometry "${String(node.geometry)}" to recipe.geometries or use inline geo.`,
        });
      }
    }

    const isMeshNode = hasInlineGeo || hasSharedGeometry;
    if (!isMeshNode && node.material !== undefined) {
      addInvalid(bag, {
        node_id: node.id,
        path: `${nodePath}.material`,
        message: `Group node "${node.id}" cannot carry a material without geo or geometry.`,
        fix_hint: `Remove material from group node "${node.id}" or add geo/geometry.`,
      });
    } else if (isMeshNode && node.material !== undefined) {
      if (!isValidIdentifier(node.material)) {
        addInvalid(bag, {
          node_id: node.id,
          path: `${nodePath}.material`,
          message: `Node "${node.id}" material must be a valid identifier.`,
          fix_hint: 'Pass an existing material ID or omit material to use "default".',
        });
      } else if (hasExplicitMaterials ? !materialIds.has(node.material) : node.material !== 'default') {
        addUnknownRef(bag, {
          node_id: node.id,
          path: `${nodePath}.material`,
          measured: { ref: node.material },
          message: `Node "${node.id}" references missing material "${node.material}".`,
          fix_hint: `Add material "${node.material}" to recipe.materials or omit material to use "default".`,
        });
      }
    }

    if (node.translation !== undefined && !isFiniteTriple(node.translation)) {
      addInvalid(bag, {
        node_id: node.id,
        path: `${nodePath}.translation`,
        measured: { value: node.translation },
        message: `Node "${node.id}" translation must be [x, y, z] finite numbers.`,
        fix_hint: 'Pass three finite numbers [x, y, z] in metres.',
      });
    }
    if (node.rotation !== undefined && !isValidRotation(node.rotation)) {
      addInvalid(bag, {
        node_id: node.id,
        path: `${nodePath}.rotation`,
        measured: { value: node.rotation },
        message: `Node "${node.id}" rotation must be [rx, ry, rz] Euler degrees or a nonzero [x, y, z, w] quaternion.`,
        fix_hint: 'Pass [rx, ry, rz] degrees such as [0, 90, 0] or a nonzero quaternion.',
      });
    }
    if (node.scale !== undefined && !isPositiveTriple(node.scale)) {
      addInvalid(bag, {
        node_id: node.id,
        path: `${nodePath}.scale`,
        measured: { value: node.scale },
        message: `Node "${node.id}" scale must be three positive finite numbers.`,
        fix_hint: 'Pass positive scale [sx, sy, sz] such as [1, 1, 1].',
      });
    }
    if (node.pivot !== undefined && !isFiniteTriple(node.pivot)) {
      addInvalid(bag, {
        node_id: node.id,
        path: `${nodePath}.pivot`,
        measured: { value: node.pivot },
        message: `Node "${node.id}" pivot must be [px, py, pz] finite numbers.`,
        fix_hint: 'Pass three finite numbers [px, py, pz] in metres.',
      });
    }

    validateAnchorsMap(node.anchors, 'anchors', `${nodePath}.anchors`, node.id, bag);
    validateAnchorsMap(node.ports, 'ports', `${nodePath}.ports`, node.id, bag);
    validateLintIgnoreField(node.lint_ignore, `${nodePath}.lint_ignore`, node.id, bag);

    if (node.place !== undefined) {
      const constraints = normalizePlaceList(node.place);
      if (!constraints || constraints.length === 0 || constraints.length > V2_MAX_CONSTRAINTS_PER_NODE) {
        addInvalid(bag, {
          node_id: node.id,
          path: `${nodePath}.place`,
          message: `Node "${node.id}" place must be a single constraint object or an array of 1 to ${V2_MAX_CONSTRAINTS_PER_NODE} constraints.`,
          fix_hint: 'Pass one constraint object or an array of 1 to 8 constraints.',
        });
      } else {
        const lockedAxes = new Map();
        const parsedConstraints = [];
        constraints.forEach((constraint, constraintIndex) => {
          const constraintPath = Array.isArray(node.place) ? `${nodePath}.place[${constraintIndex}]` : `${nodePath}.place`;
          const info = validateConstraintSyntax(constraint, constraintPath, node, nodesById, bag, lookupNodesById, childrenByParent);
          parsedConstraints.push({ constraint, constraintPath, info });
          if (info.valid) {
            for (const axis of info.equalityAxes) {
              if (lockedAxes.has(axis)) {
                addConflict(bag, {
                  node_id: node.id,
                  path: constraintPath,
                  measured: { axis: AXIS_NAMES[axis], previous_index: lockedAxes.get(axis), index: constraintIndex },
                  message: `Node "${node.id}" has multiple equality constraints claiming the ${AXIS_NAMES[axis]} axis.`,
                  fix_hint: `Keep only one equality constraint (rest_on, attach, or align) claiming ${AXIS_NAMES[axis]} on "${node.id}".`,
                });
              } else {
                lockedAxes.set(axis, constraintIndex);
              }
            }
          }
        });
        for (const { constraint, constraintPath, info } of parsedConstraints) {
          if (!info.valid || constraint.kind !== 'clear_of') {
            continue;
          }
          const mode = constraint.mode ?? '2d';
          const pushAxis = constraint.pushAxis ?? 'auto';
          if (pushAxis === 'auto') {
            const activeAxes = mode === '2d' ? [0, 2] : [0, 1, 2];
            if (activeAxes.every(axis => lockedAxes.has(axis))) {
              addConflict(bag, {
                node_id: node.id,
                path: constraintPath,
                measured: { mode, locked_axes: [...lockedAxes.keys()].map(axis => AXIS_NAMES[axis]) },
                message: `Node "${node.id}" clear_of (${mode}) has no unconstrained axis left to push along.`,
                fix_hint: 'Leave at least one active axis unconstrained by equality constraints.',
              });
            }
          } else {
            const axisLetter = pushAxis.replace(/^[+-]/, '');
            const axisIndex = AXIS_INDEX[axisLetter];
            if (mode === '2d' && axisIndex === 1) {
              addConflict(bag, {
                node_id: node.id,
                path: `${constraintPath}.pushAxis`,
                message: `clear_of in 2d mode cannot resolve along pushAxis "${pushAxis}".`,
                fix_hint: 'Use mode "3d" or push along x or z.',
              });
            } else if (lockedAxes.has(axisIndex)) {
              addConflict(bag, {
                node_id: node.id,
                path: `${constraintPath}.pushAxis`,
                message: `clear_of pushAxis "${pushAxis}" conflicts with an equality constraint locking ${axisLetter}.`,
                fix_hint: 'Choose an unlocked pushAxis or remove the conflicting equality constraint.',
              });
            }
          }
        }
      }
    }
  }

  const order = computeV2DependencyOrder(recipe.nodes, bag);
  const result = bag.toResult({ stage, maxFindings });
  return { ...result, neededModules, order };
}

/** Validate a `crucible.scene` v2 recipe, returning DiagnosticBag findings, `neededModules`, and dependency `order`. */
export function validateSceneV2(recipe, options = {}) {
  return validateRecipeCore(recipe, options, 'validate');
}

/** Compile-gate check for a `crucible.scene` v2 recipe (`stage: 'compiler'`). */
export function compileSceneV2(recipe, options = {}) {
  return validateRecipeCore(recipe, options, 'compiler');
}

const V2_ONLY_GEOMETRY_TYPES = new Set(['capsule', 'sweep', 'csg', 'array']);
const SHARED_V1_V2_GEOMETRY_TYPES = new Set(['box', 'cylinder', 'sphere', 'cone', 'icoSphere', 'torus', 'circle', 'grid', 'line']);
const V2_METER_DIMENSION_FIELDS = ['size', 'width', 'height', 'depth', 'radius'];

function shouldValidateAddGeometryAsV2(geometry, schemaVersion) {
  if (schemaVersion === 2) {
    return V2_GEO_TYPES.includes(geometry.type);
  }
  if (V2_ONLY_GEOMETRY_TYPES.has(geometry.type)) {
    return true;
  }
  if (SHARED_V1_V2_GEOMETRY_TYPES.has(geometry.type)) {
    if (geometry.type === 'line') {
      return false;
    }
    return V2_METER_DIMENSION_FIELDS.some(field => Object.hasOwn(geometry, field));
  }
  if (geometry.type === 'plane') {
    return ['size', 'width', 'depth'].some(field => Object.hasOwn(geometry, field));
  }
  return false;
}

/**
 * Node-side field and syntax validation for `scene_apply` operations on `schemaVersion: 2` scenes.
 * Cross-node references and DAG checks run against the staged candidate recipe in the runtime.
 */
export function validateV2OperationFields(operation, options = {}) {
  const maxFindings = options?.maxFindings ?? DEFAULT_MAX_FINDINGS;
  const schemaVersion = options?.schemaVersion ?? 2;
  const bag = createDiagnosticBag({ maxFindings });
  if (!isPlainObject(operation) || typeof operation.type !== 'string' || !operation.type.trim()) {
    addInvalid(bag, { path: 'operation', message: 'Each operation must be an object with a non-empty type.' });
    return bag.toResult({ stage: 'validate', maxFindings });
  }

  const validateNodePatch = (fields, pathPrefix, allowClearing) => {
    const hasGeoValue = fields.geo !== undefined && !(allowClearing && fields.geo === null);
    const hasGeometryValue = fields.geometry !== undefined && !(allowClearing && fields.geometry === null);
    if (hasGeoValue && hasGeometryValue) {
      addInvalid(bag, {
        node_id: fields.id,
        path: `${pathPrefix}.geo`,
        message: 'Node cannot specify both geo and geometry.',
        fix_hint: 'Pass either inline geo or a shared geometry ID.',
      });
    }
    if (hasGeoValue) {
      const geoCheck = validateGeoDescriptor(fields.geo, { path: `${pathPrefix}.geo`, allowId: false, maxVertices: MAX_CUTTER_WORK_VERTICES });
      if (!geoCheck.ok) {
        addInvalid(bag, {
          node_id: fields.id,
          path: geoCheck.error?.fieldPath ?? `${pathPrefix}.geo`,
          message: geoCheck.error.message,
        });
      }
    }
    if (fields.translation !== undefined && !isFiniteTriple(fields.translation)) {
      addInvalid(bag, { node_id: fields.id, path: `${pathPrefix}.translation`, message: 'translation must be [x, y, z] finite numbers.' });
    }
    if (fields.rotation !== undefined && !isValidRotation(fields.rotation)) {
      addInvalid(bag, {
        node_id: fields.id,
        path: `${pathPrefix}.rotation`,
        message: 'rotation must be [rx, ry, rz] Euler degrees or a nonzero [x, y, z, w] quaternion.',
      });
    }
    if (fields.scale !== undefined && !isPositiveTriple(fields.scale)) {
      addInvalid(bag, { node_id: fields.id, path: `${pathPrefix}.scale`, message: 'scale must be three positive finite numbers.' });
    }
    if (fields.pivot !== undefined && !isFiniteTriple(fields.pivot)) {
      addInvalid(bag, { node_id: fields.id, path: `${pathPrefix}.pivot`, message: 'pivot must be [px, py, pz] finite numbers.' });
    }
    if (!(allowClearing && fields.anchors === null)) {
      validateAnchorsMap(fields.anchors, 'anchors', `${pathPrefix}.anchors`, fields.id ?? 'node', bag);
    }
    if (!(allowClearing && fields.ports === null)) {
      validateAnchorsMap(fields.ports, 'ports', `${pathPrefix}.ports`, fields.id ?? 'node', bag);
    }
    if (!(allowClearing && fields.lint_ignore === null)) {
      validateLintIgnoreField(fields.lint_ignore, `${pathPrefix}.lint_ignore`, fields.id ?? 'node', bag);
    }

    if (fields.place !== undefined) {
      if (allowClearing && (fields.place === null || (Array.isArray(fields.place) && fields.place.length === 0))) {
        return;
      }
      const list = normalizePlaceList(fields.place);
      if (!list || list.length === 0 || list.length > V2_MAX_CONSTRAINTS_PER_NODE) {
        addInvalid(bag, {
          node_id: fields.id,
          path: `${pathPrefix}.place`,
          message: `place must be a single constraint object or 1 to ${V2_MAX_CONSTRAINTS_PER_NODE} constraints.`,
        });
      } else {
        list.forEach((constraint, index) => {
          const path = Array.isArray(fields.place) ? `${pathPrefix}.place[${index}]` : `${pathPrefix}.place`;
          validateConstraintSyntax(constraint, path, null, null, bag, null, null);
        });
      }
    }
  };

  if (operation.type === 'add-node') {
    if (!isPlainObject(operation.node)) {
      addInvalid(bag, { path: 'operation.node', message: 'add-node requires a node object.' });
    } else {
      validateNodePatch(operation.node, 'operation.node', false);
    }
  } else if (operation.type === 'set-node') {
    if (!isValidIdentifier(operation.id)) {
      addInvalid(bag, { path: 'operation.id', message: 'set-node requires a valid node id.' });
    }
    validateNodePatch(operation, 'operation', true);
  } else if (operation.type === 'add-geometry') {
    if (!isPlainObject(operation.geometry) || !isValidIdentifier(operation.geometry.id)) {
      addInvalid(bag, { path: 'operation.geometry', message: 'add-geometry requires a geometry object with id.' });
    } else if (shouldValidateAddGeometryAsV2(operation.geometry, schemaVersion)) {
      const geoCheck = validateGeoDescriptor(operation.geometry, { path: 'operation.geometry', allowId: true, maxVertices: MAX_CUTTER_WORK_VERTICES });
      if (!geoCheck.ok) {
        addInvalid(bag, {
          path: geoCheck.error?.fieldPath ?? 'operation.geometry',
          message: geoCheck.error.message,
        });
      }
    }
  }

  return bag.toResult({ stage: 'validate', maxFindings });
}
