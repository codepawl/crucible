import { invalidField } from './field-error.js';
import { registerSculptBaker } from './agent-operators.js';
import { AGENT_SCENE_DEFAULT_LIMITS } from './agent-scene-capabilities.js';
import { generateOperationGeometry } from './agent-scene-geometry.js';
import { normalizeBakeFrom } from './agent-texture-set.js';
import { bakeSculptToLowMesh, SCULPT_BAKE_LIMITS } from './mesh-sculpt-bake.js';

// The bake-sculpt-to-low scene operator (#4071 / #4198): runs bakeSculptToLowMesh on a high-poly sculpt node,
// adds the decimated & UV-unwrapped low geometry (or reuses an explicit lowGeometry), wires its material with
// bakeFrom (normal, ao, curvature by default, or custom maps such as orm), and places the low node at the same pose.

const DEFAULT_SCULPT_BAKE_MAPS = Object.freeze(['normal', 'ao', 'curvature']);
const DEFAULT_SCULPT_BAKE_BLEED = 4;
const MAX_ID_LENGTH = 48;
const IDENTIFIER_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,47}$/;
const UNSUPPORTED_MESH_BASES = new Set(['fragment', 'dented']);
const CONFLICTING_MATERIAL_FIELDS = new Set([
  'pattern', 'layers', 'textureSet', 'map', 'colorMap', 'normalMap', 'roughnessMap', 'metallicMap',
  'occlusionMap', 'heightMap', 'normalConvention', 'heightScale', 'heightFade', 'heightSteps',
  'uvScale', 'uvOffset', 'uvRotation', 'worldScale', 'bakeFrom',
]);

const lastSummaries = new Map();

function uniqueId(taken, wanted) {
  const base = wanted.slice(0, MAX_ID_LENGTH);
  if (!taken.has(base)) return base;
  const stem = wanted.slice(0, MAX_ID_LENGTH - 6);
  for (let suffix = 2; ; suffix += 1) {
    const candidate = `${stem}-${suffix}`;
    if (!taken.has(candidate)) return candidate;
  }
}

function checkedNode(recipe, nodeId) {
  if (typeof nodeId !== 'string' || nodeId.length === 0) {
    throw invalidField('bake-sculpt-to-low.node', nodeId, 'the ID of an existing mesh node in the scene', TypeError);
  }
  const node = (recipe.nodes ?? []).find(entry => entry.id === nodeId);
  if (!node || node.assetPart || typeof node.geometry !== 'string') {
    throw invalidField('bake-sculpt-to-low.node', nodeId, 'the ID of an existing mesh node in the scene');
  }
  return node;
}

function checkedLowNodeId(draft, highNodeId, requested) {
  const taken = new Set((draft.nodes ?? []).map(node => node.id));
  if (requested === undefined) return uniqueId(taken, `${highNodeId}-low`);
  if (typeof requested !== 'string' || !IDENTIFIER_PATTERN.test(requested)) {
    throw invalidField('bake-sculpt-to-low.lowNode', requested, 'an identifier of 1 to 48 letters, digits, ".", "_" or "-"', TypeError);
  }
  if (taken.has(requested)) {
    throw invalidField('bake-sculpt-to-low.lowNode', requested, `a free node ID; ${requested} already exists`);
  }
  return requested;
}

function checkedHideHigh(value) {
  if (value === undefined) return true;
  if (typeof value !== 'boolean') {
    throw invalidField('bake-sculpt-to-low.hideHigh', value, 'true or false', TypeError);
  }
  return value;
}

function asIndexedGeometry(geometry) {
  if (geometry.indices instanceof Uint32Array) return geometry;
  const count = Math.floor(geometry.positions.length / 3);
  const indices = new Uint32Array(count);
  for (let index = 0; index < count; index++) indices[index] = index;
  return { ...geometry, indices };
}

function checkedBakeOptions(fields, lowGeometry) {
  if (fields.lowGeometry !== undefined && fields.targetFaces !== undefined) {
    throw invalidField('bake-sculpt-to-low.targetFaces', fields.targetFaces, 'nothing when lowGeometry is given; pass one of them');
  }
  const options = {
    resolution: fields.resolution ?? SCULPT_BAKE_LIMITS.defaultResolution,
    bleed: fields.bleed ?? DEFAULT_SCULPT_BAKE_BLEED,
  };
  if (lowGeometry !== undefined) options.low = lowGeometry;
  if (fields.targetFaces !== undefined) options.targetFaces = fields.targetFaces;
  if (fields.cage !== undefined) options.cage = fields.cage;
  if (fields.rayDistance !== undefined) options.rayDistance = fields.rayDistance;
  if (fields.rays !== undefined) options.rays = fields.rays;
  if (fields.seed !== undefined) options.seed = fields.seed;
  return options;
}

function derivedLowGeometryDefinition(highDefinition, lowGeometryId, ratio) {
  const decimateStep = { op: 'decimate', ratio: Math.min(1, Math.max(1e-4, ratio)) };
  const unwrapStep = { op: 'uv_unwrap' };
  const triangulateStep = { op: 'triangulate', minVertices: 4 };
  if (highDefinition.type === 'mesh') {
    const copy = structuredClone(highDefinition);
    copy.id = lowGeometryId;
    const enabledStack = (copy.stack ?? []).filter(node => node.enabled !== false).map(node => {
      const { enabled: _enabled, ...rest } = node;
      return rest;
    });
    delete copy.stack;
    delete copy.lods;
    copy.edits = [...(copy.edits ?? []), ...enabledStack, triangulateStep, decimateStep, unwrapStep];
    return copy;
  }
  if (UNSUPPORTED_MESH_BASES.has(highDefinition.type)) {
    throw invalidField('bake-sculpt-to-low.node', highDefinition.id, `a mesh or primitive geometry, or pass lowGeometry explicitly (${highDefinition.type} cannot be decimated in place)`);
  }
  const { id: _id, ...base } = structuredClone(highDefinition);
  return {
    id: lowGeometryId,
    type: 'mesh',
    base,
    edits: [triangulateStep, decimateStep, unwrapStep],
  };
}

function ensuredUvLowGeometry(draft, lowGeometryId, lowGeometry) {
  if (lowGeometry.uvs) return lowGeometryId;
  const original = draft.geometries.find(entry => entry.id === lowGeometryId);
  const shared = (draft.nodes ?? []).some(node => node.geometry === lowGeometryId);
  const takenIds = new Set(draft.geometries.map(entry => entry.id));
  const targetId = shared ? uniqueId(takenIds, `${lowGeometryId}-uv`) : lowGeometryId;
  let updated;
  if (original.type === 'mesh') {
    updated = structuredClone(original);
    updated.id = targetId;
    updated.edits = [...(updated.edits ?? []), { op: 'uv_unwrap' }];
  } else {
    if (UNSUPPORTED_MESH_BASES.has(original.type)) {
      throw invalidField('bake-sculpt-to-low.lowGeometry', lowGeometryId, 'a low geometry with UVs, or a mesh/primitive geometry that can be unwrapped');
    }
    const { id: _id, ...base } = structuredClone(original);
    updated = { id: targetId, type: 'mesh', base, edits: [{ op: 'uv_unwrap' }] };
  }
  if (shared) draft.geometries.push(updated);
  else draft.geometries[draft.geometries.indexOf(original)] = updated;
  return targetId;
}

function buildLowMaterial(draft, sourceMaterialId, lowMaterialId, bakeFrom) {
  const source = (draft.materials ?? []).find(material => material.id === sourceMaterialId);
  const cloned = {};
  if (source) {
    for (const [key, value] of Object.entries(source)) {
      if (key === 'id' || CONFLICTING_MATERIAL_FIELDS.has(key)) continue;
      cloned[key] = structuredClone(value);
    }
  }
  cloned.id = lowMaterialId;
  cloned.tag = 'surface';
  cloned.bakeFrom = bakeFrom;
  return cloned;
}

function formatSummary(highNodeId, lowNodeId, report) {
  const missPercent = (report.missShare * 100).toFixed(1);
  const maxDist = Number(report.maxDistance.toPrecision(3));
  const flipped = report.flippedGreen ? ', flippedGreen' : '';
  return `baked sculpt ${highNodeId} to ${lowNodeId} (${report.faces.high} -> ${report.faces.low} tris, ${report.resolution}px, miss ${missPercent}%, maxDist ${maxDist}m${flipped})`;
}

export function reportBakeSculptToLow(working, fields, after) {
  working.geometries = structuredClone(after.geometries ?? []);
  working.materials = structuredClone(after.materials ?? []);
  working.nodes = structuredClone(after.nodes ?? []);
  const key = `${fields.node}:${fields.lowNode ?? ''}`;
  const remembered = lastSummaries.get(key);
  if (remembered) {
    lastSummaries.delete(key);
    return { summary: remembered };
  }
  const lowNode = fields.lowNode ?? `${fields.node}-low`;
  return { summary: `baked sculpt ${fields.node} to ${lowNode}` };
}

export function runBakeSculptToLow(recipe, fields, context = {}) {
  const draft = structuredClone(recipe);
  const limits = context.history?.limits ?? AGENT_SCENE_DEFAULT_LIMITS;
  const highNode = checkedNode(draft, fields.node);
  const hideHigh = checkedHideHigh(fields.hideHigh);
  const lowNodeId = checkedLowNodeId(draft, highNode.id, fields.lowNode);
  const highGeoDef = (draft.geometries ?? []).find(entry => entry.id === highNode.geometry);
  if (!highGeoDef) {
    throw invalidField('bake-sculpt-to-low.node', highNode.id, `a node whose geometry ${highNode.geometry} exists in recipe.geometries`);
  }
  const highGeometry = asIndexedGeometry(generateOperationGeometry(draft, highNode.geometry, limits));
  let explicitLowGeometry;
  if (fields.lowGeometry !== undefined) {
    if (typeof fields.lowGeometry !== 'string' || fields.lowGeometry.length === 0) {
      throw invalidField('bake-sculpt-to-low.lowGeometry', fields.lowGeometry, 'the ID of an existing geometry in recipe.geometries', TypeError);
    }
    if (fields.lowGeometry === highNode.geometry) {
      throw invalidField('bake-sculpt-to-low.lowGeometry', fields.lowGeometry, `a geometry different from the high geometry ${highNode.geometry}`);
    }
    if (!(draft.geometries ?? []).some(entry => entry.id === fields.lowGeometry)) {
      throw invalidField('bake-sculpt-to-low.lowGeometry', fields.lowGeometry, `one of ${(draft.geometries ?? []).map(entry => entry.id).join(', ')}`);
    }
    explicitLowGeometry = asIndexedGeometry(generateOperationGeometry(draft, fields.lowGeometry, limits));
  }

  const sculptOptions = checkedBakeOptions(fields, explicitLowGeometry);
  const maps = fields.maps ?? [...DEFAULT_SCULPT_BAKE_MAPS];
  const bakeFrom = normalizeBakeFrom({
    geometry: highNode.geometry,
    maps,
    resolution: sculptOptions.resolution,
    ...(sculptOptions.cage === undefined ? {} : { cage: sculptOptions.cage }),
    ...(sculptOptions.rayDistance === undefined ? {} : { rayDistance: sculptOptions.rayDistance }),
    bleed: sculptOptions.bleed,
    ...(sculptOptions.rays === undefined ? {} : { rays: sculptOptions.rays }),
    ...(sculptOptions.seed === undefined ? {} : { seed: sculptOptions.seed }),
  });

  const { report } = bakeSculptToLowMesh(highGeometry, sculptOptions);

  const takenGeometryIds = new Set((draft.geometries ?? []).map(entry => entry.id));
  let lowGeometryId;
  if (fields.lowGeometry === undefined) {
    lowGeometryId = uniqueId(takenGeometryIds, `${highNode.geometry}-low`);
    const targetFaces = fields.targetFaces ?? report.faces.low;
    const ratio = targetFaces / report.faces.high;
    draft.geometries.push(derivedLowGeometryDefinition(highGeoDef, lowGeometryId, ratio));
  } else {
    lowGeometryId = ensuredUvLowGeometry(draft, fields.lowGeometry, explicitLowGeometry);
  }

  const takenMaterialIds = new Set((draft.materials ?? []).map(entry => entry.id));
  const lowMaterialId = uniqueId(takenMaterialIds, `${lowNodeId}-baked`);
  draft.materials.push(buildLowMaterial(draft, highNode.material, lowMaterialId, bakeFrom));

  const lowNodeRecord = {
    id: lowNodeId,
    ...(highNode.parent !== undefined ? { parent: highNode.parent } : {}),
    geometry: lowGeometryId,
    material: lowMaterialId,
    ...(highNode.translation !== undefined ? { translation: [...highNode.translation] } : {}),
    ...(highNode.rotation !== undefined ? { rotation: [...highNode.rotation] } : {}),
    ...(highNode.scale !== undefined ? { scale: [...highNode.scale] } : {}),
    ...(highNode.castShadow !== undefined ? { castShadow: highNode.castShadow } : {}),
    ...(highNode.receiveShadow !== undefined ? { receiveShadow: highNode.receiveShadow } : {}),
    ...(highNode.collections !== undefined ? { collections: [...highNode.collections] } : {}),
  };
  const highPosition = draft.nodes.indexOf(highNode);
  if (hideHigh) highNode.visible = false;
  draft.nodes.splice(highPosition + 1, 0, lowNodeRecord);

  Object.assign(recipe, draft);
  const summary = formatSummary(highNode.id, lowNodeId, report);
  lastSummaries.set(`${fields.node}:${fields.lowNode ?? ''}`, summary);
  return {
    summary,
    sculptBake: {
      node: lowNodeId,
      geometry: lowGeometryId,
      material: lowMaterialId,
      highGeometry: highNode.geometry,
      report,
    },
  };
}

registerSculptBaker(runBakeSculptToLow, reportBakeSculptToLow);
