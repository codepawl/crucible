import { localBounds, orientedSize } from '../../../src/oriented-size.js';
import { createSceneBvhCache } from '../../../src/scene-bvh-cache.js';
import { createDiagnosticBag } from '../../../src/diagnostic-bag.js';
import { toFindingResult } from '../../../src/finding-contract.js';
import { extractIgnoreMap, LINTER_RULES, resolveLinterOptions, roundMeters } from './rules.js';
import { checkPenetrations } from './penetration.js';
import { checkFloatingParts } from './floating.js';
import { checkUnstableCom } from './stability.js';

// Pure-CPU Geometry Linter (quantitative spatial, budget, and scale warnings).
// Shares one revision-keyed SceneBvhCache and single-source math kernels from src/.

const PLANAR_GEOMETRY_TYPES = new Set(['plane', 'grid', 'circle', 'terrain', 'line']);

function collectExemptNodeNames(recipe) {
  const floatingExempt = new Set();
  const penetrationExempt = new Set();
  if (!recipe) {
    return { floatingExempt, penetrationExempt };
  }

  const moving = new Set();
  for (const track of recipe.motion?.tracks ?? []) {
    if (track?.kind === 'node' && track.id) {
      moving.add(track.id);
    }
  }
  const particleNodes = new Set();
  for (const system of recipe.particles?.systems ?? []) {
    if (system?.node) {
      moving.add(system.node);
      particleNodes.add(system.node);
    }
    if (system?.emitter?.mesh) {
      moving.add(system.emitter.mesh);
    }
  }
  for (const ik of recipe.motion?.ik ?? []) {
    for (const key of ['root', 'middle', 'end', 'target', 'pole']) {
      if (typeof ik?.[key] === 'string') {
        moving.add(ik[key]);
      }
    }
    for (const bone of ik?.chain ?? []) {
      if (typeof bone === 'string') {
        moving.add(bone);
      }
    }
  }
  for (const armature of recipe.armatures ?? []) {
    if (armature?.id) {
      moving.add(armature.id);
    }
    for (const bone of armature?.bones ?? []) {
      if (bone?.id) {
        moving.add(bone.id);
      }
    }
  }
  for (const entry of [...(recipe.cloth?.sheets ?? []), ...(recipe.cloth?.colliders ?? [])]) {
    if (entry?.node) {
      moving.add(entry.node);
    }
  }
  for (const body of recipe.physics?.bodies ?? []) {
    if (body?.node) {
      moving.add(body.node);
    }
  }

  const geometryTypeById = new Map((recipe.geometries ?? []).map(geometry => [geometry.id, geometry.type]));
  const parentById = new Map((recipe.nodes ?? []).map(node => [node.id, node.parent ?? null]));

  const hasMovingAncestor = nodeId => {
    let current = parentById.get(nodeId) ?? null;
    const visited = new Set();
    while (current && !visited.has(current)) {
      if (moving.has(current)) {
        return true;
      }
      visited.add(current);
      current = parentById.get(current) ?? null;
    }
    return false;
  };

  for (const node of recipe.nodes ?? []) {
    if (!node?.id) {
      continue;
    }
    const geometryType = recipe.schemaVersion === 2
      ? (node.geo?.type ?? geometryTypeById.get(node.geometry))
      : geometryTypeById.get(node.geometry);
    if (geometryType === 'cloud' || node.billboard || node.decal || node.skin || node.armature || moving.has(node.id) || hasMovingAncestor(node.id)) {
      floatingExempt.add(node.id);
    }
    if (geometryType === 'cloud' || geometryType === 'terrain' || node.billboard || node.decal || particleNodes.has(node.id)) {
      penetrationExempt.add(node.id);
    }
  }
  return { floatingExempt, penetrationExempt };
}

function checkPolyBudget(parts, bag, options) {
  let totalTriangles = 0;
  const seenNodes = new Set();
  for (const part of parts) {
    if (!part?.geometry?.indices) {
      continue;
    }
    const triangles = Math.floor(part.geometry.indices.length / 3);
    totalTriangles += triangles;
    const nodeId = part.name ?? 'part';
    if (!seenNodes.has(nodeId) && triangles > options.maxNodeTriangles) {
      seenNodes.add(nodeId);
      bag.addWarning('POLY_BUDGET', {
        priority: LINTER_RULES.POLY_BUDGET.priority,
        node_id: nodeId,
        measured: { triangles, budget: options.maxNodeTriangles },
        message: `Node "${nodeId}" has ${triangles} triangles, exceeding the ${options.maxNodeTriangles} per-node budget.`,
        fix_hint: `Lower segments or subdivisions on "${nodeId}" to fit under ${options.maxNodeTriangles} triangles.`,
      });
    }
  }
  if (totalTriangles > options.maxSceneTriangles) {
    bag.addWarning('POLY_BUDGET', {
      priority: LINTER_RULES.POLY_BUDGET.priority + 1,
      node_id: 'scene',
      measured: { triangles: totalTriangles, budget: options.maxSceneTriangles },
      message: `Scene totals ${totalTriangles} triangles, exceeding the ${options.maxSceneTriangles} scene budget.`,
      fix_hint: `Reduce segment counts or instance detail so total triangles stay under ${options.maxSceneTriangles}.`,
    });
  }
}

function checkScaleAnomalies(parts, recipe, bag, options) {
  const geometryTypeById = new Map((recipe?.geometries ?? []).map(geometry => [geometry.id, geometry.type]));
  const geometryIdByNode = new Map((recipe?.nodes ?? []).map(node => [node.id, node.geometry]));
  const inlineGeometryTypeByNode = recipe?.schemaVersion === 2
    ? new Map((recipe?.nodes ?? []).filter(node => node?.id && node.geo?.type).map(node => [node.id, node.geo.type]))
    : null;
  const seenNodes = new Set();

  for (const part of parts) {
    if (!part?.geometry?.positions?.length || !part.matrix) {
      continue;
    }
    const nodeId = part.name ?? 'part';
    if (seenNodes.has(nodeId)) {
      continue;
    }
    seenNodes.add(nodeId);

    const local = localBounds(part.geometry.positions);
    const localExtents = [0, 1, 2].map(axis => local.max[axis] - local.min[axis]);
    const geometryType = inlineGeometryTypeByNode?.get(nodeId) ?? geometryTypeById.get(geometryIdByNode.get(nodeId));
    const isPlanar = PLANAR_GEOMETRY_TYPES.has(geometryType) || localExtents.some(extent => extent <= 1e-7);

    const size = orientedSize(part.geometry.positions, part.matrix);
    const maxExtent = Math.max(...size);
    const minExtent = Math.min(...size);
    const positiveExtents = size.filter(extent => extent > 1e-9);
    const minPositive = positiveExtents.length > 0 ? Math.min(...positiveExtents) : 0;

    if (maxExtent < options.minSolidExtentMeters) {
      bag.addWarning('SCALE_ANOMALY', {
        priority: LINTER_RULES.SCALE_ANOMALY.priority,
        node_id: nodeId,
        measured: { size_m: size.map(roundMeters), max_extent_m: roundMeters(maxExtent) },
        message: `Node "${nodeId}" is unusually tiny (max extent ${roundMeters(maxExtent)} m).`,
        fix_hint: `Check unit scale on "${nodeId}" (Crucible uses meters, not millimeters).`,
      });
      continue;
    }

    if (maxExtent > options.maxSolidExtentMeters && geometryType !== 'terrain') {
      bag.addWarning('SCALE_ANOMALY', {
        priority: LINTER_RULES.SCALE_ANOMALY.priority,
        node_id: nodeId,
        measured: { size_m: size.map(roundMeters), max_extent_m: roundMeters(maxExtent) },
        message: `Node "${nodeId}" is unusually huge (max extent ${roundMeters(maxExtent)} m).`,
        fix_hint: `Check unit scale on "${nodeId}" (Crucible uses meters).`,
      });
      continue;
    }

    // Legitimate thin slabs, walls, rugs, and tabletops pass; only collapsed 3D solids trigger aspect warnings.
    if (!isPlanar && minExtent < options.collapsedThicknessMeters && maxExtent > 0.1) {
      bag.addWarning('SCALE_ANOMALY', {
        priority: LINTER_RULES.SCALE_ANOMALY.priority,
        node_id: nodeId,
        measured: { size_m: size.map(roundMeters), min_extent_m: minExtent },
        message: `Solid node "${nodeId}" is collapsed nearly flat (${minExtent.toExponential(2)} m thick).`,
        fix_hint: `Give "${nodeId}" a positive thickness or use a plane/grid geometry if a flat surface is intended.`,
      });
      continue;
    }

    if (!isPlanar && minPositive > 0 && maxExtent / minPositive > options.collapsedAspectRatio) {
      bag.addWarning('SCALE_ANOMALY', {
        priority: LINTER_RULES.SCALE_ANOMALY.priority,
        node_id: nodeId,
        measured: { size_m: size.map(roundMeters), aspect_ratio: Math.round(maxExtent / minPositive) },
        message: `Solid node "${nodeId}" has an extreme aspect ratio (${Math.round(maxExtent / minPositive)}:1).`,
        fix_hint: `Verify non-uniform scale axes on "${nodeId}".`,
      });
    }
  }
}

function checkOutOfBounds({ parts, revision, bvhCache, bag, options }) {
  const boundsByKey = bvhCache.getPartBounds(revision, parts);
  const customBounds = options.sceneBounds ?? null;
  const maxCoordinate = options.maxWorldCoordinateMeters;
  const seenNodes = new Set();

  for (const entry of boundsByKey.values()) {
    if (seenNodes.has(entry.name)) {
      continue;
    }
    seenNodes.add(entry.name);
    if (customBounds) {
      let maxOverflow = 0;
      let overflowAxis = 'x';
      for (let axis = 0; axis < 3; axis++) {
        const lowOverflow = Math.max(0, customBounds.min[axis] - entry.min[axis]);
        const highOverflow = Math.max(0, entry.max[axis] - customBounds.max[axis]);
        const overflow = Math.max(lowOverflow, highOverflow);
        if (overflow > maxOverflow) {
          maxOverflow = overflow;
          overflowAxis = ['x', 'y', 'z'][axis];
        }
      }
      if (maxOverflow > 1e-4) {
        const rounded = roundMeters(maxOverflow);
        bag.addWarning('OUT_OF_BOUNDS', {
          priority: LINTER_RULES.OUT_OF_BOUNDS.priority + Math.min(3, rounded),
          node_id: entry.name,
          measured: { overflow_m: rounded, axis: overflowAxis },
          message: `Node "${entry.name}" extends ${rounded} m outside the scene bounds along ${overflowAxis}.`,
          fix_hint: `Move or resize "${entry.name}" inward by ${rounded} m along ${overflowAxis}.`,
        });
      }
      continue;
    }

    const farthest = Math.max(
      ...entry.min.map(Math.abs),
      ...entry.max.map(Math.abs),
    );
    if (farthest > maxCoordinate) {
      bag.addWarning('OUT_OF_BOUNDS', {
        priority: LINTER_RULES.OUT_OF_BOUNDS.priority,
        node_id: entry.name,
        measured: { max_coordinate_m: roundMeters(farthest), limit_m: maxCoordinate },
        message: `Node "${entry.name}" sits ${roundMeters(farthest)} m from the origin, past the ${maxCoordinate} m limit.`,
        fix_hint: `Move "${entry.name}" closer to the scene origin.`,
      });
    }
  }
}

/**
 * Run the Geometry Linter over a scene's built parts and optional recipe metadata.
 * Reuses `bvhCache` keyed by `revision` when provided.
 */
export function lintScene({ recipe = null, parts = [], revision = 0, bvhCache = null } = {}, options = {}) {
  const resolved = resolveLinterOptions(options);
  const ignore = extractIgnoreMap(recipe, resolved.ignore);
  const bag = createDiagnosticBag({ maxFindings: resolved.maxFindings, ignore });
  const cache = bvhCache ?? createSceneBvhCache();

  if (Array.isArray(parts) && parts.length > 0) {
    const { floatingExempt, penetrationExempt } = collectExemptNodeNames(recipe);
    if (resolved.rules.polyBudget) {
      checkPolyBudget(parts, bag, resolved);
    }
    if (resolved.rules.scaleAnomaly) {
      checkScaleAnomalies(parts, recipe, bag, resolved);
    }
    if (resolved.rules.outOfBounds) {
      checkOutOfBounds({ parts, revision, bvhCache: cache, bag, options: resolved });
    }
    if (resolved.rules.penetration) {
      checkPenetrations({ parts, revision, bvhCache: cache, skippedNames: penetrationExempt, ignore, bag, options: resolved });
    }
    if (resolved.rules.floating) {
      checkFloatingParts({ parts, revision, bvhCache: cache, floatingExemptNames: floatingExempt, bag, options: resolved, ground: recipe?.environment?.ground !== false });
    }
    if (resolved.rules.unstableCom) {
      checkUnstableCom({ parts, revision, bvhCache: cache, floatingExemptNames: floatingExempt, bag, options: resolved });
    }
  }

  return toFindingResult(bag, { stage: 'linter', maxFindings: resolved.maxFindings });
}
