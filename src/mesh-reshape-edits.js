import { selectVertices } from './mesh-dissolve.js';
import { splitEdges, deleteLoose, flattenVertices, circularizeVertices } from './mesh-reshape-more.js';
import { unsubdivideMesh } from './mesh-unsubdivide.js';
import { selectEdges, edgeFaces } from './mesh-bevel.js';
import { selectFaces, countSelected } from './mesh-select.js';
import { invalidField } from './field-error.js';
import { editField, editRuleObject, editEdgeRule, editBoolean, editInteger } from './mesh-edit-field.js';
import { EDGE_RULE_HINT } from './mesh-cut-edits.js';
import { mergeVertices } from './mesh-merge.js';
import { MERGE_TARGETS, MAX_SELECTED_ELEMENTS } from './mesh-operations.js';
import { MAX_CREASE_SHARPNESS } from './mesh-subdivide.js';
import { markEdges, ripElements, slideElements, spinGeometry } from './mesh-hard-surface.js';
import { toSphere, shearVertices, shrinkFatten, randomizeVertices, shadeFaces, duplicateFaces, duplicateSize, repairMesh, SHEAR_AXES, MAX_RANDOMIZE_AMOUNT } from './mesh-small-edits.js';
import { JOIN_COMPARE_NAMES } from './mesh-tris-to-quads-options.js';
import { pokeFaces, dualMesh, trisToQuads, symmetrizeMesh, scaleElements, extrudeEdges } from './mesh-reshape.js';

// The reshaping edits as recipe operations: validation of their fields and running them on MeshData. The geometry
// lives in mesh-reshape.js; this file only connects it to the edit log.

export const RESHAPE_OPERATIONS = Object.freeze(['poke', 'dual', 'tris_to_quads', 'symmetrize', 'scale_elements', 'extrude_edges', 'split_edges', 'delete_loose', 'flatten', 'unsubdivide', 'circularize', 'to_sphere', 'shear', 'shrink_fatten', 'randomize', 'shade_flat', 'shade_smooth', 'duplicate_elements', 'repair', 'merge_verts', 'mark_edge', 'slide', 'rip', 'spin']);

const SYMMETRIZE_SIDES = Object.freeze(['positive', 'negative']);
const MAX_SCALE = 1000;
const VERTEX_RULE_HINT = 'a vertex rule such as { "all": true }, { "vertices": [0, 1] }, { "valence": 4 } or { "inside": { "min": [x, y, z], "max": [x, y, z] } }';

/** Fill in `normalized` for a reshaping edit, throwing a TypeError that names the edit when a field is wrong. */
export function normalizeReshapeEdit(edit, normalized, index, { finiteNumber, vector }) {
  switch (edit.op) {
    case 'poke':
      normalized.offset = edit.offset === undefined ? 0 : finiteNumber(edit.offset, index, 'offset');
      if (edit.relative !== undefined && typeof edit.relative !== 'boolean') throw editField(index, 'relative', edit.relative, 'true or false');
      normalized.relative = edit.relative ?? false;
      break;
    case 'tris_to_quads':
      normalized.angle = edit.angle === undefined ? 40 : finiteNumber(edit.angle, index, 'angle', { minimum: 0, maximum: 180 });
      if (edit.shapeAngle !== undefined) normalized.shapeAngle = finiteNumber(edit.shapeAngle, index, 'shapeAngle', { minimum: 0, maximum: 180 });
      for (const flag of JOIN_COMPARE_NAMES) {
        if (edit[flag] === undefined) continue;
        if (typeof edit[flag] !== 'boolean') throw editField(index, flag, edit[flag], 'true or false');
        normalized[flag] = edit[flag];
      }
      break;
    case 'symmetrize':
      if (edit.axis !== undefined && !['x', 'y', 'z'].includes(edit.axis)) throw editField(index, 'axis', edit.axis, 'one of "x", "y", "z"');
      normalized.axis = edit.axis ?? 'x';
      if (edit.keep !== undefined && !SYMMETRIZE_SIDES.includes(edit.keep)) throw editField(index, 'keep', edit.keep, `one of ${SYMMETRIZE_SIDES.map(side => `"${side}"`).join(', ')}`);
      normalized.keep = edit.keep ?? 'positive';
      normalized.distance = edit.distance === undefined ? 1e-4 : finiteNumber(edit.distance, index, 'distance', { minimum: 0, maximum: 1 });
      break;
    case 'scale_elements':
      normalized.scale = finiteNumber(edit.scale, index, 'scale', { minimum: 0, maximum: MAX_SCALE, exclusiveMinimum: true });
      break;
    case 'split_edges':
      normalized.edges = editEdgeRule(edit.edges, index, 'edges', EDGE_RULE_HINT);
      break;
    case 'flatten':
      normalized.verts = editRuleObject(edit.verts, index, 'verts', VERTEX_RULE_HINT);
      if (edit.normal !== undefined) {
        normalized.normal = vector(edit.normal, index, 'normal');
        if (normalized.normal.every(component => component === 0)) throw editField(index, 'normal', edit.normal, 'a direction that is not all zeros, such as [0, 1, 0]');
      }
      normalized.factor = edit.factor === undefined ? 1 : finiteNumber(edit.factor, index, 'factor', { minimum: 0, maximum: 1 });
      break;
    case 'circularize':
      normalized.verts = editRuleObject(edit.verts, index, 'verts', VERTEX_RULE_HINT);
      normalized.factor = edit.factor === undefined ? 1 : finiteNumber(edit.factor, index, 'factor', { minimum: 0, maximum: 1 });
      if (edit.regular !== undefined && typeof edit.regular !== 'boolean') throw editField(index, 'regular', edit.regular, 'true or false');
      normalized.regular = edit.regular ?? true;
      break;
    case 'to_sphere':
      normalized.verts = editRuleObject(edit.verts, index, 'verts', VERTEX_RULE_HINT);
      normalized.factor = edit.factor === undefined ? 1 : finiteNumber(edit.factor, index, 'factor', { minimum: 0, maximum: 1 });
      break;
    case 'shear':
      normalized.verts = editRuleObject(edit.verts, index, 'verts', VERTEX_RULE_HINT);
      for (const field of ['axis', 'along']) {
        if (!SHEAR_AXES.includes(edit[field])) throw editField(index, field, edit[field], 'one of "x", "y", "z" (axis moves, along is the axis it leans with)');
        normalized[field] = edit[field];
      }
      if (normalized.axis === normalized.along) throw editField(index, 'along', edit.along, 'a different axis than axis, such as axis "x" with along "y"');
      normalized.factor = finiteNumber(edit.factor, index, 'factor', { minimum: -100, maximum: 100 });
      if (edit.pivot !== undefined) normalized.pivot = vector(edit.pivot, index, 'pivot');
      break;
    case 'shrink_fatten':
      normalized.verts = editRuleObject(edit.verts, index, 'verts', VERTEX_RULE_HINT);
      normalized.distance = finiteNumber(edit.distance, index, 'distance', { minimum: -MAX_SCALE, maximum: MAX_SCALE });
      normalized.even = editBoolean(edit.even, index, 'even') ?? false;
      break;
    case 'randomize':
      normalized.verts = editRuleObject(edit.verts, index, 'verts', VERTEX_RULE_HINT);
      normalized.amount = finiteNumber(edit.amount, index, 'amount', { minimum: 0, maximum: MAX_RANDOMIZE_AMOUNT });
      normalized.seed = edit.seed === undefined ? 0 : editInteger(edit.seed, index, 'seed', 0, 4294967295);
      normalized.alongNormals = editBoolean(edit.alongNormals, index, 'alongNormals');
      break;
    case 'duplicate_elements':
      normalized.offset = edit.offset === undefined ? [0, 0, 0] : vector(edit.offset, index, 'offset');
      break;
    case 'merge_verts':
      if (!Array.isArray(edit.vertices) || edit.vertices.length < 2 || edit.vertices.length > MAX_SELECTED_ELEMENTS || !edit.vertices.every(vertex => Number.isInteger(vertex) && vertex >= 0)) {
        throw editField(index, 'vertices', edit.vertices, `an array of 2 to ${MAX_SELECTED_ELEMENTS} different whole vertex indices in pick order, such as [4, 7]`);
      }
      normalized.vertices = [...edit.vertices];
      if (edit.at !== undefined && !MERGE_TARGETS.includes(edit.at)) throw editField(index, 'at', edit.at, `one of ${MERGE_TARGETS.map(target => `"${target}"`).join(', ')}`);
      normalized.at = edit.at ?? 'center';
      break;
    case 'extrude_edges':
      normalized.edges = editEdgeRule(edit.edges, index, 'edges', EDGE_RULE_HINT);
      normalized.offset = vector(edit.offset, index, 'offset');
      break;
    case 'mark_edge':
      normalized.edges = editEdgeRule(edit.edges, index, 'edges', EDGE_RULE_HINT);
      if (edit.seam === undefined && edit.sharp === undefined && edit.crease === undefined && edit.bevelWeight === undefined) {
        throw editField(index, 'seam', undefined, 'at least one of seam, sharp, crease or bevelWeight');
      }
      if (edit.seam !== undefined) normalized.seam = editBoolean(edit.seam, index, 'seam');
      if (edit.sharp !== undefined) normalized.sharp = editBoolean(edit.sharp, index, 'sharp');
      if (edit.crease !== undefined) normalized.crease = finiteNumber(edit.crease, index, 'crease', { minimum: 0, maximum: MAX_CREASE_SHARPNESS });
      if (edit.bevelWeight !== undefined) normalized.bevelWeight = finiteNumber(edit.bevelWeight, index, 'bevelWeight', { minimum: 0, maximum: 1 });
      break;
    case 'slide': {
      if ((edit.edges === undefined) === (edit.verts === undefined)) {
        throw editField(index, 'edges', edit.edges, 'exactly one of edges or verts');
      }
      if (edit.edges !== undefined) normalized.edges = editEdgeRule(edit.edges, index, 'edges', EDGE_RULE_HINT);
      else normalized.verts = editRuleObject(edit.verts, index, 'verts', VERTEX_RULE_HINT);
      const clamp = edit.clamp === undefined ? true : editBoolean(edit.clamp, index, 'clamp');
      normalized.clamp = clamp;
      const limit = clamp ? 1 : 10;
      normalized.factor = finiteNumber(edit.factor, index, 'factor', { minimum: -limit, maximum: limit });
      if (edit.even !== undefined) normalized.even = editBoolean(edit.even, index, 'even');
      if (edit.flipped !== undefined) normalized.flipped = editBoolean(edit.flipped, index, 'flipped');
      break;
    }
    case 'rip':
      if ((edit.edges === undefined) === (edit.verts === undefined)) {
        throw editField(index, 'edges', edit.edges, 'exactly one of edges or verts');
      }
      if (edit.edges !== undefined) normalized.edges = editEdgeRule(edit.edges, index, 'edges', EDGE_RULE_HINT);
      else normalized.verts = editRuleObject(edit.verts, index, 'verts', VERTEX_RULE_HINT);
      normalized.offset = edit.offset === undefined ? [0, 0, 0] : vector(edit.offset, index, 'offset');
      normalized.fill = editBoolean(edit.fill, index, 'fill') ?? false;
      break;
    case 'spin':
      if (edit.edges !== undefined && edit.select !== undefined) {
        throw editField(index, 'edges', edit.edges, 'left out when select is given (pass select or edges, not both)');
      }
      if (edit.edges !== undefined) {
        normalized.edges = editEdgeRule(edit.edges, index, 'edges', EDGE_RULE_HINT);
      }
      normalized.center = edit.center === undefined ? [0, 0, 0] : vector(edit.center, index, 'center');
      normalized.axis = edit.axis === undefined ? [0, 1, 0] : vector(edit.axis, index, 'axis');
      if (normalized.axis.every(component => component === 0)) {
        throw editField(index, 'axis', edit.axis, 'a nonzero axis, such as [0, 1, 0]');
      }
      normalized.angle = edit.angle === undefined ? 360 : finiteNumber(edit.angle, index, 'angle', { minimum: -3600, maximum: 3600 });
      if (Math.abs(normalized.angle) <= 1e-9) {
        throw editField(index, 'angle', edit.angle, 'a nonzero angle in degrees, such as 360 or 90');
      }
      normalized.steps = edit.steps === undefined ? 12 : editInteger(edit.steps, index, 'steps', 1, 256);
      normalized.dupli = editBoolean(edit.dupli, index, 'dupli') ?? false;
      normalized.autoMerge = editBoolean(edit.autoMerge, index, 'autoMerge') ?? true;
      break;
  }
}

/** Refuse an extrude_edges that would grow past the limits, before it allocates anything. */
export function checkReshapeBudget(mesh, edit, limits, index) {
  if (edit.op === 'poke') {
    const mask = selectFaces(mesh, edit.select);
    let corners = 0;
    for (let face = 0; face < mesh.faceCount; face++) {
      if (mask[face]) corners += mesh.faceOffsets[face + 1] - mesh.faceOffsets[face];
    }
    const faces = mesh.faceCount - countSelected(mask) + corners;
    if (faces > limits.maxFaces) {
      throw editField(index, 'select', edit.select, `a rule that keeps the mesh within ${limits.maxFaces} faces (this edit would make ${faces}), such as { "tag": "top" }`, RangeError);
    }
  }
  if (edit.op === 'duplicate_elements') {
    const size = duplicateSize(mesh, selectFaces(mesh, edit.select));
    if (mesh.faceCount + size.faces > limits.maxFaces || mesh.vertexCount + size.vertices > limits.maxVertices) {
      throw editField(index, 'select', edit.select, `a rule that keeps the mesh within ${limits.maxVertices} vertices and ${limits.maxFaces} faces (this edit would add ${size.vertices} vertices and ${size.faces} faces), such as { "tag": "top" }`, RangeError);
    }
  }
  if (edit.op === 'split_edges') {
    const edges = countSelected(selectEdges(mesh, edit.edges, edgeFaces(mesh)));
    if (mesh.vertexCount + edges * 2 > limits.maxVertices) {
      throw editField(index, 'edges', edit.edges, `a rule that keeps the mesh within ${limits.maxVertices} vertices (this edit would add up to ${edges * 2}), such as { "angle": 30 }`, RangeError);
    }
  }
  if (edit.op === 'extrude_edges') {
    const edges = countSelected(selectEdges(mesh, edit.edges, edgeFaces(mesh)));
    if (mesh.faceCount + edges > limits.maxFaces || mesh.vertexCount + edges * 2 > limits.maxVertices) {
      throw editField(index, 'edges', edit.edges, `a rule that keeps the mesh within ${limits.maxVertices} vertices and ${limits.maxFaces} faces (this edit would add up to ${edges * 2} vertices and ${edges} faces), such as { "open": true }`, RangeError);
    }
  }
}

function faceMaskOf(mesh, rule) {
  const mask = selectFaces(mesh, rule);
  if (countSelected(mask) === 0) throw invalidField('select', rule, 'a rule that matches at least one face, such as { "all": true } (check tags and counts with mesh_inspect)');
  return mask;
}

/** Run a reshaping edit. Returns { mesh, result } where result holds the counts to report. */
export function runReshapeEdit(mesh, edit, limits) {
  switch (edit.op) {
    case 'poke': {
      const outcome = pokeFaces(mesh, faceMaskOf(mesh, edit.select), { offset: edit.offset, relative: edit.relative, name: edit.name });
      return { mesh: outcome.mesh, result: { pokedFaces: outcome.pokedFaces } };
    }
    case 'dual': {
      const outcome = dualMesh(mesh, { name: edit.name });
      return { mesh: outcome.mesh, result: { dualVertices: outcome.dualVertices, dualFaces: outcome.dualFaces } };
    }
    case 'tris_to_quads': {
      const outcome = trisToQuads(mesh, faceMaskOf(mesh, edit.select), edit);
      return { mesh: outcome.mesh, result: { joinedPairs: outcome.joinedPairs } };
    }
    case 'symmetrize': {
      const outcome = symmetrizeMesh(mesh, { axis: edit.axis, keep: edit.keep, distance: edit.distance, name: edit.name });
      return { mesh: outcome.mesh, result: { removedFaces: outcome.removedFaces } };
    }
    case 'scale_elements': {
      const outcome = scaleElements(mesh, faceMaskOf(mesh, edit.select), { scale: edit.scale });
      return { mesh: outcome.mesh, result: { movedVertices: outcome.movedVertices, islands: outcome.islands } };
    }
    case 'extrude_edges': {
      const outcome = extrudeEdges(mesh, selectEdges(mesh, edit.edges, edgeFaces(mesh)), { offset: edit.offset, name: edit.name });
      return { mesh: outcome.mesh, result: { extrudedEdges: outcome.extrudedEdges } };
    }
    case 'split_edges': {
      const outcome = splitEdges(mesh, selectEdges(mesh, edit.edges, edgeFaces(mesh)));
      return { mesh: outcome.mesh, result: { splitEdges: outcome.splitEdges, addedVertices: outcome.addedVertices } };
    }
    case 'merge_verts': {
      const outcome = mergeVertices(mesh, edit.vertices, { at: edit.at });
      return { mesh: outcome.mesh, result: { mergedVertices: outcome.mergedVertices, removedFaces: outcome.removedFaces } };
    }
    case 'delete_loose': {
      const outcome = deleteLoose(mesh);
      return { mesh: outcome.mesh, result: { removedVertices: outcome.removedVertices } };
    }
    case 'flatten': {
      const outcome = flattenVertices(mesh, selectVertices(mesh, edit.verts), { normal: edit.normal, factor: edit.factor });
      return { mesh: outcome.mesh, result: { flattenedVertices: outcome.flattenedVertices } };
    }
    case 'to_sphere': {
      const outcome = toSphere(mesh, selectVertices(mesh, edit.verts), { factor: edit.factor });
      return { mesh: outcome.mesh, result: { movedVertices: outcome.movedVertices } };
    }
    case 'shear': {
      const outcome = shearVertices(mesh, selectVertices(mesh, edit.verts), edit);
      return { mesh: outcome.mesh, result: { shearedVertices: outcome.shearedVertices } };
    }
    case 'shrink_fatten': {
      const outcome = shrinkFatten(mesh, selectVertices(mesh, edit.verts), edit);
      return { mesh: outcome.mesh, result: { movedVertices: outcome.movedVertices } };
    }
    case 'randomize': {
      const outcome = randomizeVertices(mesh, selectVertices(mesh, edit.verts), edit);
      return { mesh: outcome.mesh, result: { movedVertices: outcome.movedVertices } };
    }
    case 'shade_flat':
    case 'shade_smooth': {
      const outcome = shadeFaces(mesh, faceMaskOf(mesh, edit.select), { smooth: edit.op === 'shade_smooth' });
      return { mesh: outcome.mesh, result: { shadedFaces: outcome.shadedFaces } };
    }
    case 'duplicate_elements': {
      const outcome = duplicateFaces(mesh, faceMaskOf(mesh, edit.select), { offset: edit.offset, name: edit.name });
      return { mesh: outcome.mesh, result: { duplicatedFaces: outcome.duplicatedFaces, addedVertices: outcome.addedVertices } };
    }
    case 'repair':
      return repairMesh(mesh);
    case 'unsubdivide': {
      const outcome = unsubdivideMesh(mesh);
      return { mesh: outcome.mesh, result: { coarseFaces: outcome.coarseFaces, removedVertices: outcome.removedVertices } };
    }
    case 'circularize': {
      const outcome = circularizeVertices(mesh, selectVertices(mesh, edit.verts), { factor: edit.factor, regular: edit.regular });
      return { mesh: outcome.mesh, result: { circularizedVertices: outcome.circularizedVertices } };
    }
    case 'mark_edge': {
      const outcome = markEdges(mesh, selectEdges(mesh, edit.edges, edgeFaces(mesh)), edit);
      return { mesh: outcome.mesh, result: { markedEdges: outcome.markedEdges } };
    }
    case 'slide': {
      const outcome = slideElements(mesh, {
        edgeMask: edit.edges ? selectEdges(mesh, edit.edges, edgeFaces(mesh)) : undefined,
        vertexMask: edit.verts ? selectVertices(mesh, edit.verts) : undefined,
        factor: edit.factor,
        clamp: edit.clamp,
        even: edit.even,
        flipped: edit.flipped,
      });
      return { mesh: outcome.mesh, result: { movedVertices: outcome.movedVertices } };
    }
    case 'rip': {
      const outcome = ripElements(mesh, {
        edgeMask: edit.edges ? selectEdges(mesh, edit.edges, edgeFaces(mesh)) : undefined,
        vertexMask: edit.verts ? selectVertices(mesh, edit.verts) : undefined,
        offset: edit.offset,
        fill: edit.fill,
        name: edit.name,
      });
      return { mesh: outcome.mesh, result: { rippedVertices: outcome.rippedVertices, addedFaces: outcome.addedFaces } };
    }
    case 'spin': {
      const outcome = spinGeometry(mesh, {
        faceMask: edit.edges ? undefined : faceMaskOf(mesh, edit.select),
        edgeMask: edit.edges ? selectEdges(mesh, edit.edges, edgeFaces(mesh)) : undefined,
        center: edit.center,
        axis: edit.axis,
        angle: edit.angle,
        steps: edit.steps,
        dupli: edit.dupli,
        autoMerge: edit.autoMerge,
        name: edit.name,
        maxVertices: limits?.maxVertices,
        maxFaces: limits?.maxFaces,
      });
      return { mesh: outcome.mesh, result: { steps: outcome.steps, addedFaces: outcome.addedFaces } };
    }
  }
  throw new TypeError(`Not a reshaping edit: ${edit.op}`);
}
