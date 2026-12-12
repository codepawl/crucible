import { withPositions } from './mesh-field-edits.js';
import { vertexGroupWeights } from './mesh-data.js';
import { MeshBuilder } from './mesh-stack.js';
import { invalidField } from './field-error.js';
import { mergeByDistance } from './mesh-ops.js';
import { mergeConnectedByDistance } from './mesh-weld-connected.js';
import { triangulateFaces, splitSharpEdges } from './mesh-restructure.js';
import { QUAD_METHODS, NGON_METHODS } from './mesh-triangulate-methods.js';
import { MODIFIER_OPERATIONS } from './mesh-operations.js';
import { editField, editInteger, editAxis, editBoolean, editDefault, editGroupName, editVector3 } from './mesh-edit-field.js';
import { normalizeGeneratorEdit, GENERATOR_RUNNERS } from './mesh-generator-modifiers.js';
import { normalizeNormalEdit, NORMAL_RUNNERS } from './mesh-normal-modifiers.js';
import { isDeformModifier, normalizeDeformEdit, runDeformEdit } from './mesh-deform-modifiers.js';
import { warpUv } from './mesh-uv-project.js';

const VERTEX_GROUP_NAME_PATTERN = /^[A-Za-z0-9._-]{1,48}$/;

function editVector2(value, index, field, { finiteNumber }) {
  if (!Array.isArray(value) || value.length !== 2) {
    throw editField(index, field, value, 'two numbers [u, v], such as [0.1, 0]');
  }
  return [finiteNumber(value[0], index, `${field}[0]`, { minimum: -1000, maximum: 1000 }), finiteNumber(value[1], index, `${field}[1]`, { minimum: -1000, maximum: 1000 })];
}

// The whole-mesh modifiers as recipe operations: validation of their fields and running them on MeshData. Smooth, cast and
// simple_deform only move vertices; weld, triangulate and edge_split change the faces (see mesh-restructure.js).

export const SIMPLE_DEFORM_MODES = Object.freeze(['twist', 'bend', 'taper', 'stretch']);
export const CAST_SHAPES = Object.freeze(['sphere', 'cylinder', 'cuboid']);
const AXIS_NAMES = Object.freeze({ x: 0, y: 1, z: 2 });
export const MAX_SMOOTH_ITERATIONS = 64;
const MINIMUM_FACTOR = 1e-7;

export function isModifierOperation(operation) {
  return Object.hasOwn(MODIFIER_OPERATIONS, operation);
}

function rejectField(edit, index, field, usedInstead) {
  if (edit[field] !== undefined) throw editField(index, field, edit[field], `left out, because ${edit.op} ${edit.mode} takes ${usedInstead}`);
}

function normalizeSimpleDeform(edit, normalized, index, finiteNumber) {
  if (!SIMPLE_DEFORM_MODES.includes(edit.mode)) {
    throw editField(index, 'mode', edit.mode, `one of ${SIMPLE_DEFORM_MODES.join(', ')}`);
  }
  normalized.mode = edit.mode;
  normalized.axis = editDefault(edit.axis, 'z');
  editAxis(normalized.axis, index);
  if (edit.limits !== undefined) {
    if (!Array.isArray(edit.limits) || edit.limits.length !== 2) {
      throw editField(index, 'limits', edit.limits, 'two numbers [min, max] from 0 to 1, such as [0.2, 0.8]');
    }
    const lowLimit = finiteNumber(edit.limits[0], index, 'limits[0]', { minimum: 0, maximum: 1 });
    const highLimit = finiteNumber(edit.limits[1], index, 'limits[1]', { minimum: 0, maximum: 1 });
    if (lowLimit > highLimit) {
      throw editField(index, 'limits', edit.limits, '[min, max] with min <= max from 0 to 1', RangeError);
    }
    normalized.limits = [lowLimit, highLimit];
  } else {
    normalized.limits = [0, 1];
  }
  if (edit.lockAxes !== undefined) {
    if (!Array.isArray(edit.lockAxes) || edit.lockAxes.length > 3) {
      throw editField(index, 'lockAxes', edit.lockAxes, 'an array of axis names such as ["x", "y"]');
    }
    normalized.lockAxes = edit.lockAxes.map((axisName, axisIndex) => editAxis(axisName, index, `lockAxes[${axisIndex}]`));
  } else {
    normalized.lockAxes = [];
  }
  normalized.origin = editVector3(edit.origin, index, 'origin', finiteNumber, [0, 0, 0]);
  if (edit.group !== undefined) {
    normalized.group = editGroupName(edit.group, index);
  }
  if (edit.mode === 'twist' || edit.mode === 'bend') {
    rejectField(edit, index, 'factor', 'angle in degrees, such as "angle": 45');
    normalized.angle = edit.angle === undefined ? 45 : finiteNumber(edit.angle, index, 'angle', { minimum: -3600, maximum: 3600 });
    return;
  }
  rejectField(edit, index, 'angle', 'factor, such as "factor": 0.5');
  normalized.factor = edit.factor === undefined ? 0.5 : finiteNumber(edit.factor, index, 'factor', { minimum: -10, maximum: 10 });
}

/** Fill in `normalized` for a modifier edit, throwing a TypeError that names the edit when a field is wrong. */
export function normalizeModifierEdit(edit, normalized, index, { finiteNumber, checkedField }) {
  if (Object.hasOwn(GENERATOR_RUNNERS, edit.op)) {
    normalizeGeneratorEdit(edit, normalized, index, { finiteNumber, checkedField });
    return;
  }
  if (Object.hasOwn(NORMAL_RUNNERS, edit.op)) {
    normalizeNormalEdit(edit, normalized, index, { finiteNumber });
    return;
  }
  if (isDeformModifier(edit.op)) {
    normalizeDeformEdit(edit, normalized, index, { finiteNumber });
    return;
  }
  if (Object.hasOwn(REGISTERED_NORMALIZERS, edit.op)) {
    REGISTERED_NORMALIZERS[edit.op](edit, normalized, index, { finiteNumber, integerInRange: editInteger });
    return;
  }
  switch (edit.op) {
    case 'weld':
      normalized.distance = edit.distance === undefined ? 0.001 : finiteNumber(edit.distance, index, 'distance', { minimum: 0, maximum: 1e3, exclusiveMinimum: true });
      if (editBoolean(edit.connected, index, 'connected')) normalized.connected = true;
      break;
    case 'triangulate':
      normalized.minVertices = edit.minVertices === undefined ? 4 : editInteger(edit.minVertices, index, 'minVertices', 4, 4096);
      for (const [field, choices] of [['quadMethod', QUAD_METHODS], ['ngonMethod', NGON_METHODS]]) {
        if (edit[field] === undefined) continue;
        if (!choices.includes(edit[field])) throw editField(index, field, edit[field], `one of ${choices.join(', ')}`);
        normalized[field] = edit[field];
      }
      break;
    case 'edge_split':
      if (editBoolean(edit.sharp, index, 'sharp')) normalized.sharp = true;
      if (edit.angle !== undefined || !normalized.sharp) normalized.angle = edit.angle === undefined ? 30 : finiteNumber(edit.angle, index, 'angle', { minimum: 0, maximum: 180 });
      break;
    case 'smooth':
      normalized.factor = edit.factor === undefined ? 0.5 : finiteNumber(edit.factor, index, 'factor', { minimum: -2, maximum: 2 });
      normalized.iterations = edit.iterations === undefined ? 1 : editInteger(edit.iterations, index, 'iterations', 1, MAX_SMOOTH_ITERATIONS);
      break;
    case 'simple_deform':
      normalizeSimpleDeform(edit, normalized, index, finiteNumber);
      break;
    case 'cast':
      normalized.shape = editDefault(edit.shape, 'sphere');
      if (!CAST_SHAPES.includes(normalized.shape)) {
        throw editField(index, 'shape', normalized.shape, `one of ${CAST_SHAPES.join(', ')}`);
      }
      normalized.factor = edit.factor === undefined ? 0.5 : finiteNumber(edit.factor, index, 'factor', { minimum: 0, maximum: 1 });
      normalized.size = edit.size === undefined ? 0 : finiteNumber(edit.size, index, 'size', { minimum: 0, maximum: 1e6 });
      normalized.radius = edit.radius === undefined ? 0 : finiteNumber(edit.radius, index, 'radius', { minimum: 0, maximum: 1e6 });
      normalized.useX = editBoolean(editDefault(edit.useX, true), index, 'useX');
      normalized.useY = editBoolean(editDefault(edit.useY, true), index, 'useY');
      normalized.useZ = editBoolean(editDefault(edit.useZ, true), index, 'useZ');
      normalized.center = editVector3(edit.center, index, 'center', finiteNumber, [0, 0, 0]);
      if (edit.group !== undefined) {
        normalized.group = editGroupName(edit.group, index);
      }
      break;
    case 'uv_warp':
      normalized.offset = edit.offset === undefined ? [0, 0] : editVector2(edit.offset, index, 'offset', { finiteNumber });
      normalized.scale = edit.scale === undefined
        ? [1, 1]
        : typeof edit.scale === 'number'
          ? finiteNumber(edit.scale, index, 'scale', { minimum: -1000, maximum: 1000 })
          : editVector2(edit.scale, index, 'scale', { finiteNumber });
      normalized.rotation = edit.rotation === undefined ? 0 : finiteNumber(edit.rotation, index, 'rotation', { minimum: -3600, maximum: 3600 });
      normalized.center = edit.center === undefined ? [0.5, 0.5] : editVector2(edit.center, index, 'center', { finiteNumber });
      if (edit.group !== undefined) {
        if (typeof edit.group !== 'string' || !VERTEX_GROUP_NAME_PATTERN.test(edit.group)) {
          throw editField(index, 'group', edit.group, '1 to 48 letters, digits, dots, dashes or underscores naming a vertex group, such as "mask"');
        }
        normalized.group = edit.group;
      }
      break;
    case 'mask':
      if (typeof edit.group !== 'string' || !VERTEX_GROUP_NAME_PATTERN.test(edit.group)) {
        throw editField(index, 'group', edit.group, '1 to 48 letters, digits, dots, dashes or underscores naming a vertex group, such as "mask"');
      }
      normalized.group = edit.group;
      normalized.threshold = edit.threshold === undefined ? 0 : finiteNumber(edit.threshold, index, 'threshold', { minimum: 0, maximum: 1 });
      normalized.invert = editBoolean(edit.invert, index, 'invert') ?? false;
      break;
  }
}

/** Laplacian smoothing over the mesh edges, as Blender's Smooth modifier: a step of factor / 2 toward the neighbour mean. */
function smoothPositions(mesh, { factor, iterations }) {
  const positions = Float64Array.from(mesh.positions);
  const sums = new Float64Array(positions.length);
  const counts = new Uint32Array(mesh.vertexCount);
  for (let iteration = 0; iteration < iterations; iteration++) {
    sums.fill(0);
    counts.fill(0);
    for (let edge = 0; edge < mesh.edgeCount; edge++) {
      const first = mesh.edgeVertices[edge * 2];
      const second = mesh.edgeVertices[edge * 2 + 1];
      for (let axis = 0; axis < 3; axis++) {
        sums[first * 3 + axis] += positions[second * 3 + axis];
        sums[second * 3 + axis] += positions[first * 3 + axis];
      }
      counts[first]++;
      counts[second]++;
    }
    for (let vertex = 0; vertex < mesh.vertexCount; vertex++) {
      if (counts[vertex] === 0) continue;
      for (let axis = 0; axis < 3; axis++) {
        const index = vertex * 3 + axis;
        positions[index] += (factor / 2) * (sums[index] / counts[vertex] - positions[index]);
      }
    }
  }
  return Float32Array.from(positions);
}

/** Blend vertices toward sphere, cylinder, or cuboid about center, gated by radius, useX/useY/useZ, and vertex group. */
function castPositions(mesh, { shape = 'sphere', factor, size, radius = 0, useX = true, useY = true, useZ = true, center = [0, 0, 0], group }) {
  const weights = group === undefined ? null : vertexGroupWeights(mesh, group);
  const useAxes = [useX, useY, useZ];
  const distances = new Float64Array(mesh.vertexCount);
  let total = 0;
  for (let vertex = 0; vertex < mesh.vertexCount; vertex++) {
    const dx = mesh.positions[vertex * 3] - center[0];
    const dy = mesh.positions[vertex * 3 + 1] - center[1];
    const dz = mesh.positions[vertex * 3 + 2] - center[2];
    const metric = shape === 'cylinder'
      ? Math.hypot(dx, dy)
      : shape === 'cuboid'
        ? Math.max(useX ? Math.abs(dx) : 0, useY ? Math.abs(dy) : 0, useZ ? Math.abs(dz) : 0)
        : Math.hypot(dx, dy, dz);
    distances[vertex] = metric;
    total += metric;
  }
  const targetSize = size > 0 ? size : (mesh.vertexCount > 0 ? total / mesh.vertexCount : 0);
  const positions = new Float32Array(mesh.positions);
  for (let vertex = 0; vertex < mesh.vertexCount; vertex++) {
    const vertexWeight = weights ? weights[vertex] : 1;
    if (vertexWeight === 0 || distances[vertex] === 0) continue;
    const dx = mesh.positions[vertex * 3] - center[0];
    const dy = mesh.positions[vertex * 3 + 1] - center[1];
    const dz = mesh.positions[vertex * 3 + 2] - center[2];
    if (radius > 0 && Math.hypot(dx, dy, dz) > radius) continue;
    const effective = factor * vertexWeight;
    const scale = targetSize / distances[vertex];
    const delta = [dx, dy, dz];
    const projected = shape === 'cylinder'
      ? [dx * scale, dy * scale, dz]
      : [dx * scale, dy * scale, dz * scale];
    for (let axis = 0; axis < 3; axis++) {
      if (!useAxes[axis]) continue;
      positions[vertex * 3 + axis] = center[axis] + delta[axis] * (1 - effective) + projected[axis] * effective;
    }
  }
  return positions;
}

/**
 * The three coordinates a deformation works in, as axis indices. Twist, taper and stretch run along the chosen axis
 * (the third entry) and use the next two as the cross-section. Bend puts the chosen axis first and measures along z
 * (or x when the axis is z), matching Blender's Simple Deform.
 */
function deformRoles(mode, axis) {
  if (mode !== 'bend') return [(axis + 1) % 3, (axis + 2) % 3, axis];
  return [[0, 1, 2], [1, 0, 2], [2, 1, 0]][axis];
}

function deformPoint(mode, [crossX, crossY, along], rate) {
  if (mode === 'twist') {
    const theta = along * rate;
    return [crossX * Math.cos(theta) - crossY * Math.sin(theta), crossX * Math.sin(theta) + crossY * Math.cos(theta), along];
  }
  if (mode === 'taper') {
    const scale = 1 + along * rate;
    return [crossX * scale, crossY * scale, along];
  }
  if (mode === 'stretch') {
    const scale = along * along * rate - rate + 1;
    return [crossX * scale, crossY * scale, along * (1 + rate)];
  }
  const theta = along * rate;
  return [crossX, crossY * Math.cos(theta) + (1 - Math.cos(theta)) / rate, -(crossY - 1 / rate) * Math.sin(theta)];
}

/** Twist, bend, taper or stretch over the mesh extent along the axis, with optional limits, lockAxes, origin, and vertex group. */
function simpleDeformPositions(mesh, { mode, axis, angle, factor, limits = [0, 1], lockAxes = [], origin = [0, 0, 0], group }) {
  const weights = group === undefined ? null : vertexGroupWeights(mesh, group);
  const roles = deformRoles(mode, AXIS_NAMES[axis]);
  const lockedSet = new Set(lockAxes.map(axisName => AXIS_NAMES[axisName]));
  let low = Infinity;
  let high = -Infinity;
  for (let vertex = 0; vertex < mesh.vertexCount; vertex++) {
    const coordAlong = mesh.positions[vertex * 3 + roles[2]] - origin[roles[2]];
    low = Math.min(low, coordAlong);
    high = Math.max(high, coordAlong);
  }
  const span = high - low;
  const rate = (mode === 'twist' || mode === 'bend' ? angle * Math.PI / 180 : factor) / span;
  const positions = new Float32Array(mesh.positions);
  if (!(span > 1e-9) || (mode === 'bend' && Math.abs(rate) < MINIMUM_FACTOR)) return positions;
  const limitMin = low + limits[0] * span;
  const limitMax = low + limits[1] * span;
  for (let vertex = 0; vertex < mesh.vertexCount; vertex++) {
    const vertexWeight = weights ? weights[vertex] : 1;
    if (vertexWeight === 0) continue;
    const relative = roles.map(role => mesh.positions[vertex * 3 + role] - origin[role]);
    const rawAlong = relative[2];
    const clampedAlong = Math.max(limitMin, Math.min(limitMax, rawAlong));
    const moved = deformPoint(mode, [relative[0], relative[1], clampedAlong], rate);
    moved[2] += rawAlong - clampedAlong;
    roles.forEach((role, position) => {
      if (lockedSet.has(role)) return;
      const target = origin[role] + moved[position];
      positions[vertex * 3 + role] = mesh.positions[vertex * 3 + role] * (1 - vertexWeight) + target * vertexWeight;
    });
  }
  return positions;
}

/** Hide faces touching vertices outside a vertex group (or inside when `invert` is true), compacting all attribute domains. */
function maskMesh(mesh, { group, threshold, invert }) {
  const weights = vertexGroupWeights(mesh, group);
  const keepVertex = new Uint8Array(mesh.vertexCount);
  for (let vertex = 0; vertex < mesh.vertexCount; vertex++) {
    const passes = threshold === 0 ? weights[vertex] > 0 : weights[vertex] >= threshold;
    keepVertex[vertex] = invert ? (passes ? 0 : 1) : (passes ? 1 : 0);
  }
  const builder = new MeshBuilder(mesh);
  const vertexMap = new Int32Array(mesh.vertexCount).fill(-1);
  let keptFaces = 0;
  for (let face = 0; face < mesh.faceCount; face++) {
    const start = mesh.faceOffsets[face];
    const end = mesh.faceOffsets[face + 1];
    let keepFace = true;
    for (let corner = start; corner < end; corner++) {
      if (!keepVertex[mesh.cornerVertices[corner]]) {
        keepFace = false;
        break;
      }
    }
    if (!keepFace) continue;
    const vertices = [];
    const sourceCorners = [];
    const sourceEdges = [];
    for (let corner = start; corner < end; corner++) {
      const vertex = mesh.cornerVertices[corner];
      if (vertexMap[vertex] === -1) {
        vertexMap[vertex] = builder.addVertex(
          mesh.positions[vertex * 3],
          mesh.positions[vertex * 3 + 1],
          mesh.positions[vertex * 3 + 2],
          vertex,
        );
      }
      vertices.push(vertexMap[vertex]);
      sourceCorners.push(corner);
      sourceEdges.push(mesh.cornerEdges[corner]);
    }
    builder.addFace(vertices, { sourceFace: face, sourceCorners, sourceEdges });
    keptFaces++;
  }
  if (keptFaces === 0) {
    throw invalidField('threshold', threshold, `a threshold for group "${group}" that leaves at least one face (0 faces left; lower threshold or set invert: true)`, RangeError);
  }
  return { mesh: builder.build(), result: { keptFaces, removedFaces: mesh.faceCount - keptFaces } };
}

/** Run a modifier edit. Returns { mesh, result } where result holds the counts to report. */
// Modifiers that other modules supply (mesh-hull-modifiers.js registers itself), so a bundle that never runs one does not carry its code.
const REGISTERED_RUNNERS = Object.create(null);
const REGISTERED_NORMALIZERS = Object.create(null);

export function registerModifierNormalizer(operation, normalizer) {
  REGISTERED_NORMALIZERS[operation] = normalizer;
}

export function registerModifierRunner(operation, runner) {
  REGISTERED_RUNNERS[operation] = runner;
}

export function runModifierEdit(mesh, edit, { maxVertices, maxFaces, resolveJoinMesh, resolveCutter, transformMesh }) {
  if (Object.hasOwn(GENERATOR_RUNNERS, edit.op)) return GENERATOR_RUNNERS[edit.op](mesh, edit, { maxVertices, maxFaces });
  if (Object.hasOwn(NORMAL_RUNNERS, edit.op)) return NORMAL_RUNNERS[edit.op](mesh, edit);
  if (Object.hasOwn(REGISTERED_RUNNERS, edit.op)) return REGISTERED_RUNNERS[edit.op](mesh, edit, { maxVertices, maxFaces, resolveJoinMesh, resolveCutter, transformMesh });
  if (isDeformModifier(edit.op)) return runDeformEdit(mesh, edit);
  switch (edit.op) {
    case 'weld': {
      const merged = edit.connected ? mergeConnectedByDistance(mesh, edit.distance) : mergeByDistance(mesh, edit.distance);
      return { mesh: merged.mesh, result: { removedVertices: merged.removedVertices, removedFaces: merged.removedFaces } };
    }
    case 'triangulate': {
      const outcome = triangulateFaces(mesh, { minVertices: edit.minVertices, maxFaces, quadMethod: edit.quadMethod, ngonMethod: edit.ngonMethod });
      return { mesh: outcome.mesh, result: { triangulated: outcome.triangulated } };
    }
    case 'edge_split': {
      const outcome = splitSharpEdges(mesh, { angle: edit.angle ?? null, sharp: edit.sharp, maxVertices });
      return { mesh: outcome.mesh, result: { addedVertices: outcome.addedVertices } };
    }
    case 'smooth':
      return { mesh: withPositions(mesh, smoothPositions(mesh, edit)), result: {} };
    case 'cast':
      return { mesh: withPositions(mesh, castPositions(mesh, edit)), result: {} };
    case 'simple_deform':
      return { mesh: withPositions(mesh, simpleDeformPositions(mesh, edit)), result: {} };
    case 'uv_warp': {
      const outcome = warpUv(mesh, edit);
      return { mesh: outcome.mesh, result: { warpedCorners: outcome.warpedCorners } };
    }
    case 'mask':
      return maskMesh(mesh, edit);
  }
  throw new TypeError(`Not a modifier: ${edit.op}`);
}
