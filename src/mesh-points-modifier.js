import { registerModifierNormalizer, registerModifierRunner } from './mesh-modifiers.js';
import { createMeshData } from './mesh-data.js';
import { evaluateField, fieldFaceMask, meshFieldContext, validateField } from './mesh-fields.js';
import { editDefault, editField } from './mesh-edit-field.js';
import { POINT_CLOUD_MAXIMUM_SEED, POINT_CLOUD_SAMPLE_MODES, POINT_CLOUD_SHAPES, pointCloudFromMesh, pointCloudToMesh } from './point-cloud.js';

// Points modifier (#3725): the mesh becomes a small shape (octahedron or tetrahedron) at each point sampled from it, so a
// recipe can scatter a mesh into a point cloud that every backend draws. `at` picks the points (vertices, face centres, or
// `count` random points on the surface from `seed`), `radius` sizes the shapes, `radiusField` sizes them per element (a
// number expression over the vertices, or over the faces for the other two), and `where` (a number expression over the
// faces, nonzero keeps a face) limits where points go. The result is bounded by the recipe's maxVertices and maxFaces.

export const MAX_POINTS_SURFACE_COUNT = 50_000;
const DEFAULT_SURFACE_COUNT = 1000;
const DEFAULT_RADIUS = 0.02;

function checkedExpression(expression, index, label) {
  try {
    validateField(expression, { kind: 'scalar' });
  } catch (error) {
    throw editField(index, label, expression, `a number field expression such as 0.5 (${error.message})`);
  }
  return expression;
}

function normalizePoints(edit, normalized, index, { finiteNumber, integerInRange }) {
  normalized.at = editDefault(edit.at, 'surface');
  if (!POINT_CLOUD_SAMPLE_MODES.includes(normalized.at)) {
    throw editField(index, 'at', edit.at, `one of ${POINT_CLOUD_SAMPLE_MODES.join(', ')}, such as "surface" with a count`);
  }
  if (normalized.at === 'surface') {
    normalized.count = edit.count === undefined ? DEFAULT_SURFACE_COUNT : integerInRange(edit.count, index, 'count', 1, MAX_POINTS_SURFACE_COUNT);
    normalized.seed = edit.seed === undefined ? 0 : integerInRange(edit.seed, index, 'seed', 0, POINT_CLOUD_MAXIMUM_SEED);
  } else {
    for (const field of ['count', 'seed']) {
      if (edit[field] !== undefined) throw editField(index, field, edit[field], `left out, because only at "surface" uses ${field}`);
    }
  }
  normalized.radius = edit.radius === undefined ? DEFAULT_RADIUS : finiteNumber(edit.radius, index, 'radius', { minimum: 0, maximum: 1e6, exclusiveMinimum: true });
  normalized.shape = editDefault(edit.shape, 'octahedron');
  if (!POINT_CLOUD_SHAPES.includes(normalized.shape)) {
    throw editField(index, 'shape', edit.shape, `one of ${POINT_CLOUD_SHAPES.join(', ')}`);
  }
  if (edit.radiusField !== undefined) normalized.radiusField = checkedExpression(edit.radiusField, index, 'radiusField');
  if (edit.where !== undefined) normalized.where = checkedExpression(edit.where, index, 'where');
}

function fieldRadii(mesh, cloud, expression) {
  const domain = cloud.sourceDomain === 'vertex' ? 'point' : 'face';
  const { values } = evaluateField(expression, meshFieldContext(mesh, domain, null), { kind: 'scalar' });
  const radii = new Float32Array(cloud.count);
  for (let point = 0; point < cloud.count; point++) {
    const radius = values[cloud.sources[point]];
    if (!(radius > 0)) {
      throw new RangeError(`points radiusField gave ${radius} for ${cloud.sourceDomain} ${cloud.sources[point]}; every radius must be above 0. Wrap it, for example as a max with 0.001.`);
    }
    radii[point] = radius;
  }
  return radii;
}

function runPoints(mesh, edit, { maxVertices, maxFaces }) {
  const faceMask = edit.where === undefined ? undefined : fieldFaceMask(mesh, edit.where);
  let cloud = pointCloudFromMesh(mesh, { at: edit.at, count: edit.count, seed: edit.seed, radius: edit.radius, faceMask });
  if (edit.radiusField !== undefined) cloud = { ...cloud, radii: fieldRadii(mesh, cloud, edit.radiusField) };
  const shape = pointCloudToMesh(cloud, { shape: edit.shape, maxVertices: Math.max(1, maxVertices) });
  const faces = shape.indices.length / 3;
  if (faces > maxFaces) {
    throw new RangeError(`points would make ${faces} faces, over the limit of ${maxFaces}. Use a smaller count, or the tetrahedron shape.`);
  }
  const faceOffsets = Uint32Array.from({ length: faces + 1 }, (unused, face) => face * 3);
  const result = createMeshData({ positions: shape.positions, faceOffsets, cornerVertices: shape.indices });
  return { mesh: result, result: { points: shape.pointCount, vertices: shape.vertexCount } };
}

registerModifierNormalizer('points', normalizePoints);
registerModifierRunner('points', runPoints);
