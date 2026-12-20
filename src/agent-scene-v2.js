import { mat4, quat } from 'gl-matrix';
import {
  compileGeoDescriptor,
  estimateGeoBounds,
  estimateGeoVertices,
  geoSignature,
  normalizeGeoDescriptor,
  normalizePlaceList,
  PASSTHROUGH_GEO_TYPES,
  solveSceneV2Constraints,
  v2ModulesNeeded,
  validateSceneV2,
  validateV2OperationFields,
} from '../packages/scene-v2/index.mjs';
import {
  box,
  circle,
  cone,
  cylinder,
  grid,
  icoSphere,
  sphere,
  torus,
} from './geometry.js';
import {
  capsule,
  plane,
  sizedBox,
  sizedCylinder,
} from './geometry-v2.js';
import { sweepCurve } from './curve-sweep.js';
import { meshBoolean } from './mesh-boolean.js';
import { meshFromGeometry } from './mesh-convert.js';
import { extractRender } from './mesh-render.js';
import { mergeRealizedInstances } from './mesh-instance-placement.js';
import { filletCurve, resampleCurve } from './curve-operations.js';
import { quaternionFromEuler } from './rotation-euler.js';
import { boundsForGeometry } from './node-bounds.js';
import { createSceneBvhCache } from './scene-bvh-cache.js';
import { TEXTURE_MAP_FIELDS } from './texture-set-fields.js';
import { agentSceneModule, agentSceneModuleLoaded } from './agent-scene-modules.js';
import { invalidField, rejectThreeObject, withFieldPrefix } from './field-error.js';

export { v2ModulesNeeded };

const DEGREE_TO_RADIAN = Math.PI / 180;
const DEFAULT_MATERIAL_ID = 'default';
const CURVE_FILLET_SEGMENTS = 8;
const SMOOTH_ANGLE_RADIANS = (30 * Math.PI) / 180;
const PASSTHROUGH_SET = new Set(PASSTHROUGH_GEO_TYPES);
const RENDER_FLAG_FIELDS = ['visible', 'castShadow', 'receiveShadow', 'holdout', 'shadowCatcher', 'shadowOnly'];
const ASSET_PLACEMENT_FLAG_FIELDS = ['castShadow', 'receiveShadow'];
const V2_NODE_ALLOWED_FIELDS = [
  'id', 'parent', 'geo', 'geometry', 'material',
  'translation', 'rotation', 'scale', 'pivot',
  'anchors', 'ports', 'place', 'relations', 'lint_ignore',
  'label', 'properties', 'collections',
  'asset', 'vegetation', 'clutter', 'grass',
  'decal', 'faceImages', 'depthLayer', 'billboard', 'blend', 'rayVisibility', 'skin', 'instances',
  ...RENDER_FLAG_FIELDS,
];
const V2_INTERNAL_NODE_ALLOWED_FIELDS = [...V2_NODE_ALLOWED_FIELDS, 'arrayMaterial', 'arrayInstance'];
const V2_TOP_LEVEL_ALLOWED_FIELDS = [
  'format', 'schemaVersion', 'geometries', 'materials', 'nodes',
  'armatures', 'camera', 'environment', 'effects', 'shadow', 'collections',
  'motion', 'physics', 'cloth', 'timeline', 'particles', 'bake',
  'postPasses', 'postPassesAntialias', 'pixelGrid', 'output',
];
const V2_PRIMITIVE_UV_TYPES = new Set(['box', 'cylinder', 'capsule', 'plane', 'cone']);

let fallbackBvhCache = null;

function getFallbackBvhCache() {
  fallbackBvhCache ??= createSceneBvhCache();
  return fallbackBvhCache;
}

export function hasV2Place(node) {
  if (!node || node.place === undefined || node.place === null) {
    return false;
  }
  return Array.isArray(node.place) ? node.place.length > 0 : true;
}

function hashSignatureHex(text) {
  let hashHigh = 0x811c9dc5;
  let hashLow = 0x9e3779b9;
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    hashHigh = Math.imul(hashHigh ^ code, 0x01000193) >>> 0;
    hashLow = Math.imul(hashLow ^ (code + index), 0x85ebca6b) >>> 0;
  }
  return `${hashHigh.toString(16).padStart(8, '0')}${hashLow.toString(16).padStart(8, '0')}`;
}

export function normalizeV2Rotation(rotation) {
  if (rotation === undefined) {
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
  const length = Math.hypot(rotation[0], rotation[1], rotation[2], rotation[3]);
  if (!(length > 0)) {
    throw invalidField('rotation', rotation, 'a nonzero [rx, ry, rz] Euler angle or [x, y, z, w] quaternion');
  }
  return [rotation[0] / length, rotation[1] / length, rotation[2] / length, rotation[3] / length];
}

function sameQuaternion(first, second) {
  const dotValue = first[0] * second[0] + first[1] * second[1] + first[2] * second[2] + first[3] * second[3];
  return Math.abs(dotValue) >= 1 - 1e-6;
}

function findingError(finding) {
  const detail = `${finding.code}: ${finding.message}${finding.fix_hint ? ` ${finding.fix_hint}` : ''}`;
  const error = new RangeError(detail);
  error.code = finding.code;
  if (finding.path) {
    error.fieldPath = finding.path;
  }
  return error;
}

function materialNeedsUvs(material) {
  if (!material || material.boxMapScale) {
    return false;
  }
  return material.map !== undefined
    || material.detailNormalMap !== undefined
    || material.pattern?.mapping === 'uv'
    || TEXTURE_MAP_FIELDS.some(field => material[field] !== undefined);
}

function buildSizedBoxUvs(definition, positions) {
  const width = definition.width ?? 1;
  const height = definition.height ?? 1;
  const depth = definition.depth ?? 1;
  const bevel = definition.bevel ?? 0;
  const subdivisions = definition.subdivisions ?? 6;
  const splitFlatFaces = definition.splitFlatFaces === true;
  const countFor = extent => (bevel === 0 ? (splitFlatFaces ? subdivisions + 1 : 2) : (extent / 2 - bevel > 0 ? 2 * subdivisions + 2 : 2 * subdivisions + 1));
  const counts = [countFor(width), countFor(height), countFor(depth)];
  const expected = 2 * (counts[1] * counts[2] + counts[2] * counts[0] + counts[0] * counts[1]);
  const vertexCount = positions.length / 3;
  if (vertexCount !== expected) {
    throw new Error(`Cannot compute UVs for v2 box: got ${vertexCount} vertices, expected ${expected}.`);
  }
  const uvs = new Float32Array(vertexCount * 2);
  let first = 0;
  for (let face = 0; face < 6; face++) {
    const axis = Math.floor(face / 2);
    const sign = face % 2 === 0 ? -1 : 1;
    const faceVertices = counts[(axis + 1) % 3] * counts[(axis + 2) % 3];
    for (let vertex = first; vertex < first + faceVertices; vertex++) {
      const normX = positions[vertex * 3] / width;
      const normY = positions[vertex * 3 + 1] / height;
      const normZ = positions[vertex * 3 + 2] / depth;
      const [u, v] = axis === 0
        ? [0.5 - sign * normZ, 0.5 - normY]
        : axis === 1
          ? [0.5 + normX, 0.5 + sign * normZ]
          : [0.5 + sign * normX, 0.5 - normY];
      uvs[vertex * 2] = u;
      uvs[vertex * 2 + 1] = v;
    }
    first += faceVertices;
  }
  return uvs;
}

function buildSizedCylinderUvs(definition, positions) {
  const radius = definition.radius ?? 0.5;
  const height = definition.height ?? 1;
  const segments = definition.segments ?? 64;
  const bevel = definition.bevel ?? 0;
  const bevelSegments = definition.bevelSegments ?? 6;
  const capRadius = radius - bevel;
  const hasCaps = bevel === 0 || Math.fround(capRadius) > 0;
  const hasMiddleWall = bevel > 0 && Math.fround(height / 2 - bevel) > 0;
  const wallRingCount = bevel === 0 ? 2 : (hasMiddleWall ? 2 * bevelSegments + 2 : 2 * bevelSegments + 1);
  const wallVertices = (segments + 1) * wallRingCount;
  const capVertices = hasCaps ? segments + 2 : 0;
  const expected = wallVertices + 2 * capVertices;
  const vertexCount = positions.length / 3;
  if (vertexCount !== expected) {
    throw new Error(`Cannot compute UVs for v2 cylinder: got ${vertexCount} vertices, expected ${expected}.`);
  }
  const uvs = new Float32Array(vertexCount * 2);
  const columns = segments + 1;
  for (let vertex = 0; vertex < wallVertices; vertex++) {
    const column = vertex % columns;
    uvs[vertex * 2] = 1 - column / segments;
    uvs[vertex * 2 + 1] = 0.5 - positions[vertex * 3 + 1] / height;
  }
  if (hasCaps) {
    for (let cap = 0; cap < 2; cap++) {
      const centerVertex = wallVertices + cap * capVertices;
      const sign = Math.sign(positions[centerVertex * 3 + 1]);
      const ringRadius = Math.hypot(positions[(centerVertex + 1) * 3], positions[(centerVertex + 1) * 3 + 2]) || 1;
      uvs[centerVertex * 2] = 0.5;
      uvs[centerVertex * 2 + 1] = 0.5;
      for (let ring = 1; ring <= segments + 1; ring++) {
        const vertex = centerVertex + ring;
        uvs[vertex * 2] = 0.5 + positions[vertex * 3] / (2 * ringRadius);
        uvs[vertex * 2 + 1] = 0.5 + sign * positions[vertex * 3 + 2] / (2 * ringRadius);
      }
    }
  }
  return uvs;
}

function buildConeUvs(definition, positions) {
  const height = definition.height ?? 1;
  const radiusTop = definition.radiusTop ?? 0;
  const radiusBottom = definition.radiusBottom ?? 0.5;
  const segments = definition.segments ?? 64;
  const wallVertices = (segments + 1) * 2;
  const capVertices = segments + 2;
  const caps = [radiusTop, radiusBottom].filter(radius => radius !== 0).length;
  const vertexCount = positions.length / 3;
  if (vertexCount !== wallVertices + caps * capVertices) {
    throw new Error(`Cannot compute UVs for v2 cone: got ${vertexCount} vertices.`);
  }
  const uvs = new Float32Array(vertexCount * 2);
  const columns = segments + 1;
  for (let vertex = 0; vertex < wallVertices; vertex++) {
    const column = vertex % columns;
    uvs[vertex * 2] = 1 - column / segments;
    uvs[vertex * 2 + 1] = 0.5 - positions[vertex * 3 + 1] / height;
  }
  for (let cap = 0; cap < caps; cap++) {
    const centerVertex = wallVertices + cap * capVertices;
    const sign = Math.sign(positions[centerVertex * 3 + 1]);
    const ringRadius = Math.hypot(positions[(centerVertex + 1) * 3], positions[(centerVertex + 1) * 3 + 2]) || 1;
    uvs[centerVertex * 2] = 0.5;
    uvs[centerVertex * 2 + 1] = 0.5;
    for (let ring = 1; ring <= segments + 1; ring++) {
      const vertex = centerVertex + ring;
      uvs[vertex * 2] = 0.5 + positions[vertex * 3] / (2 * ringRadius);
      uvs[vertex * 2 + 1] = 0.5 + sign * positions[vertex * 3 + 2] / (2 * ringRadius);
    }
  }
  return uvs;
}

/** Return UV writers for textured or UV-patterned v2 box/cylinder/capsule/plane/cone geometries. */
export function v2PrimitiveUvWriters(recipe) {
  const materialsById = new Map(recipe.materials.map(material => [material.id, material]));
  const texturedGeometryIds = new Set();
  for (const node of recipe.nodes) {
    if (node.geometry === undefined) {
      continue;
    }
    const material = materialsById.get(node.material);
    if (materialNeedsUvs(material)) {
      texturedGeometryIds.add(node.geometry);
    }
  }
  const writers = new Map();
  for (const definition of recipe.geometries) {
    if (!texturedGeometryIds.has(definition.id) || !V2_PRIMITIVE_UV_TYPES.has(definition.type)) {
      continue;
    }
    if (definition.type === 'box') {
      writers.set(definition.id, geometry => ({ ...geometry, uvs: buildSizedBoxUvs(definition, geometry.positions) }));
    } else if (definition.type === 'cylinder') {
      writers.set(definition.id, geometry => ({ ...geometry, uvs: buildSizedCylinderUvs(definition, geometry.positions) }));
    } else if (definition.type === 'cone') {
      writers.set(definition.id, geometry => ({ ...geometry, uvs: buildConeUvs(definition, geometry.positions) }));
    } else {
      // `capsule` and `plane` already generate continuous [0..1] UVs in `src/geometry.js`.
      writers.set(definition.id, geometry => (geometry.uvs ? geometry : { ...geometry }));
    }
  }
  return writers.size > 0 ? writers : false;
}

function transformMeshData(mesh, transform) {
  if (!transform) {
    return mesh;
  }
  const translation = transform.translation ?? [0, 0, 0];
  const scale = transform.scale ?? [1, 1, 1];
  const rotation = normalizeV2Rotation(transform.rotation);
  const [qx, qy, qz, qw] = rotation;
  const positions = new Float32Array(mesh.positions.length);
  for (let offset = 0; offset < positions.length; offset += 3) {
    const pointX = mesh.positions[offset] * scale[0];
    const pointY = mesh.positions[offset + 1] * scale[1];
    const pointZ = mesh.positions[offset + 2] * scale[2];
    const crossX = qy * pointZ - qz * pointY;
    const crossY = qz * pointX - qx * pointZ;
    const crossZ = qx * pointY - qy * pointX;
    positions[offset] = pointX + 2 * (qw * crossX + qy * crossZ - qz * crossY) + translation[0];
    positions[offset + 1] = pointY + 2 * (qw * crossY + qz * crossX - qx * crossZ) + translation[1];
    positions[offset + 2] = pointZ + 2 * (qw * crossZ + qx * crossY - qy * crossX) + translation[2];
  }
  return { ...mesh, positions };
}

function computeArrayPlacements(spec, itemBounds) {
  if (spec.grid) {
    const [countX, countY, countZ] = spec.grid.counts;
    const [stepX, stepY, stepZ] = spec.grid.spacing;
    const placements = [];
    for (let z = 0; z < countZ; z++) {
      for (let y = 0; y < countY; y++) {
        for (let x = 0; x < countX; x++) {
          placements.push({
            translation: [x * stepX, y * stepY, z * stepZ],
            rotation: [0, 0, 0, 1],
            scale: [1, 1, 1],
          });
        }
      }
    }
    return placements;
  }
  if (spec.curve) {
    const closed = spec.curve.closed === true;
    const path = spec.curve.fillet === undefined
      ? spec.curve.points
      : filletCurve(spec.curve.points, spec.curve.fillet, CURVE_FILLET_SEGMENTS, closed);
    const samples = resampleCurve(path, spec.curve.count, closed);
    return samples.map(({ point, direction }) => {
      const rotation = quat.rotationTo(quat.create(), [0, 1, 0], direction);
      return {
        translation: [point[0], point[1], point[2]],
        rotation: [rotation[0], rotation[1], rotation[2], rotation[3]],
        scale: [1, 1, 1],
      };
    });
  }
  const count = spec.count ?? 1;
  const extent = [
    itemBounds.max[0] - itemBounds.min[0],
    itemBounds.max[1] - itemBounds.min[1],
    itemBounds.max[2] - itemBounds.min[2],
  ];
  const step = spec.offset
    ? (spec.relativeOffset
        ? [0, 1, 2].map(axis => spec.offset[axis] + spec.relativeOffset[axis] * extent[axis])
        : [...spec.offset])
    : (spec.relativeOffset
        ? [0, 1, 2].map(axis => spec.relativeOffset[axis] * extent[axis])
        : [extent[0], 0, 0]);
  const placements = [];
  for (let index = 0; index < count; index++) {
    placements.push({
      translation: [step[0] * index, step[1] * index, step[2] * index],
      rotation: [0, 0, 0, 1],
      scale: [1, 1, 1],
    });
  }
  return placements;
}

function createV2RuntimeBuilders(maxVertices, scope, helpers) {
  return {
    box,
    sizedBox,
    cylinder,
    sizedCylinder,
    sphere,
    capsule,
    plane,
    grid,
    cone,
    icoSphere,
    torus,
    circle,
    line: (from, to, options) => agentSceneModule('modeling').curve([from, to], {
      radius: options.radius,
      radialSegments: options.radialSegments,
      resolution: 1,
      maxVertices: options.maxVertices ?? maxVertices,
    }),
    sweep: options => {
      const { warnings: _ignoredWarnings, ...geometry } = sweepCurve(options.points, options);
      return geometry;
    },
    csg: ({ operation, base, cutter, cutterTransform, name }) => {
      agentSceneModule('mesh');
      const baseMesh = meshFromGeometry(base);
      const cutterMesh = transformMeshData(meshFromGeometry(cutter), cutterTransform);
      const options = name ? { cutTag: `${name}.cut` } : {};
      const { mesh } = meshBoolean(baseMesh, cutterMesh, operation, options);
      const { geometry } = extractRender(mesh, { sharpAngle: SMOOTH_ANGLE_RADIANS });
      agentSceneModule('mesh').registerEditedMesh?.(geometry, mesh, []);
      return geometry;
    },
    array: ({ itemGeometry, maxVertices: arrayMaxVertices, ...spec }) => {
      const itemBounds = boundsForGeometry(itemGeometry, mat4.create());
      const placements = computeArrayPlacements(spec, itemBounds);
      const entries = placements.map(placement => ({ geometry: itemGeometry, ...placement }));
      let merged = mergeRealizedInstances(entries, arrayMaxVertices ?? maxVertices);
      if (spec.merge > 0) {
        const weldedMesh = meshFromGeometry(merged, { weld: spec.merge });
        merged = extractRender(weldedMesh, { sharpAngle: SMOOTH_ANGLE_RADIANS }).geometry;
      }
      return merged;
    },
    passthrough: (normalized, options) => helpers.generateGeometry(
      helpers.normalizeGeometryDefinition({ id: normalized.id ?? 'inline', ...normalized }),
      options?.maxVertices ?? maxVertices,
      scope,
    ),
  };
}

export function v2GeometryEstimate(definition, scope, helpers) {
  if (PASSTHROUGH_SET.has(definition.type)) {
    return helpers.geometryEstimate(definition, scope);
  }
  return estimateGeoVertices(definition, { allowId: true, maxVertices: 1_000_000 });
}

export function v2GeometrySignature(definition, definitions, heightSources, helpers) {
  // Placement expands a decoded GLB after validation. Its internal asset record is never an authored geo descriptor.
  if (definition.type === 'asset' || PASSTHROUGH_SET.has(definition.type)) {
    return helpers.geometrySignature(definition, definitions, heightSources);
  }
  return geoSignature(definition, { allowId: true });
}

export function v2GenerateGeometry(definition, maxVertices, scope, helpers) {
  if (PASSTHROUGH_SET.has(definition.type)) {
    return helpers.generateGeometry(definition, maxVertices, scope);
  }
  const builders = createV2RuntimeBuilders(maxVertices, scope, helpers);
  return compileGeoDescriptor(definition, builders, { allowId: true, maxVertices });
}

function normalizeV2NodeFields(value, helpers) {
  helpers.knownKeys(value, V2_INTERNAL_NODE_ALLOWED_FIELDS, 'node');
  const result = {
    ...value,
    parent: value.parent ?? null,
    translation: helpers.vector(helpers.defaultValue(value.translation, [0, 0, 0]), 3, 'translation'),
    rotation: normalizeV2Rotation(value.rotation),
    scale: helpers.vector(helpers.defaultValue(value.scale, [1, 1, 1]), 3, 'scale'),
  };
  if (value.pivot !== undefined) {
    result.pivot = helpers.vector(value.pivot, 3, 'pivot');
  }
  if (result.parent !== null) {
    helpers.identifier(result.parent, 'parent');
  }
  if (result.label !== undefined && (typeof result.label !== 'string' || result.label.length > 256)) {
    throw invalidField('label', result.label, 'a string of at most 256 characters, such as "left wall"', TypeError);
  }
  if (value.properties !== undefined) {
    result.properties = helpers.normalizeNodeProperties(value.properties, helpers.normalizeLockedAxes);
  }
  if (result.properties === undefined) {
    delete result.properties;
  }
  if (value.collections !== undefined) {
    agentSceneModule('collections').applyNodeCollections(result, value.collections);
  }
  if (result.scale.some(component => component <= 0 || Math.fround(component) <= 0)) {
    throw invalidField('scale', result.scale, 'three positive numbers, such as [1, 1, 1]');
  }
  const hasMeshSource = result.geometry !== undefined || result.geo !== undefined;
  if (result.geometry !== undefined) {
    helpers.identifier(result.geometry);
    helpers.identifier(result.material);
  }
  if (value.asset !== undefined) {
    if (hasMeshSource || value.skin !== undefined) {
      throw invalidField('asset', value.geometry ?? value.geo ?? value.skin, 'an asset node without geometry, geo, material and skin', TypeError);
    }
    result.asset = agentSceneModule('assets').normalizeAssetPlacement(value.asset);
  }
  if (value.vegetation !== undefined) result.vegetation = agentSceneModule('vegetation').normalizeVegetation(value.vegetation, value);
  if (value.clutter !== undefined) result.clutter = agentSceneModule('clutter').normalizeClutter(value.clutter, value);
  if (value.grass !== undefined) result.grass = agentSceneModule('grass').normalizeGrass(value.grass, value);
  helpers.optionalBoolean(value.decal, 'decal');
  if (value.billboard !== undefined) {
    if (!hasMeshSource) {
      throw invalidField('billboard', value.billboard, 'a field on a mesh node; remove it from group nodes', TypeError);
    }
    result.billboard = agentSceneModule('textBillboard').normalizeBillboard(value.billboard);
    if (value.castShadow === undefined && value.shadowOnly !== true) {
      result.castShadow = false;
    }
  }
  if (value.depthLayer !== undefined) {
    helpers.integer(value.depthLayer, 0, 63, 'depthLayer');
  }
  for (const flag of RENDER_FLAG_FIELDS) {
    helpers.optionalBoolean(value[flag], flag);
    const placesAsset = value.asset !== undefined && ASSET_PLACEMENT_FLAG_FIELDS.includes(flag);
    if (flag !== 'visible' && value[flag] !== undefined && !hasMeshSource && !placesAsset) {
      throw invalidField(flag, value[flag], 'a flag on a mesh node; remove it from group nodes', TypeError);
    }
  }
  if (value.rayVisibility !== undefined) {
    if (!hasMeshSource) {
      throw invalidField('rayVisibility', value.rayVisibility, 'a field on a mesh node; remove it from group nodes', TypeError);
    }
    const rayVisibility = helpers.normalizeRayVisibility(value.rayVisibility);
    if (rayVisibility === undefined) delete result.rayVisibility;
    else result.rayVisibility = rayVisibility;
    if (rayVisibility?.shadow === false && value.shadowOnly === true) {
      throw invalidField('rayVisibility', value.rayVisibility, 'shadow rays on when shadowOnly is true', TypeError);
    }
  }
  if (value.holdout === true && value.shadowCatcher === true) {
    throw invalidField('shadowCatcher', value.shadowCatcher, 'false when holdout is true', TypeError);
  }
  if (value.shadowOnly === true && (value.castShadow === false || value.holdout === true || value.shadowCatcher === true)) {
    throw invalidField('shadowOnly', value.shadowOnly, 'false with castShadow false, holdout or shadowCatcher', TypeError);
  }
  if (value.skin !== undefined) {
    if (!hasMeshSource) {
      throw invalidField('skin', value.skin, 'a skin on a mesh node; remove skin from group nodes', TypeError);
    }
    helpers.knownKeys(value.skin, ['armature', 'maxInfluences', 'maxDistance'], 'skin');
    helpers.identifier(value.skin.armature);
    if (value.skin.maxInfluences !== undefined) {
      helpers.integer(value.skin.maxInfluences, 1, 4, 'skin maxInfluences');
    }
    if (value.skin.maxDistance !== undefined && !(Number.isFinite(value.skin.maxDistance) && value.skin.maxDistance > 0)) {
      throw invalidField('skin.maxDistance', value.skin.maxDistance, 'a positive number of metres, such as 0.5');
    }
  }
  return result;
}

function resolveInlineGeometriesAndArrays(recipe, limits, helpers) {
  const materialsById = new Map(recipe.materials.map(material => [material.id, material]));
  const existingIds = new Set(recipe.geometries.map(geometry => geometry.id));
  const idBySignatureKey = new Map();
  for (const geometry of recipe.geometries) {
    const key = PASSTHROUGH_SET.has(geometry.type)
      ? JSON.stringify(geometry)
      : geoSignature(geometry, { allowId: true });
    if (!idBySignatureKey.has(key)) {
      idBySignatureKey.set(key, geometry.id);
    }
  }

  function internGeo(geoDescriptor, materialId, path) {
    const normalized = PASSTHROUGH_SET.has(geoDescriptor.type)
      ? helpers.normalizeGeometryDefinition({ id: 'inline', ...geoDescriptor })
      : normalizeGeoDescriptor(geoDescriptor, { path, allowId: false });
    const { id: _unusedId, ...withoutId } = normalized;
    const baseKey = PASSTHROUGH_SET.has(withoutId.type)
      ? JSON.stringify(withoutId)
      : geoSignature(withoutId, { allowId: false });
    const needsUvs = materialNeedsUvs(materialsById.get(materialId));
    const fullKey = `${baseKey}${needsUvs ? '|uvs' : ''}`;
    let syntheticId = idBySignatureKey.get(fullKey);
    if (!syntheticId) {
      let candidateId = `__geo_${hashSignatureHex(fullKey)}`;
      let suffix = 1;
      while (existingIds.has(candidateId)) {
        candidateId = `__geo_${hashSignatureHex(fullKey)}_${suffix++}`;
      }
      syntheticId = candidateId;
      existingIds.add(syntheticId);
      idBySignatureKey.set(fullKey, syntheticId);
      recipe.geometries.push({ id: syntheticId, ...withoutId });
    }
    return syntheticId;
  }

  const expandedNodes = [];
  for (let index = 0; index < recipe.nodes.length; index++) {
    const node = recipe.nodes[index];
    if (node.geo === undefined) {
      expandedNodes.push(node);
      continue;
    }
    const materialId = node.material ?? DEFAULT_MATERIAL_ID;
    if (node.geo.type === 'array' && node.geo.realize === false) {
      const normalizedArray = normalizeGeoDescriptor(node.geo, { path: `nodes[${index}].geo`, allowId: false });
      const itemGeoId = internGeo(normalizedArray.item, materialId, `nodes[${index}].geo.item`);
      const itemBounds = estimateGeoBounds(normalizedArray.item);
      const placements = computeArrayPlacements(normalizedArray, itemBounds);
      const groupNode = {
        ...node,
        arrayMaterial: materialId,
      };
      delete groupNode.geometry;
      delete groupNode.material;
      expandedNodes.push(groupNode);
      for (let slot = 0; slot < placements.length; slot++) {
        const placement = placements[slot];
        const child = {
          id: `${node.id}.__inst.${slot}`,
          parent: node.id,
          geometry: itemGeoId,
          material: materialId,
          translation: placement.translation,
          rotation: placement.rotation,
          scale: placement.scale,
          arrayInstance: node.id,
        };
        for (const flag of RENDER_FLAG_FIELDS) {
          if (node[flag] !== undefined) {
            child[flag] = node[flag];
          }
        }
        expandedNodes.push(child);
      }
    } else {
      const syntheticId = internGeo(node.geo, materialId, `nodes[${index}].geo`);
      expandedNodes.push({
        ...node,
        geometry: syntheticId,
        material: materialId,
      });
    }
  }

  if (recipe.geometries.length > limits.maxGeometries) {
    throw invalidField(
      'geometries',
      `${recipe.geometries.length} geometries`,
      `at most ${limits.maxGeometries} geometries including deduplicated inline node.geo entries`,
    );
  }
  if (expandedNodes.length > limits.maxNodes) {
    throw invalidField(
      'nodes',
      `${expandedNodes.length} nodes`,
      `at most ${limits.maxNodes} nodes after unrealized array expansion`,
    );
  }
  recipe.nodes = expandedNodes;
}

export function initV2Poses(recipe) {
  const poses = new Map();
  for (const node of Array.isArray(recipe?.nodes) ? recipe.nodes : []) {
    if (!node || typeof node.id !== 'string' || node.arrayInstance || node.assetPart || node.armature) {
      continue;
    }
    poses.set(node.id, {
      translation: Array.isArray(node.translation) ? [...node.translation] : [0, 0, 0],
      rotation: Array.isArray(node.rotation) ? [...node.rotation] : undefined,
    });
  }
  return poses;
}

export function cloneV2Poses(poses) {
  if (!poses) {
    return null;
  }
  const copy = new Map();
  for (const [id, pose] of poses) {
    copy.set(id, {
      translation: [...pose.translation],
      rotation: pose.rotation ? [...pose.rotation] : undefined,
    });
  }
  return copy;
}

// Older recipes carried a playable-game section. The game export is gone, so say that instead of listing every allowed field.
function rejectRemovedGameField(recipe) {
  const isRecord = recipe && typeof recipe === 'object' && !Array.isArray(recipe);
  if (!isRecord || !('game' in recipe)) return;
  throw new TypeError('recipe.game was removed with the playable game export: delete the game field. Crucible renders stills and video through Glaze.');
}

export function normalizeV2Recipe(input, limits, helpers, { alreadyCopied = false } = {}) {
  let recipe = alreadyCopied ? input : helpers.copiedJson(input, limits.maxRecipeBytes);
  rejectRemovedGameField(recipe);
  helpers.knownKeys(recipe, V2_TOP_LEVEL_ALLOWED_FIELDS, 'recipe');
  if (recipe.format !== 'crucible.scene' || recipe.schemaVersion !== 2) {
    throw invalidField(
      recipe.format !== 'crucible.scene' ? 'format' : 'schemaVersion',
      recipe.format !== 'crucible.scene' ? recipe.format : recipe.schemaVersion,
      recipe.format !== 'crucible.scene' ? '"crucible.scene"' : '2',
    );
  }

  recipe.geometries ??= [];
  recipe.materials ??= [];
  recipe.nodes ??= [];

  if (helpers.hasFaceImages(recipe.nodes)) {
    recipe.nodes = agentSceneModule('assets').expandFaceImages(recipe, limits);
  }
  if (Array.isArray(recipe.geometries)) {
    recipe.geometries = recipe.geometries.filter(geometry => geometry?.type !== 'asset');
  }
  if (Array.isArray(recipe.materials)) {
    recipe.materials = recipe.materials.filter(material => !material?.assetSource);
  }
  if (Array.isArray(recipe.nodes)) {
    recipe.nodes = recipe.nodes.filter(node => !node?.assetPart && !node?.arrayInstance);
  }

  const validation = validateSceneV2(recipe, { maxFindings: 50 });
  if (!validation.ok && validation.findings.length > 0) {
    throw findingError(validation.findings[0]);
  }

  recipe.geometries = helpers.resources(recipe.geometries, limits.maxGeometries, 'geometries', (entry) => {
    if (PASSTHROUGH_SET.has(entry.type)) {
      return helpers.normalizeGeometryDefinition(entry);
    }
    return normalizeGeoDescriptor(entry, { allowId: true, maxVertices: Math.min(limits.maxVertices, 1_000_000) });
  });

  const definitionsById = new Map(recipe.geometries.map(definition => [definition.id, definition]));
  recipe.geometries.forEach((definition, index) => {
    if (definition.type === 'mesh') {
      withFieldPrefix(`geometries[${index}]`, () => helpers.checkedCutterDependencies(definition, definitionsById));
    }
  });

  // Assign default material for v2 mesh nodes (either `geometry` or inline `geo`) before validating materials.
  const unpainted = recipe.nodes.filter(node => (node?.geometry !== undefined || node?.geo !== undefined) && node.material === undefined);
  if (unpainted.length > 0) {
    for (const node of unpainted) {
      node.material = DEFAULT_MATERIAL_ID;
    }
    if (!recipe.materials.some(material => material?.id === DEFAULT_MATERIAL_ID)) {
      recipe.materials = [...recipe.materials, { id: DEFAULT_MATERIAL_ID }];
    }
  }
  recipe.materials = helpers.resources(recipe.materials, limits.maxMaterials, 'materials', helpers.materialFrom);
  helpers.checkMaterialPatterns(recipe.materials);

  resolveInlineGeometriesAndArrays(recipe, limits, helpers);

  const allDefinitionsById = new Map(recipe.geometries.map(definition => [definition.id, definition]));
  if (recipe.geometries.some(definition => definition.type === 'mesh')) {
    agentSceneModule('mesh').checkRecipeMaterialSlots(recipe);
    recipe.geometries.forEach((definition, index) => {
      if (definition.type === 'mesh') {
        withFieldPrefix(`geometries[${index}]`, () => {
          helpers.checkedCutterDependencies(definition, allDefinitionsById);
          agentSceneModule('mesh').checkDisplaceMaterials(definition, helpers.heightSourcesOf(recipe).materials);
        });
      }
    });
  }

  recipe.nodes = helpers.withoutArmatureNodes(recipe.nodes);
  if (helpers.hasInstancedNodes(recipe.nodes)) {
    recipe.nodes = agentSceneModule('mesh').expandInstancedNodes(recipe.nodes, {
      maxNodes: limits.maxNodes,
      resolveSurface: id => {
        const definition = recipe.geometries.find(geometry => geometry.id === id);
        if (!definition) {
          throw invalidField('instances.surface', id, `the ID of a geometry in geometries, such as ${recipe.geometries[0]?.id ?? 'ground'}`);
        }
        return v2GenerateGeometry(definition, Math.min(limits.maxVertices, 1_000_000), { definitions: allDefinitionsById, chain: [], heightSources: helpers.heightSourcesOf(recipe) }, helpers);
      },
    }, recipe.geometries);
  }

  const nodeHelpers = {
    ...helpers,
    normalizeLockedAxes: value => agentSceneModule('locks').normalizeLockedAxes(value),
  };
  recipe.nodes = helpers.resources(
    recipe.nodes,
    limits.maxNodes,
    'nodes',
    value => normalizeV2NodeFields(value, nodeHelpers),
  );
  helpers.addArmatures(recipe, limits, (def, maxV, scope) => v2GenerateGeometry(def, maxV, scope, helpers));
  if (recipe.nodes.some(node => node.relations !== undefined)) {
    recipe.nodes = agentSceneModule('relations').normalizeRelations(recipe.nodes);
  }

  helpers.normalizeSharedSections(recipe, limits, alreadyCopied);
  if (alreadyCopied) {
    return recipe;
  }
  return helpers.copiedJson(recipe, limits.maxRecipeBytes);
}

export function solveV2ConstraintsForStage(recipe, geometries, bvhCache, authoredPoses) {
  if (!recipe.nodes.some(node => hasV2Place(node))) {
    return;
  }
  const readRegion = agentSceneModuleLoaded('mesh')
    ? (geometry, region) => agentSceneModule('mesh').taggedFacePositions(geometry, region)
    : null;
  const result = solveSceneV2Constraints({
    nodes: recipe.nodes,
    geometries,
    bvhCache: bvhCache ?? getFallbackBvhCache(),
    readRegion,
    authoredPoses,
    maxFindings: 50,
  });
  if (!result.ok && result.findings.length > 0) {
    throw findingError(result.findings[0]);
  }
  recipe.nodes = result.nodes;
}

function cleanExportedNode(node, authoredPoses, preserveAllAuthoredPoses) {
  const copy = structuredClone(node);
  if (copy.geo !== undefined) {
    delete copy.geometry;
  }
  if (copy.arrayMaterial !== undefined) {
    copy.material = copy.arrayMaterial;
    delete copy.arrayMaterial;
  }
  const authored = authoredPoses?.get(copy.id);
  const constraints = normalizePlaceList(copy.place) ?? [];
  const hasRelativeTransform = constraints.some(
    entry => entry.kind === 'offset'
      || entry.kind === 'rotate'
      || (entry.kind === 'attach' && typeof entry.roll === 'number' && entry.roll !== 0),
  );
  if ((preserveAllAuthoredPoses || hasRelativeTransform) && authored) {
    copy.translation = [...authored.translation];
    if (authored.rotation !== undefined) {
      copy.rotation = [...authored.rotation];
    } else if (copy.rotation) {
      copy.rotation = [0, 0, 0, 1];
    }
  } else if (authored?.rotation?.length === 3) {
    if (sameQuaternion(copy.rotation, normalizeV2Rotation(authored.rotation))) {
      copy.rotation = [...authored.rotation];
    }
  }
  return copy;
}

export function exportV2Recipe(recipe, authoredPoses) {
  return {
    ...structuredClone({
      ...recipe,
      geometries: recipe.geometries.filter(geometry => geometry.type !== 'asset' && !geometry.id.startsWith('__geo_')),
      materials: recipe.materials.filter(material => !material.assetSource),
      nodes: [],
    }),
    nodes: recipe.nodes
      .filter(node => !node.assetPart && !node.arrayInstance)
      .map(node => cleanExportedNode(node, authoredPoses, false)),
  };
}

export const authoredV2Candidate = exportV2Recipe;

export function applyV2NodeOrGeometryOp(candidate, operation, pendingPoses, helpers, removedNodes) {
  if (operation.type === 'add-geometry') {
    helpers.knownKeys(operation, ['type', 'geometry'], 'operation');
    const record = operation.geometry;
    rejectThreeObject(record, 'geometry');
    helpers.identifier(record?.id);
    const check = validateV2OperationFields(operation);
    if (!check.ok && check.findings.length > 0) {
      throw findingError(check.findings[0]);
    }
    if (PASSTHROUGH_SET.has(record.type)) {
      helpers.geometryEstimate(record);
    } else {
      normalizeGeoDescriptor(record, { path: 'geometry', allowId: true });
    }
    if (candidate.geometries.some(existing => existing.id === record.id)) {
      throw invalidField('geometry.id', record.id, 'an ID no geometries entry uses yet; pick a new ID, or remove the existing one first');
    }
    candidate.geometries.push(record);
    return true;
  }

  if (operation.type === 'add-node') {
    helpers.knownKeys(operation, ['type', 'node'], 'operation');
    const record = operation.node;
    rejectThreeObject(record, 'node');
    helpers.identifier(record?.id);
    const check = validateV2OperationFields(operation);
    if (!check.ok && check.findings.length > 0) {
      throw findingError(check.findings[0]);
    }
    helpers.knownKeys(record, V2_NODE_ALLOWED_FIELDS, 'node');
    if (candidate.nodes.some(existing => existing.id === record.id)) {
      throw invalidField('node.id', record.id, 'an ID no nodes entry uses yet; pick a new ID, or remove the existing one first');
    }
    candidate.nodes.push(record);
    if (pendingPoses) {
      pendingPoses.set(record.id, {
        translation: Array.isArray(record.translation) ? [...record.translation] : [0, 0, 0],
        rotation: Array.isArray(record.rotation) ? [...record.rotation] : undefined,
      });
    }
    return true;
  }

  if (operation.type === 'set-node') {
    const editableFields = V2_NODE_ALLOWED_FIELDS.filter(field => field !== 'id');
    helpers.knownKeys(operation, ['type', 'id', ...editableFields], 'operation');
    const target = candidate.nodes.find(node => node.id === operation.id);
    if (!target) {
      throw invalidField('id', operation.id, 'the ID of an existing node; scene_inspect lists them, or add it first with an add operation');
    }
    if (!Object.keys(operation).some(key => editableFields.includes(key))) {
      throw invalidField('operation', operation, `set-node with at least one field to change: ${editableFields.join(', ')}`);
    }
    const check = validateV2OperationFields(operation);
    if (!check.ok && check.findings.length > 0) {
      throw findingError(check.findings[0]);
    }
    for (const field of editableFields) {
      if (!Object.hasOwn(operation, field)) {
        continue;
      }
      if (field === 'place' && (operation.place === null || (Array.isArray(operation.place) && operation.place.length === 0))) {
        delete target.place;
      } else if ((field === 'anchors' || field === 'lint_ignore' || field === 'geo' || field === 'geometry') && operation[field] === null) {
        delete target[field];
      } else {
        target[field] = operation[field];
      }
    }
    if (Object.hasOwn(operation, 'geo') && operation.geo !== null) {
      delete target.geometry;
      delete target.arrayMaterial;
    }
    if (Object.hasOwn(operation, 'geometry') && operation.geometry !== null) {
      delete target.geo;
      delete target.arrayMaterial;
    }
    if (pendingPoses) {
      const existingPose = pendingPoses.get(target.id) ?? { translation: [0, 0, 0], rotation: undefined };
      if (Object.hasOwn(operation, 'translation')) {
        existingPose.translation = [...operation.translation];
      }
      if (Object.hasOwn(operation, 'rotation')) {
        existingPose.rotation = [...operation.rotation];
      }
      pendingPoses.set(target.id, existingPose);
    }
    return true;
  }

  if (operation.type === 'remove-node' && removedNodes && pendingPoses) {
    for (const id of removedNodes) {
      pendingPoses.delete(id);
    }
  }
  return false;
}
