// A path that comes from a drawn curve instead of a list of points: the curve deform modifier, a follow_path constraint and a
// spline IK solver name a node that draws a `curve` geometry (field `curveId`), and the path is read from that curve each time the
// scene builds, so editing the curve moves everything that follows it. The path is the curve's points (not its handles), carried
// through the curve node's transform and its parents'.
import { mat4, vec3 } from 'gl-matrix';
import { invalidField } from './field-error.js';

export const MAX_CURVE_ID_POINTS = 64;

const CURVE_ID_HINT = 'the ID of a node that draws a curve geometry, such as "curve"';

function pointPosition(point) {
  return Array.isArray(point) ? point : point?.position;
}

function curvePointsOf(geometry, label, id) {
  const spline = Array.isArray(geometry.splines) ? geometry.splines : [geometry];
  if (spline.length !== 1) {
    throw invalidField(label, id, `a curve with one spline, since a path follows one; node ${JSON.stringify(id)} draws ${spline.length}. Draw each spline as its own curve geometry`);
  }
  const { points, closed } = spline[0];
  if (!Array.isArray(points)) {
    throw invalidField(label, id, `a curve that lists its points; the curve on node ${JSON.stringify(id)} is defined by a shape or knots, so draw it with the Pen or list its points`);
  }
  const positions = points.map(pointPosition);
  if (positions.length < 2 || positions.length > MAX_CURVE_ID_POINTS) {
    throw invalidField(label, id, `a curve of 2 to ${MAX_CURVE_ID_POINTS} points; node ${JSON.stringify(id)} has ${positions.length}`);
  }
  return { positions, closed: closed === true };
}

function localMatrix(node) {
  return mat4.fromRotationTranslationScale(new Float64Array(16), node.rotation ?? [0, 0, 0, 1], node.translation ?? [0, 0, 0], node.scale ?? [1, 1, 1]);
}

function worldMatrix(nodesById, node) {
  const matrix = localMatrix(node);
  const seen = new Set([node.id]);
  let parent = node.parent === null || node.parent === undefined ? undefined : nodesById.get(node.parent);
  while (parent && !seen.has(parent.id)) {
    seen.add(parent.id);
    mat4.multiply(matrix, localMatrix(parent), matrix);
    parent = parent.parent === null || parent.parent === undefined ? undefined : nodesById.get(parent.parent);
  }
  return matrix;
}

function transformed(matrix, positions) {
  return positions.map(position => Array.from(vec3.transformMat4(new Float64Array(3), position, matrix)));
}

/**
 * The path of the curve node `id` in world space: `{ points, closed }`. Throws when the ID is not a node, the node draws no
 * curve, or the curve cannot give a path.
 */
export function curveWorldPath(recipe, id, label) {
  const nodesById = new Map((recipe.nodes ?? []).map(node => [node.id, node]));
  const node = typeof id === 'string' ? nodesById.get(id) : undefined;
  if (!node) throw invalidField(label, id, `${CURVE_ID_HINT}; this recipe has no node ${JSON.stringify(id)}`);
  const geometry = (recipe.geometries ?? []).find(candidate => candidate.id === node.geometry);
  if (geometry?.type !== 'curve') throw invalidField(label, id, `${CURVE_ID_HINT}; node ${JSON.stringify(id)} draws ${geometry ? `a ${geometry.type} geometry` : 'no geometry'}`);
  const { positions, closed } = curvePointsOf(geometry, label, id);
  return { points: transformed(worldMatrix(nodesById, node), positions), closed };
}

/** The same path with the first point repeated at the end when the curve is closed, for consumers that take an open list. */
export function curveLoopPoints({ points, closed }) {
  return closed ? [...points, points[0]] : points;
}

/** Throws when both ways to give a path are present, or neither. */
export function checkOnePathSource({ curveId, inline, inlineName, label }) {
  if (curveId !== undefined && inline !== undefined) {
    throw invalidField(label, 'both curveId and ' + inlineName, `one of curveId (a curve node) or ${inlineName} (the points), not both`);
  }
  if (curveId !== undefined && (typeof curveId !== 'string' || curveId === '')) {
    throw invalidField(`${label} curveId`, curveId, CURVE_ID_HINT);
  }
}

/** The curve deform edits of a mesh with each `curveId` replaced by the path in the mesh's own space. */
export function resolveCurveEdits(edits, recipe = {}, geometryId) {
  if (!edits.some(edit => edit?.op === 'curve' && edit.curveId !== undefined)) return edits;
  const drawing = (recipe.nodes ?? []).find(node => node.geometry === geometryId);
  const nodesById = new Map((recipe.nodes ?? []).map(node => [node.id, node]));
  const worldToMesh = drawing ? mat4.invert(new Float64Array(16), worldMatrix(nodesById, drawing)) : mat4.create();
  return edits.map((edit, index) => {
    if (edit?.op !== 'curve' || edit.curveId === undefined) return edit;
    const path = curveWorldPath(recipe, edit.curveId, `edits[${index}].curveId`);
    const { curveId, ...rest } = edit;
    return { ...rest, path: transformed(worldToMesh, curveLoopPoints(path)) };
  });
}

/** Motion with follow_path constraints and spline IK solvers that name a curve turned into their points. */
export function resolveMotionCurves(motion, recipe) {
  if (!motion) return motion;
  const constraints = motion.constraints?.map((constraint, position) => {
    if (constraint.curveId === undefined) return constraint;
    const path = curveWorldPath(recipe, constraint.curveId, `Motion constraint ${position} curveId`);
    const { curveId, ...rest } = constraint;
    return { ...rest, points: path.points, closed: path.closed };
  });
  const ik = motion.ik?.map((solver, position) => {
    if (solver.curveId === undefined) return solver;
    const path = curveWorldPath(recipe, solver.curveId, `motion.ik[${position}].curveId`);
    const { curveId, ...rest } = solver;
    return { ...rest, curve: curveLoopPoints(path) };
  });
  return { ...motion, ...(constraints && { constraints }), ...(ik && { ik }) };
}

/** A string that changes when a curve a mesh edit names, or the node that draws that mesh, changes: part of the mesh's cache key. */
export function curveDependencies(meshDefinition, recipe) {
  const named = [...(meshDefinition.edits ?? []), ...(meshDefinition.stack ?? [])].some(edit => edit?.op === 'curve' && edit.curveId !== undefined);
  if (!named || !recipe) return '';
  return JSON.stringify([resolveCurveEdits(meshDefinition.edits ?? [], recipe, meshDefinition.id), resolveCurveEdits(meshDefinition.stack ?? [], recipe, meshDefinition.id)]);
}
