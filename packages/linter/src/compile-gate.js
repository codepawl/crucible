import { meshFromGeometry } from '../../../src/mesh-convert.js';
import { lintMesh } from '../../../src/mesh-lint.js';
import { createDiagnosticBag } from '../../../src/diagnostic-bag.js';
import { toFindingResult } from '../../../src/finding-contract.js';
import { buildChildrenMap } from '../../../src/node-bounds.js';
import { compileSceneV2 } from '../../scene-v2/index.mjs';
import { extractIgnoreMap, LINTER_RULES, resolveLinterOptions } from './rules.js';

// Pure-CPU Compiler Gate (hard-block errors).
// Validates references, parent + v1 relation cycles, parameter validity, empty CSG results,
// true non-manifold topology (never flagging valid open boundary surfaces), inverted normals,
// and opt-in self-intersections.

const RELATION_AXIS_MAP = Object.freeze({ x: 0, y: 1, z: 2 });
const SIDE_AXIS_MAP = Object.freeze({ '+x': 0, '-x': 0, '+y': 1, '-y': 1, '+z': 2, '-z': 2 });

function axesOfV1Relation(relation) {
  if (!relation || typeof relation !== 'object') {
    return [];
  }
  switch (relation.kind) {
    case 'attach':
    case 'connect':
      return [0, 1, 2];
    case 'gap':
    case 'flush':
      return SIDE_AXIS_MAP[relation.side] === undefined ? [] : [SIDE_AXIS_MAP[relation.side]];
    case 'align':
      return RELATION_AXIS_MAP[relation.axis] === undefined ? [] : [RELATION_AXIS_MAP[relation.axis]];
    case 'level':
      return [1];
    case 'centered':
      return Array.isArray(relation.axes)
        ? relation.axes.map(axis => RELATION_AXIS_MAP[axis]).filter(index => index !== undefined)
        : [0, 1, 2];
    default:
      return [];
  }
}

function isFiniteTriple(value) {
  return Array.isArray(value) && value.length === 3 && value.every(entry => typeof entry === 'number' && Number.isFinite(entry));
}

function isFiniteQuaternion(value) {
  if (!Array.isArray(value) || value.length !== 4 || !value.every(entry => typeof entry === 'number' && Number.isFinite(entry))) {
    return false;
  }
  const lengthSquared = value[0] * value[0] + value[1] * value[1] + value[2] * value[2] + value[3] * value[3];
  return lengthSquared > 1e-12;
}

function isDescendant(nodeId, ancestorId, nodesById) {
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

function checkRecipeReferencesAndParams(recipe, bag, rules) {
  const geometries = Array.isArray(recipe?.geometries) ? recipe.geometries : [];
  const materials = Array.isArray(recipe?.materials) ? recipe.materials : [];
  const nodes = Array.isArray(recipe?.nodes) ? recipe.nodes : [];

  const geometryIds = new Set(geometries.map(entry => entry?.id).filter(Boolean));
  const materialIds = new Set(materials.map(entry => entry?.id).filter(Boolean));
  const nodesById = new Map();

  for (let index = 0; index < nodes.length; index++) {
    const node = nodes[index];
    if (!node || typeof node !== 'object' || typeof node.id !== 'string' || !node.id.trim()) {
      if (rules.invalidParam) {
        bag.addError('INVALID_PARAM', {
          priority: LINTER_RULES.INVALID_PARAM.priority,
          path: `nodes[${index}].id`,
          message: `Node at index ${index} has an invalid or missing id.`,
          fix_hint: 'Give every node a unique non-empty string id.',
        });
      }
      continue;
    }
    if (nodesById.has(node.id) && rules.invalidParam) {
      bag.addError('INVALID_PARAM', {
        priority: LINTER_RULES.INVALID_PARAM.priority,
        node_id: node.id,
        path: `nodes[${index}].id`,
        message: `Duplicate node id "${node.id}".`,
        fix_hint: `Rename the duplicate node "${node.id}" so every node id is unique.`,
      });
    }
    nodesById.set(node.id, node);
  }

  for (let index = 0; index < nodes.length; index++) {
    const node = nodes[index];
    if (!node || typeof node.id !== 'string') {
      continue;
    }
    if (rules.unknownRef) {
      if (node.geometry !== undefined && node.geometry !== null && !geometryIds.has(node.geometry)) {
        bag.addError('UNKNOWN_REF', {
          priority: LINTER_RULES.UNKNOWN_REF.priority,
          node_id: node.id,
          path: `nodes[${index}].geometry`,
          measured: { ref: node.geometry },
          message: `Node "${node.id}" references missing geometry "${node.geometry}".`,
          fix_hint: `Add geometry "${node.geometry}" or point "${node.id}" to an existing geometry ID.`,
        });
      }
      if (node.material !== undefined && node.material !== null && materialIds.size > 0 && !materialIds.has(node.material)) {
        bag.addError('UNKNOWN_REF', {
          priority: LINTER_RULES.UNKNOWN_REF.priority,
          node_id: node.id,
          path: `nodes[${index}].material`,
          measured: { ref: node.material },
          message: `Node "${node.id}" references missing material "${node.material}".`,
          fix_hint: `Add material "${node.material}" or assign an existing material ID to "${node.id}".`,
        });
      }
      if (node.parent !== undefined && node.parent !== null && !nodesById.has(node.parent)) {
        bag.addError('UNKNOWN_REF', {
          priority: LINTER_RULES.UNKNOWN_REF.priority,
          node_id: node.id,
          path: `nodes[${index}].parent`,
          measured: { ref: node.parent },
          message: `Node "${node.id}" references missing parent "${node.parent}".`,
          fix_hint: `Set parent of "${node.id}" to null or to an existing node ID.`,
        });
      }
    }

    if (rules.invalidParam) {
      if (node.translation !== undefined && !isFiniteTriple(node.translation)) {
        bag.addError('INVALID_PARAM', {
          priority: LINTER_RULES.INVALID_PARAM.priority,
          node_id: node.id,
          path: `nodes[${index}].translation`,
          measured: { value: node.translation },
          message: `Node "${node.id}" has a non-finite or malformed translation.`,
          fix_hint: 'Pass three finite numbers [x, y, z] in meters for translation.',
        });
      }
      if (node.scale !== undefined) {
        if (!isFiniteTriple(node.scale) || node.scale.some(axis => Math.abs(axis) < 1e-9)) {
          bag.addError('INVALID_PARAM', {
            priority: LINTER_RULES.INVALID_PARAM.priority,
            node_id: node.id,
            path: `nodes[${index}].scale`,
            measured: { value: node.scale },
            message: `Node "${node.id}" has a zero or non-finite scale axis.`,
            fix_hint: 'Use positive finite scale values such as [1, 1, 1].',
          });
        }
      }
      if (node.rotation !== undefined && !isFiniteQuaternion(node.rotation)) {
        bag.addError('INVALID_PARAM', {
          priority: LINTER_RULES.INVALID_PARAM.priority,
          node_id: node.id,
          path: `nodes[${index}].rotation`,
          measured: { value: node.rotation },
          message: `Node "${node.id}" has a zero or non-finite rotation quaternion.`,
          fix_hint: 'Pass a non-zero finite [x, y, z, w] quaternion such as [0, 0, 0, 1].',
        });
      }
    }

    if (Array.isArray(node.relations) && node.relations.length > 0) {
      const decidedAxes = new Map();
      node.relations.forEach((relation, relationIndex) => {
        if (!relation || typeof relation !== 'object') {
          if (rules.invalidParam) {
            bag.addError('INVALID_PARAM', {
              priority: LINTER_RULES.INVALID_PARAM.priority,
              node_id: node.id,
              path: `nodes[${index}].relations[${relationIndex}]`,
              message: `Relation ${relationIndex} on "${node.id}" must be an object.`,
              fix_hint: 'Provide a valid relation object such as { "kind": "attach", "to": "base", "side": "+y" }.',
            });
          }
          return;
        }
        if (relation.kind !== 'level') {
          if (rules.unknownRef && (typeof relation.to !== 'string' || !nodesById.has(relation.to))) {
            bag.addError('UNKNOWN_REF', {
              priority: LINTER_RULES.UNKNOWN_REF.priority,
              node_id: node.id,
              path: `nodes[${index}].relations[${relationIndex}].to`,
              measured: { ref: relation.to ?? null },
              message: `Relation on "${node.id}" targets unknown node "${String(relation.to)}".`,
              fix_hint: `Point relation.to on "${node.id}" to an existing node ID or remove the relation.`,
            });
          }
          if (rules.cyclicConstraint && relation.to === node.id) {
            bag.addError('CYCLIC_CONSTRAINT', {
              priority: LINTER_RULES.CYCLIC_CONSTRAINT.priority,
              node_id: node.id,
              path: `nodes[${index}].relations[${relationIndex}].to`,
              measured: { cycle: [node.id, node.id] },
              message: `Node "${node.id}" relates to itself.`,
              fix_hint: `Point relation.to on "${node.id}" to another node or place it with translation.`,
            });
          }
        }
        if (rules.invalidParam) {
          for (const axis of axesOfV1Relation(relation)) {
            if (decidedAxes.has(axis)) {
              const axisName = ['x', 'y', 'z'][axis];
              bag.addError('INVALID_PARAM', {
                priority: LINTER_RULES.INVALID_PARAM.priority,
                node_id: node.id,
                path: `nodes[${index}].relations[${relationIndex}]`,
                measured: { axis: axisName, previous_index: decidedAxes.get(axis) },
                message: `Node "${node.id}" has multiple relations deciding the ${axisName} axis.`,
                fix_hint: `Keep only one relation deciding the ${axisName} axis on "${node.id}".`,
              });
            } else {
              decidedAxes.set(axis, relationIndex);
            }
          }
        }
      });
    }
  }

  if (rules.cyclicConstraint) {
    checkCycles(nodes, nodesById, bag);
  }
}

function checkCycles(nodes, nodesById, bag) {
  const childrenByParent = buildChildrenMap(nodes);
  const relatedIds = new Set(nodes.filter(node => Array.isArray(node?.relations) && node.relations.length > 0).map(node => node.id));
  const finished = new Set();
  const stack = [];
  const reportedCycles = new Set();

  function descendantsWithRelations(groupId) {
    const found = [];
    const visited = new Set([groupId]);
    const pending = [...(childrenByParent.get(groupId) ?? [])];
    while (pending.length > 0) {
      const current = pending.pop();
      if (!current || visited.has(current.id)) {
        continue;
      }
      visited.add(current.id);
      if (relatedIds.has(current.id)) {
        found.push(current.id);
      }
      const children = childrenByParent.get(current.id);
      if (children) {
        for (const child of children) {
          pending.push(child);
        }
      }
    }
    return found;
  }

  function recordCycle(cycle) {
    const key = [...cycle].sort().join('|');
    if (reportedCycles.has(key)) {
      return;
    }
    reportedCycles.add(key);
    bag.addError('CYCLIC_CONSTRAINT', {
      priority: LINTER_RULES.CYCLIC_CONSTRAINT.priority,
      node_id: cycle[0],
      measured: { cycle },
      message: `Dependency cycle detected: ${cycle.join(' -> ')}.`,
      fix_hint: `Break the loop by removing one parent or relation edge on "${cycle[0]}".`,
    });
  }

  function visit(nodeId) {
    if (finished.has(nodeId)) {
      return;
    }
    const existingIndex = stack.indexOf(nodeId);
    if (existingIndex !== -1) {
      recordCycle([...stack.slice(existingIndex), nodeId]);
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
    for (const relation of node.relations ?? []) {
      if (!relation || relation.kind === 'level' || typeof relation.to !== 'string' || !nodesById.has(relation.to)) {
        continue;
      }
      if (relation.to === nodeId) {
        continue;
      }
      const target = nodesById.get(relation.to);
      if (target && target.geometry === undefined && isDescendant(nodeId, target.id, nodesById)) {
        recordCycle([nodeId, target.id, nodeId]);
        continue;
      }
      visit(relation.to);
      if (target && target.geometry === undefined) {
        for (const descendantId of descendantsWithRelations(target.id)) {
          visit(descendantId);
        }
      }
    }
    stack.pop();
    finished.add(nodeId);
  }

  for (const node of nodes) {
    if (node?.id) {
      visit(node.id);
    }
  }
}

function particleSystemNodeIds(recipe) {
  const ids = new Set();
  for (const system of recipe?.particles?.systems ?? []) {
    if (system?.node) {
      ids.add(system.node);
    }
  }
  return ids;
}

function checkGeometryTopology(parts, recipe, bag, rules) {
  if (!Array.isArray(parts) || parts.length === 0) {
    return;
  }
  const particleNodes = particleSystemNodeIds(recipe);
  const geometryTypesByNode = new Map();
  const definitionTypes = new Map((recipe?.geometries ?? []).map(definition => [definition.id, definition.type]));
  for (const node of recipe?.nodes ?? []) {
    if (!node?.id) {
      continue;
    }
    if (recipe?.schemaVersion === 2 && node.geo?.type) {
      geometryTypesByNode.set(node.id, node.geo.type);
    } else if (node.geometry) {
      geometryTypesByNode.set(node.id, definitionTypes.get(node.geometry) ?? null);
    }
  }

  const lintedGeometries = new WeakMap();
  const checkedNodes = new Set();

  for (const part of parts) {
    if (!part) {
      continue;
    }
    const nodeId = part.name ?? 'part';
    if (checkedNodes.has(nodeId) || particleNodes.has(nodeId)) {
      continue;
    }
    checkedNodes.add(nodeId);
    const geometry = part.geometry;
    const positions = geometry?.positions;
    const indices = geometry?.indices;
    const triangleCount = indices ? Math.floor(indices.length / 3) : 0;

    if (!positions || positions.length === 0 || triangleCount === 0) {
      if (rules.emptyCsgResult) {
        bag.addError('EMPTY_CSG_RESULT', {
          priority: LINTER_RULES.EMPTY_CSG_RESULT.priority,
          node_id: nodeId,
          measured: { triangles: 0, vertices: positions ? positions.length / 3 : 0 },
          message: `Node "${nodeId}" produced an empty mesh with 0 triangles.`,
          fix_hint: `Adjust boolean cutter placement or geometry parameters on "${nodeId}" so non-empty geometry remains.`,
        });
      }
      continue;
    }

    if (!rules.nonManifold && !rules.invertedNormals && !rules.selfIntersection) {
      continue;
    }

    // Cache mesh lint results per immutable geometry buffer so instanced parts only lint once.
    let report = lintedGeometries.get(geometry);
    if (report === undefined) {
      try {
        const mesh = meshFromGeometry(geometry, { quads: false, tags: 'none' });
        report = lintMesh(mesh, {
          geometry: Boolean(rules.selfIntersection),
          topology: false,
        });
      } catch (error) {
        report = { conversionError: error.message };
      }
      lintedGeometries.set(geometry, report);
    }

    if (report.conversionError) {
      if (rules.emptyCsgResult && /collapses/i.test(report.conversionError)) {
        bag.addError('EMPTY_CSG_RESULT', {
          priority: LINTER_RULES.EMPTY_CSG_RESULT.priority,
          node_id: nodeId,
          measured: { triangles: triangleCount },
          message: `Node "${nodeId}" collapsed to zero area after vertex welding.`,
          fix_hint: `Check scale or boolean edits on "${nodeId}" so faces have non-zero area.`,
        });
      }
      continue;
    }

    const geometryType = geometryTypesByNode.get(nodeId);
    const nonManifoldEdges = report.problems.find(problem => problem.kind === 'non-manifold-edge');
    const degenerateFaces = report.problems.find(problem => problem.kind === 'degenerate-face');
    const inconsistentWinding = report.problems.find(problem => problem.kind === 'inconsistent-winding');
    const invertedParts = report.problems.find(problem => problem.kind === 'inverted-part');
    const selfIntersection = report.problems.find(problem => problem.kind === 'self-intersection');

    // Never flag valid open boundary surfaces (planes, grids, open shells) as NON_MANIFOLD.
    // Only true non-manifold edges (> 2 faces per edge) or degenerate faces on authored meshes trigger it.
    if (rules.nonManifold && nonManifoldEdges) {
      bag.addError('NON_MANIFOLD', {
        priority: LINTER_RULES.NON_MANIFOLD.priority,
        node_id: nodeId,
        measured: { non_manifold_edges: nonManifoldEdges.count },
        message: `Node "${nodeId}" has ${nonManifoldEdges.count} non-manifold edge(s) shared by more than two faces.`,
        fix_hint: `Remove duplicate or internal faces on "${nodeId}" or separate intersecting shells.`,
      });
    } else if (rules.nonManifold && degenerateFaces && geometryType === 'mesh' && degenerateFaces.count === triangleCount) {
      bag.addError('NON_MANIFOLD', {
        priority: LINTER_RULES.NON_MANIFOLD.priority,
        node_id: nodeId,
        measured: { degenerate_faces: degenerateFaces.count },
        message: `Node "${nodeId}" consists entirely of degenerate zero-area faces.`,
        fix_hint: `Rebuild or merge degenerate faces on "${nodeId}".`,
      });
    }

    if (rules.invertedNormals && (invertedParts || inconsistentWinding)) {
      const detail = invertedParts
        ? `${invertedParts.count} closed shell(s) with inward-facing normals`
        : `${inconsistentWinding.count} edge(s) with inconsistent face winding`;
      bag.addError('INVERTED_NORMALS', {
        priority: LINTER_RULES.INVERTED_NORMALS.priority,
        node_id: nodeId,
        measured: {
          inverted_parts: invertedParts?.count ?? 0,
          inconsistent_edges: inconsistentWinding?.count ?? 0,
        },
        message: `Node "${nodeId}" has ${detail}.`,
        fix_hint: `Run flip_normals on "${nodeId}" so exterior faces wind counterclockwise.`,
      });
    }

    if (rules.selfIntersection && selfIntersection) {
      bag.addError('SELF_INTERSECTION', {
        priority: LINTER_RULES.SELF_INTERSECTION.priority,
        node_id: nodeId,
        measured: { self_intersections: selfIntersection.count },
        message: `Node "${nodeId}" has ${selfIntersection.count} self-intersecting triangle pair(s).`,
        fix_hint: `Lower extrude, inset, or bevel distance on "${nodeId}" so faces do not fold through each other.`,
      });
    }
  }
}

function isV2RuleEnabled(code, rules) {
  switch (code) {
    case 'UNKNOWN_REF':
      return rules.unknownRef;
    case 'CYCLIC_CONSTRAINT':
      return rules.cyclicConstraint;
    case 'CONFLICTING_CONSTRAINTS':
      return rules.conflictingConstraints;
    case 'INVALID_PARAM':
      return rules.invalidParam;
    default:
      return true;
  }
}

/**
 * Run the Compiler gate over a scene recipe and optional built parts.
 * Returns a bounded `DiagnosticBag` result with `stage: "compiler"`.
 */
export function compileScene({ recipe = null, parts = [] } = {}, options = {}) {
  const resolved = resolveLinterOptions(options);
  const ignore = extractIgnoreMap(recipe, resolved.ignore);
  const bag = createDiagnosticBag({ maxFindings: resolved.maxFindings, ignore });
  let suppressedFromV2 = 0;
  if (recipe?.schemaVersion === 2) {
    const v2Result = compileSceneV2(recipe, { maxFindings: 1000, ignore });
    suppressedFromV2 = v2Result.counts?.suppressed ?? 0;
    for (const finding of v2Result.findings) {
      if (!isV2RuleEnabled(finding.code, resolved.rules)) {
        continue;
      }
      bag.add({
        ...finding,
        priority: LINTER_RULES[finding.code]?.priority ?? 0,
      });
    }
  } else if (recipe) {
    checkRecipeReferencesAndParams(recipe, bag, resolved.rules);
  }
  checkGeometryTopology(parts, recipe, bag, resolved.rules);
  const result = toFindingResult(bag, { stage: 'compiler', maxFindings: resolved.maxFindings });
  if (suppressedFromV2 > 0) {
    result.counts.suppressed += suppressedFromV2;
  }
  return result;
}
