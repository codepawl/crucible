import { createMeshData } from './mesh-data.js';
import { MAX_CREASE_SHARPNESS } from './mesh-subdivide.js';
import { recomputeNormals } from './geometry-normals.js';

// Shape key edits on render geometry { positions, morphTargets: [{ positions }], morphTargetNames }, the layout `shapeKeyTargets`
// and `bakePointsToKeys` write: a shape key is a morph target that holds one offset per vertex from the base positions (an
// offset, not an absolute position), so the shape's own position is base + offset. Nothing here mutates its input.
//   blendFromShape(geometry, { shape: 'smile', factor: 0.5, selection: { vertices: [0, 1] } })
//   propagateToShapes(geometry, { selection: { vertices: [0] }, shapes: ['smile'] })
//   setVertexCrease(mesh, { selection: { vertices: [0] }, value: 10 })

export const MAX_BLEND_FACTOR = 4;
const BLEND_OPTIONS = ['shape', 'factor', 'add', 'selection', 'target'];
const PROPAGATE_OPTIONS = ['selection', 'shapes', 'propagateDelta'];
const CREASE_OPTIONS = ['selection', 'value'];
const SELECTION_EXAMPLE = '{ vertices: [0, 1, 2] } or { all: true }';

function checkOptions(who, options, allowed) {
  if (!options || typeof options !== 'object' || Array.isArray(options)) {
    throw new TypeError(`${who}: pass an options object with ${allowed.join(', ')}.`);
  }
  for (const key of Object.keys(options)) {
    if (key === 'previousBase') {
      throw new TypeError(`${who}: previousBase is not needed. Shape keys are stored as offsets from the base, so a shape keeps its own offset from the old base when you pass propagateDelta: true.`);
    }
    if (!allowed.includes(key)) throw new TypeError(`${who}: unknown option ${key}; pass ${allowed.join(', ')}.`);
  }
}

function resolveSelection(who, selection, vertexCount) {
  if (!selection || typeof selection !== 'object' || Array.isArray(selection)) {
    throw new TypeError(`${who}: selection is required; pass ${SELECTION_EXAMPLE}.`);
  }
  if (selection.all === true) return Array.from({ length: vertexCount }, (_, vertex) => vertex);
  if (!Array.isArray(selection.vertices)) throw new TypeError(`${who}: selection must be ${SELECTION_EXAMPLE}.`);
  const chosen = new Set();
  for (const vertex of selection.vertices) {
    if (!Number.isInteger(vertex) || vertex < 0 || vertex >= vertexCount) {
      throw new RangeError(`${who}: vertex ${vertex} does not exist; this mesh has ${vertexCount} vertices (0 to ${vertexCount - 1}).`);
    }
    chosen.add(vertex);
  }
  if (chosen.size === 0) throw new RangeError(`${who}: selection.vertices is empty; list at least one vertex or pass { all: true }.`);
  return [...chosen].sort((first, second) => first - second);
}

function requireFinite(who, channel, values) {
  for (let slot = 0; slot < values.length; slot++) {
    if (Number.isFinite(values[slot])) continue;
    throw new RangeError(`${who}: ${channel} hold ${values[slot]} at vertex ${Math.floor(slot / 3)}, component ${'xyz'[slot % 3]}; pass finite numbers.`);
  }
}

function requireShapeGeometry(who, geometry) {
  if (!geometry || !(geometry.positions instanceof Float32Array) || geometry.positions.length === 0 || geometry.positions.length % 3 !== 0) {
    throw new TypeError(`${who}: pass geometry with positions as a Float32Array of XYZ triples, plus morphTargets and morphTargetNames.`);
  }
  const { morphTargets, morphTargetNames } = geometry;
  if (!Array.isArray(morphTargets) || !Array.isArray(morphTargetNames) || morphTargets.length !== morphTargetNames.length || morphTargets.length === 0) {
    throw new TypeError(`${who}: the geometry has no shape keys. It needs morphTargets (offsets from positions) and one name per target in morphTargetNames.`);
  }
  requireFinite(who, 'base positions', geometry.positions);
  morphTargets.forEach((target, index) => {
    if (!(target?.positions instanceof Float32Array) || target.positions.length !== geometry.positions.length) {
      throw new RangeError(`${who}: shape ${morphTargetNames[index]} needs ${geometry.positions.length} offsets as a Float32Array.`);
    }
    requireFinite(who, `shape ${JSON.stringify(morphTargetNames[index])} offsets`, target.positions);
  });
  return geometry.positions.length / 3;
}

function shapeIndex(who, geometry, name, optionName) {
  const index = geometry.morphTargetNames.indexOf(name);
  if (index === -1) {
    throw new RangeError(`${who}: ${optionName} ${JSON.stringify(name)} is not a shape of this geometry; pass one of ${geometry.morphTargetNames.join(', ')}.`);
  }
  return index;
}

// Normals follow the edited base so lighting matches the surface; geometry without normals or indices is left as it is.
function refreshedNormals(geometry, positions, changedVertices) {
  const canRefresh = changedVertices > 0 && geometry.normals instanceof Float32Array && geometry.normals.length === positions.length && geometry.indices?.length > 0;
  return canRefresh ? { normals: recomputeNormals(geometry, positions, geometry.normals, true) } : {};
}

function changedOnVertex(before, after, vertex) {
  return before[vertex * 3] !== after[vertex * 3] || before[vertex * 3 + 1] !== after[vertex * 3 + 1] || before[vertex * 3 + 2] !== after[vertex * 3 + 2];
}

/**
 * Move the selected vertices toward a shape key: position = lerp(current, shape position, factor), or with `add` current +
 * factor * (the shape's offset). `factor` runs from -4 to 4, so it may overshoot or go the other way. The result goes into the
 * base positions, or into the shape key named by `target` (its offsets are rewritten, the base stays). Returns { geometry, changedVertices }.
 * Written into the base, `add` and plain blend give the same numbers because an offset is already shape minus base; they differ for a `target`.
 */
export function blendFromShape(geometry, options) {
  const who = 'blendFromShape';
  checkOptions(who, options, BLEND_OPTIONS);
  const vertexCount = requireShapeGeometry(who, geometry);
  const { shape, factor, add = false, target } = options;
  if (typeof shape !== 'string') throw new TypeError(`${who}: shape must be the name of a shape key: ${geometry.morphTargetNames.join(', ')}.`);
  if (typeof factor !== 'number' || !Number.isFinite(factor) || Math.abs(factor) > MAX_BLEND_FACTOR) {
    throw new RangeError(`${who}: factor was ${factor}; pass a finite number from -${MAX_BLEND_FACTOR} to ${MAX_BLEND_FACTOR} (0 keeps, 1 reaches the shape).`);
  }
  if (typeof add !== 'boolean') throw new TypeError(`${who}: add must be true or false.`);
  const source = geometry.morphTargets[shapeIndex(who, geometry, shape, 'shape')].positions;
  const targetIndex = target === undefined ? -1 : shapeIndex(who, geometry, target, 'target');
  if (target !== undefined && target === shape) throw new RangeError(`${who}: target ${JSON.stringify(target)} is the shape you blend from; pass another shape name or leave target out to write into the base.`);
  const vertices = resolveSelection(who, options.selection, vertexCount);
  const base = geometry.positions;
  const written = targetIndex === -1 ? Float32Array.from(base) : Float32Array.from(geometry.morphTargets[targetIndex].positions);
  for (const vertex of vertices) {
    for (let axis = 0; axis < 3; axis++) {
      const slot = vertex * 3 + axis;
      const baseValue = base[slot];
      const currentOffset = targetIndex === -1 ? 0 : written[slot];
      if (targetIndex !== -1) {
        // Offset space: adding the base first would lose a small offset next to a large coordinate.
        written[slot] = add ? currentOffset + factor * source[slot] : factor === 1 ? source[slot] : currentOffset + factor * (source[slot] - currentOffset);
        continue;
      }
      written[slot] = add ? baseValue + factor * source[slot] : baseValue + factor * (baseValue + source[slot] - baseValue);
    }
  }
  const before = targetIndex === -1 ? base : geometry.morphTargets[targetIndex].positions;
  const changedVertices = vertices.filter(vertex => changedOnVertex(before, written, vertex)).length;
  if (targetIndex === -1) return { geometry: { ...geometry, positions: written, ...refreshedNormals(geometry, written, changedVertices) }, changedVertices };
  const morphTargets = geometry.morphTargets.map((entry, index) => (index === targetIndex ? { ...entry, positions: written } : entry));
  return { geometry: { ...geometry, morphTargets }, changedVertices };
}

/**
 * After an edit of the base, make the selected vertices of the listed shapes (default every shape) agree with the base: their
 * offsets become 0, so each shape's position there equals the new base position. With `propagateDelta: true` the shapes keep their
 * own offset from the base instead, which is what an offset already does, so nothing changes. Returns { geometry, changedVertices, changedShapes }.
 */
export function propagateToShapes(geometry, options) {
  const who = 'propagateToShapes';
  checkOptions(who, options, PROPAGATE_OPTIONS);
  const vertexCount = requireShapeGeometry(who, geometry);
  const { shapes, propagateDelta = false } = options;
  if (typeof propagateDelta !== 'boolean') throw new TypeError(`${who}: propagateDelta must be true or false.`);
  if (shapes !== undefined && (!Array.isArray(shapes) || shapes.length === 0)) {
    throw new TypeError(`${who}: shapes must list shape names (${geometry.morphTargetNames.join(', ')}), or be left out for every shape.`);
  }
  const listed = new Set(shapes === undefined ? geometry.morphTargets.map((_, index) => index) : shapes.map(name => shapeIndex(who, geometry, name, 'shapes entry')));
  const vertices = resolveSelection(who, options.selection, vertexCount);
  if (propagateDelta) return { geometry: { ...geometry }, changedVertices: 0, changedShapes: 0 };
  const touched = new Set();
  let changedShapes = 0;
  const morphTargets = geometry.morphTargets.map((entry, index) => {
    if (!listed.has(index)) return entry;
    const offsets = Float32Array.from(entry.positions);
    let changed = false;
    for (const vertex of vertices) {
      if (offsets[vertex * 3] === 0 && offsets[vertex * 3 + 1] === 0 && offsets[vertex * 3 + 2] === 0) continue;
      offsets.fill(0, vertex * 3, vertex * 3 + 3);
      touched.add(vertex);
      changed = true;
    }
    if (changed) changedShapes++;
    return changed ? { ...entry, positions: offsets } : entry;
  });
  return { geometry: { ...geometry, morphTargets }, changedVertices: touched.size, changedShapes };
}

/**
 * Give the selected vertices a crease (point attribute `crease`, 0 to 10 like the edge crease; 0 clears it). Other vertices keep
 * theirs. Returns { mesh, changedVertices }.
 */
export function setVertexCrease(mesh, options) {
  const who = 'setVertexCrease';
  checkOptions(who, options, CREASE_OPTIONS);
  const { value } = options;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > MAX_CREASE_SHARPNESS) {
    throw new RangeError(`${who}: value was ${value}; pass a number from 0 to ${MAX_CREASE_SHARPNESS} (0 clears the crease; each subdivision level lowers it by 1).`);
  }
  const vertices = resolveSelection(who, options.selection, mesh.vertexCount);
  const column = mesh.attributes.point?.crease;
  const data = column ? Float32Array.from(column.data) : new Float32Array(mesh.vertexCount);
  let changedVertices = 0;
  for (const vertex of vertices) {
    if (data[vertex] !== Math.fround(value)) changedVertices++;
    data[vertex] = value;
  }
  const updated = createMeshData({
    positions: mesh.positions,
    faceOffsets: mesh.faceOffsets,
    cornerVertices: mesh.cornerVertices,
    edgeVertices: mesh.edgeVertices,
    cornerEdges: mesh.cornerEdges,
    attributes: { ...mesh.attributes, point: { ...mesh.attributes.point, crease: { data, size: 1 } } },
  });
  return { mesh: updated, changedVertices };
}
