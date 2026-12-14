import { selectEdges, edgeFaces } from './mesh-bevel.js';
import { selectFaces, countSelected } from './mesh-select.js';
import {
  fillHoles, dissolveFaces, dissolveEdges, dissolveVertices, dissolveLimited, selectVertices,
} from './mesh-dissolve.js';
import { bisectPlane } from './mesh-bisect.js';
import { bridgeEdgeLoops, gridFill } from './mesh-bridge.js';
import { readBridgeOptions, readGridFillOptions, BRIDGE_OPTION_FIELDS, GRID_FILL_OPTION_FIELDS } from './mesh-bridge-options.js';
import { readEdgeSplitOptions, EDGE_SPLIT_OPTION_FIELDS } from './mesh-edgesplit-options.js';
import { makeFace } from './mesh-make-face.js';
import { subdivideEdges, edgeSplitSize } from './mesh-edgesplit.js';
import { knifeCut } from './mesh-knife.js';
import { connectVertices } from './mesh-hard-surface.js';
import { invalidField } from './field-error.js';
import { editField, editInteger, editBoolean, editRuleObject, editEdgeRule } from './mesh-edit-field.js';
import { MAX_SELECTED_ELEMENTS } from './mesh-operations.js';

// The cutting edits as recipe operations: validation of their fields and running them on MeshData. The geometry lives
// in the modules imported above; this file only connects it to the edit log.

export const CUT_OPERATIONS = Object.freeze([
  'fill_holes', 'make_face', 'dissolve_faces', 'dissolve_edges', 'dissolve_verts', 'dissolve_limited',
  'bisect_plane', 'bridge_edge_loops', 'subdivide_edges', 'grid_fill', 'knife_project', 'connect_verts',
]);

const MAX_PATH_POINTS = 256;
export const EDGE_RULE_HINT = 'an edge rule such as { "all": true }, { "angle": 30 }, { "along": [x, y, z] } or { "open": true }';

function booleanField(value, index, label) {
  return editBoolean(value, index, label) ?? false;
}

/** Fill in `normalized` for a cutting edit, throwing a TypeError that names the edit when a field is wrong. */
export function normalizeCutEdit(edit, normalized, index, { finiteNumber, vector }) {
  switch (edit.op) {
    case 'fill_holes':
      if (edit.sides !== undefined) normalized.sides = editInteger(edit.sides, index, 'sides', 3, 4096);
      break;
    case 'make_face':
    case 'connect_verts':
      if (!Array.isArray(edit.vertices) || edit.vertices.length < 2 || edit.vertices.length > MAX_SELECTED_ELEMENTS || !edit.vertices.every(vertex => Number.isInteger(vertex) && vertex >= 0)) {
        throw editField(index, 'vertices', edit.vertices, `an array of 2 to ${MAX_SELECTED_ELEMENTS} different whole vertex indices, such as [0, 1, 2]`);
      }
      normalized.vertices = [...edit.vertices];
      break;
    case 'dissolve_faces':
      break;
    case 'dissolve_edges':
      normalized.edges = editEdgeRule(edit.edges, index, 'edges', EDGE_RULE_HINT);
      if (edit.removeStraight !== undefined) normalized.removeStraight = booleanField(edit.removeStraight, index, 'removeStraight');
      break;
    case 'bridge_edge_loops':
    case 'subdivide_edges':
    case 'grid_fill':
      normalized.edges = editEdgeRule(edit.edges, index, 'edges', EDGE_RULE_HINT);
      break;
    case 'dissolve_verts':
      normalized.verts = editRuleObject(edit.verts, index, 'verts', 'a vertex rule such as { "all": true }, { "vertices": [0, 1] }, { "valence": 2 } or { "inside": { "min": [x, y, z], "max": [x, y, z] } }');
      break;
    case 'dissolve_limited':
      normalized.edges = edit.edges === undefined ? { all: true } : editEdgeRule(edit.edges, index, 'edges', EDGE_RULE_HINT);
      normalized.angle = edit.angle === undefined ? 5 : finiteNumber(edit.angle, index, 'angle', { minimum: 0, maximum: 180 });
      break;
    case 'bisect_plane':
      normalized.point = vector(edit.point, index, 'point');
      normalized.normal = vector(edit.normal, index, 'normal');
      if (normalized.normal.every(component => component === 0)) throw editField(index, 'normal', normalized.normal, 'a direction with at least one nonzero number, such as [0, 0, 1]');
      normalized.distance = edit.distance === undefined ? 1e-4 : finiteNumber(edit.distance, index, 'distance', { minimum: 0, maximum: 1e3 });
      normalized.clearInner = booleanField(edit.clearInner, index, 'clearInner');
      normalized.clearOuter = booleanField(edit.clearOuter, index, 'clearOuter');
      normalized.fill = booleanField(edit.fill, index, 'fill');
      if (normalized.clearInner && normalized.clearOuter) throw editField(index, 'clearOuter', true, 'false when clearInner is true, such as clearOuter false (both together would remove everything)');
      break;
    case 'bridge_edge_loops':
      break;
    case 'knife_project':
      if (!Array.isArray(edit.path) || edit.path.length < 2 || edit.path.length > MAX_PATH_POINTS) {
        throw editField(index, 'path', edit.path, `an array of 2 to ${MAX_PATH_POINTS} points in object space, such as [[0, 0, 0], [1, 0, 0]]`);
      }
      normalized.path = edit.path.map(point => vector(point, index, 'path'));
      normalized.direction = vector(edit.direction, index, 'direction');
      if (normalized.direction.every(component => component === 0)) throw editField(index, 'direction', normalized.direction, 'a direction with at least one nonzero number, such as [0, 0, -1]');
      if (edit.through !== undefined) normalized.through = booleanField(edit.through, index, 'through');
      if (edit.close !== undefined) normalized.close = booleanField(edit.close, index, 'close');
      break;
  }
  if (edit.op === 'bridge_edge_loops') {
    normalized.segments = edit.segments === undefined ? 1 : editInteger(edit.segments, index, 'segments', 1, 64);
    normalized.twistOffset = edit.twistOffset === undefined ? 0 : editInteger(edit.twistOffset, index, 'twistOffset', -4096, 4096);
    copyChecked(edit, normalized, BRIDGE_OPTION_FIELDS, () => readBridgeOptions(edit, normalized.segments, editFailure(index)));
  }
  if (edit.op === 'subdivide_edges') {
    normalized.cuts = edit.cuts === undefined ? 1 : editInteger(edit.cuts, index, 'cuts', 1, 16);
    copyChecked(edit, normalized, EDGE_SPLIT_OPTION_FIELDS, () => readEdgeSplitOptions(edit, editFailure(index)));
  }
  if (edit.op === 'grid_fill') copyChecked(edit, normalized, GRID_FILL_OPTION_FIELDS, () => readGridFillOptions(edit, editFailure(index)));
}

const editFailure = index => (field, value, expected) => editField(index, field, value, expected, RangeError);

// Validate the option fields an edit carries with `check`, then copy the ones that were given.
function copyChecked(edit, normalized, fields, check) {
  check();
  for (const field of fields) {
    if (edit[field] !== undefined) normalized[field] = edit[field];
  }
}

/** Refuse a subdivide_edges that would grow past the limits, before it allocates anything. */
export function checkCutBudget(mesh, edit, limits, index) {
  if (edit.op !== 'subdivide_edges') return;
  const mask = selectEdges(mesh, edit.edges, edgeFaces(mesh));
  const size = edgeSplitSize(mesh, mask, edit.cuts, edit.cornerFill);
  if (size.vertices > limits.maxVertices || size.faces > limits.maxFaces) {
    throw editField(index, 'cuts', edit.cuts, `a number of cuts that keeps the mesh within ${limits.maxVertices} vertices and ${limits.maxFaces} faces (this edit would make up to ${size.vertices} vertices and ${size.faces} faces), such as 1, or select fewer edges`, RangeError);
  }
}

function pickFields(edit, fields) {
  return Object.fromEntries(fields.filter(field => edit[field] !== undefined).map(field => [field, edit[field]]));
}

function edgeMaskOf(mesh, rule) {
  return selectEdges(mesh, rule, edgeFaces(mesh));
}

/** Run a cutting edit. Returns { mesh, result } where result holds the counts to report. */
export function runCutEdit(mesh, edit) {
  switch (edit.op) {
    case 'fill_holes': {
      const outcome = fillHoles(mesh, { sides: edit.sides ?? Infinity, name: edit.name });
      return { mesh: outcome.mesh, result: { filled: outcome.filled, skipped: outcome.skipped } };
    }
    case 'make_face': {
      const outcome = makeFace(mesh, edit.vertices, { name: edit.name });
      return { mesh: outcome.mesh, result: { createdFaces: outcome.createdFaces, splitFaces: outcome.splitFaces } };
    }
    case 'dissolve_faces': {
      const mask = selectFaces(mesh, edit.select);
      if (countSelected(mask) === 0) throw invalidField('select', edit.select, 'a rule that matches at least one face, such as { "all": true } (check tags and counts with mesh_inspect)');
      const outcome = dissolveFaces(mesh, mask, { name: edit.name });
      return { mesh: outcome.mesh, result: { merged: outcome.merged } };
    }
    case 'dissolve_edges': {
      const outcome = dissolveEdges(mesh, edgeMaskOf(mesh, edit.edges), { name: edit.name, removeStraight: edit.removeStraight });
      return { mesh: outcome.mesh, result: { merged: outcome.merged, dissolvedEdges: outcome.dissolvedEdges, ...(edit.removeStraight ? { removedStraight: outcome.removedStraight } : {}) } };
    }
    case 'dissolve_verts': {
      const outcome = dissolveVertices(mesh, selectVertices(mesh, edit.verts), { name: edit.name });
      return { mesh: outcome.mesh, result: { merged: outcome.merged, removedStraight: outcome.removedStraight } };
    }
    case 'dissolve_limited': {
      const outcome = dissolveLimited(mesh, edgeMaskOf(mesh, edit.edges), { angle: edit.angle, name: edit.name });
      return { mesh: outcome.mesh, result: { merged: outcome.merged, removedStraight: outcome.removedStraight } };
    }
    case 'bisect_plane': {
      const outcome = bisectPlane(mesh, edit);
      return { mesh: outcome.mesh, result: { cutFaces: outcome.cutFaces, capped: outcome.capped, unfilled: outcome.unfilled } };
    }
    case 'bridge_edge_loops': {
      const outcome = bridgeEdgeLoops(mesh, edgeMaskOf(mesh, edit.edges), { segments: edit.segments, twist: edit.twistOffset, name: edit.name, ...pickFields(edit, BRIDGE_OPTION_FIELDS) });
      return { mesh: outcome.mesh, result: { loopEdges: outcome.loopEdges, strips: outcome.strips, ...(edit.merge ? { mergedVertices: outcome.mergedVertices } : {}) } };
    }
    case 'subdivide_edges': {
      const outcome = subdivideEdges(mesh, edgeMaskOf(mesh, edit.edges), { cuts: edit.cuts, name: edit.name, ...pickFields(edit, EDGE_SPLIT_OPTION_FIELDS) });
      return { mesh: outcome.mesh, result: { splitEdges: outcome.splitEdges, splitFaces: outcome.splitFaces } };
    }
    case 'grid_fill': {
      const outcome = gridFill(mesh, edgeMaskOf(mesh, edit.edges), { name: edit.name, ...pickFields(edit, GRID_FILL_OPTION_FIELDS) });
      return { mesh: outcome.mesh, result: { loops: outcome.loops } };
    }
    case 'knife_project': {
      const outcome = knifeCut(mesh, edit);
      return { mesh: outcome.mesh, result: { cutFaces: outcome.cutFaces, newVertices: outcome.newVertices } };
    }
    case 'connect_verts': {
      const outcome = connectVertices(mesh, edit.vertices, { name: edit.name });
      return { mesh: outcome.mesh, result: { splitFaces: outcome.splitFaces, insertedVertices: outcome.insertedVertices } };
    }
  }
  throw new TypeError(`Not a cutting edit: ${edit.op}`);
}
