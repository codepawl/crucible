// Studio edit mode: pick vertices, edges and faces of a mesh geometry on its cage and move them with the move handles. It
// loads on the first Tab (studio.js imports it on demand), so the core entry carries none of it.
//
// A move is written as one entry of the mesh edit log (`edit-mesh`), so undo, save and agents see what the person did:
// a `translate` of faces when the moved vertices are exactly the vertices of some faces, else a `translate` of `verts`
// (`MAX_SELECTED_ELEMENTS` vertices). The log holds at most `MAX_LOG_ENTRIES` entries.
import { mat4 } from 'gl-matrix';
import { gatherRenderPositions } from './mesh-render.js';
import { meshEditSourceOf } from './agent-mesh.js';
import { roundVector } from './studio-controller.js';
import { isLiveGeometry, unmarkLiveGeometry } from './live-geometry.js';
import { updatePartVertices } from './update-part-vertices.js';
import { edgeLoop, edgeRing, faceLoop, growSelection, selectLinked, shrinkSelection } from './mesh-select-topology.js';
import { DEFAULT_MAX_FALLOFF_VISITS, spatialFalloffWeights } from './mesh-ops.js';
import { proportionalCirclePath } from './studio-proportional.js';
import { MAX_SELECTED_ELEMENTS } from './mesh-operations.js';
import { FACE_TOOLS, MAX_LOG_ENTRIES, PICK_FACES_FIRST, faceToolAmount, faceToolEdit, faceToolFrame, faceToolTargets, roundAmount } from './studio-mesh-tool.js';
import { CONVERTIBLE_PRIMITIVES, meshGeometryOfPrimitive, planOwnMesh } from './studio-own-mesh.js';
import { evaluateModifierPreview, modifierPreviewState, previewNormalsOf, previewPartForCage } from './studio-modifier-cage.js';
import { buildEditSnapSources } from './studio-snapping.js';
import { createBevelLoopTools } from './studio-mesh-bevel-loop.js';
import { wholeGeometryOfParts } from './mesh-material-slots.js';
import { applyEditModeFaceMaterial, buildSeeThroughParts, selectedFaceSlotsState } from './studio-material-slots.js';
import {
  edgesOfSelection,
  facesInsideVertexSet,
  planMeshBridge,
  planMeshConnectVerts,
  planMeshCrease,
  planMeshDeleteFaces,
  planMeshDeleteLoose,
  planMeshDissolve,
  planMeshFill,
  planMeshFlipNormals,
  planMeshGridFill,
  planMeshKnife,
  planMeshMakeFace,
  planMeshMarkEdge,
  planMeshMerge,
  planMeshMergeByDistance,
  planMeshRecalcNormals,
  planMeshRip,
  planMeshSlide,
  planMeshSubdivide,
  planMeshSymmetrize,
  planMeshTransform,
  verticesOfSelection,
} from './studio-mesh-tools.js';

export {
  MAX_LOG_ENTRIES,
  meshGeometryOfPrimitive,
  planMeshBridge,
  planMeshConnectVerts,
  planMeshCrease,
  planMeshDeleteFaces,
  planMeshDeleteLoose,
  planMeshDissolve,
  planMeshFill,
  planMeshFlipNormals,
  planMeshGridFill,
  planMeshKnife,
  planMeshMakeFace,
  planMeshMarkEdge,
  planMeshMerge,
  planMeshMergeByDistance,
  planMeshRecalcNormals,
  planMeshRip,
  planMeshSlide,
  planMeshSubdivide,
  planMeshSymmetrize,
  planMeshTransform,
  previewNormalsOf,
  verticesOfSelection,
};

export const MESH_SELECTION_MODES = Object.freeze(['vertex', 'edge', 'face']);
export const MAX_MASK_VERTICES = MAX_SELECTED_ELEMENTS;
// The cage of a larger mesh is not drawn, as the selection outline of Studio is not.
export const CAGE_TRIANGLE_BUDGET = 64_000;
const VERTEX_PICK_RADIUS_PIXELS = 14;
const EDGE_PICK_RADIUS_PIXELS = 10;
const SVG_NAMESPACE = 'http://www.w3.org/2000/svg';

const NEEDS_A_MESH = 'Edit mode needs a mesh geometry or a shape of the Add menu.';
const TOO_MANY_SEEDS = `Proportional editing moves at most ${MAX_SELECTED_ELEMENTS} vertices that are not whole faces; select fewer, or whole faces.`;
const LOG_IS_FULL = `This mesh already has ${MAX_LOG_ENTRIES} edits, the most one mesh holds, so it cannot take another move.`;
const LOG_IS_FULL_FOR_TOOL = `This mesh already has ${MAX_LOG_ENTRIES} edits, the most one mesh holds, so it cannot take an extrude or an inset.`;
const LOG_IS_FULL_FOR_EDIT = `This mesh already has ${MAX_LOG_ENTRIES} edits, the most one mesh holds, so it cannot take a dissolve or a merge.`;
const TOO_MANY_VERTICES = `Moving more than ${MAX_MASK_VERTICES} vertices that are not whole faces is not possible yet; select whole faces or fewer vertices.`;
const MESH_CHANGED = 'Edit mode ended because this object uses a different mesh now.';
// Circle select (C): the brush is in screen pixels, the wheel changes it by a factor per notch, and it stays between sessions.
export const CIRCLE_BRUSH_DEFAULT_PIXELS = 25;
export const CIRCLE_BRUSH_MIN_PIXELS = 4;
export const CIRCLE_BRUSH_MAX_PIXELS = 400;
// How much of the surface stays drawn while the see-through view is on.
export const SEE_THROUGH_SURFACE_OPACITY = 0.1;
const CIRCLE_BRUSH_STEP_FACTOR = 1.15;
// A wheel step is 100 pixels of travel; a line is a third of a notch and a page is three notches (the wheel's deltaMode).
const WHEEL_PIXELS_PER_STEP = 100;
const WHEEL_PIXELS_PER_LINE = WHEEL_PIXELS_PER_STEP / 3;
const WHEEL_PIXELS_PER_PAGE = WHEEL_PIXELS_PER_STEP * 3;
const WHEEL_DELTA_LINE = 1;
const WHEEL_DELTA_PAGE = 2;
const CIRCLE_SELECT_HINT = 'Circle select: drag to select, middle drag or Shift to deselect, wheel to resize, right click or Esc to leave.';
const EDIT_MODE_HINT = 'Edit mode: pick a vertex, edge or face.';
const TOO_LARGE_TO_DRAW = `This mesh has more than ${CAGE_TRIANGLE_BUDGET.toLocaleString('en-US')} triangles, so only the selection is drawn.`;

/**
 * The log entry that moves `vertices` of `mesh` by `localDelta`: a face `translate` when the vertices are exactly those of
 * some faces, else a `translate` over `{ vertices }`. With a `falloff` ({ radius, curve }, proportional editing) the same
 * rule carries the falloff field. Throws a sentence that says why when the move cannot be written.
 */
export function planMeshMove(mesh, vertices, localDelta, falloff = null) {
  const offset = roundVector(localDelta);
  const vertexSet = new Set(vertices);
  const { faces, covered } = facesInsideVertexSet(mesh, vertexSet);
  const falloffField = falloff ? { falloff: { radius: falloff.radius, curve: falloff.curve } } : {};
  if (faces.length > 0 && covered.size === vertexSet.size) {
    return { op: 'translate', select: { faces }, offset, ...falloffField };
  }
  if (falloff) {
    if (vertexSet.size > MAX_SELECTED_ELEMENTS) throw new RangeError(TOO_MANY_SEEDS);
    const sortedSeeds = [...vertexSet].sort((first, second) => first - second);
    return { op: 'translate', verts: { vertices: sortedSeeds }, offset, ...falloffField };
  }
  if (vertexSet.size > MAX_MASK_VERTICES) throw new RangeError(TOO_MANY_VERTICES);
  const sorted = [...vertexSet].sort((first, second) => first - second);
  return { op: 'translate', verts: { vertices: sorted }, offset };
}

function transformPoint(matrix, x, y, z) {
  return [
    matrix[0] * x + matrix[4] * y + matrix[8] * z + matrix[12],
    matrix[1] * x + matrix[5] * y + matrix[9] * z + matrix[13],
    matrix[2] * x + matrix[6] * y + matrix[10] * z + matrix[14],
  ];
}

function transformDirection(matrix, x, y, z) {
  return [
    matrix[0] * x + matrix[4] * y + matrix[8] * z,
    matrix[1] * x + matrix[5] * y + matrix[9] * z,
    matrix[2] * x + matrix[6] * y + matrix[10] * z,
  ];
}

function distanceToSegmentSquared(pointX, pointY, startX, startY, endX, endY) {
  const directionX = endX - startX;
  const directionY = endY - startY;
  const lengthSquared = directionX * directionX + directionY * directionY;
  const along = lengthSquared === 0 ? 0 : Math.max(0, Math.min(1, ((pointX - startX) * directionX + (pointY - startY) * directionY) / lengthSquared));
  const nearestX = startX + directionX * along;
  const nearestY = startY + directionY * along;
  return (pointX - nearestX) ** 2 + (pointY - nearestY) ** 2;
}

// Moller-Trumbore: the distance along the ray to the triangle, or null.
function rayTriangleDistance(origin, direction, cornerA, cornerB, cornerC) {
  const edgeOne = [cornerB[0] - cornerA[0], cornerB[1] - cornerA[1], cornerB[2] - cornerA[2]];
  const edgeTwo = [cornerC[0] - cornerA[0], cornerC[1] - cornerA[1], cornerC[2] - cornerA[2]];
  const pVector = [direction[1] * edgeTwo[2] - direction[2] * edgeTwo[1], direction[2] * edgeTwo[0] - direction[0] * edgeTwo[2], direction[0] * edgeTwo[1] - direction[1] * edgeTwo[0]];
  const determinant = edgeOne[0] * pVector[0] + edgeOne[1] * pVector[1] + edgeOne[2] * pVector[2];
  if (Math.abs(determinant) < 1e-12) return null;
  const toOrigin = [origin[0] - cornerA[0], origin[1] - cornerA[1], origin[2] - cornerA[2]];
  const u = (toOrigin[0] * pVector[0] + toOrigin[1] * pVector[1] + toOrigin[2] * pVector[2]) / determinant;
  if (u < 0 || u > 1) return null;
  const qVector = [toOrigin[1] * edgeOne[2] - toOrigin[2] * edgeOne[1], toOrigin[2] * edgeOne[0] - toOrigin[0] * edgeOne[2], toOrigin[0] * edgeOne[1] - toOrigin[1] * edgeOne[0]];
  const v = (direction[0] * qVector[0] + direction[1] * qVector[1] + direction[2] * qVector[2]) / determinant;
  if (v < 0 || u + v > 1) return null;
  const distance = (edgeTwo[0] * qVector[0] + edgeTwo[1] * qVector[1] + edgeTwo[2] * qVector[2]) / determinant;
  return distance > 0 ? distance : null;
}


function triangleCountOf(mesh) {
  let triangles = 0;
  for (let face = 0; face < mesh.faceCount; face += 1) {
    triangles += Math.max(0, mesh.faceOffsets[face + 1] - mesh.faceOffsets[face] - 2);
  }
  return triangles;
}

function logsShareTheirPrefix(first, second) {
  const shared = Math.min(first.length, second.length);
  for (let index = 0; index < shared; index += 1) {
    if (first[index] !== second[index]) return false;
  }
  return true;
}

/**
 * The edit mode of one Studio: `enter()` on the selected node, pick with `pick()`, move with the handles of the
 * controller (this editor installs an element session on it), `leave()`. `updatePart` writes a drag preview into the GPU
 * buffers of the part; `getRenderer` returns the renderer it needs, or null for a headless Studio (the cage still moves).
 */
export function createMeshEditor({ controller, announce = () => {}, getRenderer = () => null, updatePart = updatePartVertices, proportional = null, maxFalloffVisits = DEFAULT_MAX_FALLOFF_VISITS } = {}) {
  let state = null;
  let drag = null;
  let previewRevision = 0;
  // True while this editor writes its own entry: the mesh it reads back has the same topology, so the pick stays.
  let writingOwnEntry = false;
  // True from entering edit mode until the first pick selects something: the hint goes away with that pick.
  let hintShowing = false;
  // Circle select: null when off, else where the brush circle is drawn (centre is null until the pointer is over the viewport).
  let circle = null;
  let brushRadius = CIRCLE_BRUSH_DEFAULT_PIXELS;
  // See-through is view state: it outlives one edit session, and while it is on every element counts as reachable.
  let seeThrough = false;
  // Box select: `armed` from the key until one rectangle is dragged; `rectangle` is the one being dragged, in pixels, or null.
  let boxArmed = false;
  let boxRectangle = null;
  let wheelTravel = 0;
  const bevelLoop = createBevelLoopTools({
    getState: () => state,
    isBusy: () => drag !== null || bevelLoop.active,
    controller,
    announce,
    getRenderer,
    getSeeThrough: () => seeThrough,
    writeEntry: edit => writeEntry(edit),
    projectCage: () => projectCage(),
    faceUnderPointer: (pixelX, pixelY) => faceUnderPointer(pixelX, pixelY),
    faceBehindPointer: (pixelX, pixelY) => faceBehindPointer(pixelX, pixelY),
    nearestEdge: (pixelX, pixelY, projected) => nearestEdge(pixelX, pixelY, projected),
    nearestEdgeOfFace: (face, pixelX, pixelY, projected) => nearestEdgeOfFace(face, pixelX, pixelY, projected),
    transformPoint,
  });
  const isBusy = () => drag !== null || bevelLoop.active;

  function refuse(message) {
    announce(message);
    return { ok: false, message };
  }

  function geometrySpecOf(recipe, nodeId) {
    const node = recipe.nodes.find(candidate => candidate.id === nodeId);
    return recipe.geometries?.find(candidate => candidate.id === node?.geometry) ?? null;
  }

  // What a person can do instead is in each sentence: edit mode runs on a mesh, or on a shape of the Add menu that turns into one.
  function kindOfObjectWithoutGeometry(recipe, nodeId) {
    const node = recipe.nodes.find(candidate => candidate.id === nodeId);
    if (!node) return recipe.lights?.some(light => light.id === nodeId) ? 'a light' : 'not an object of the scene';
    if (node.asset) return 'an imported file';
    if (recipe.nodes.some(candidate => candidate.parent === nodeId)) return 'a group';
    return 'an empty object';
  }

  function refusalFor(geometrySpec, recipe, nodeId) {
    if (!geometrySpec) return `This object is ${kindOfObjectWithoutGeometry(recipe, nodeId)}, which has no mesh to edit. Select a shape or a mesh.`;
    if (geometrySpec.type === 'text') return 'Text cannot be edited as a mesh yet. Change its words in the properties panel, or add a shape from the Mesh group.';
    if (geometrySpec.type !== 'mesh' && !CONVERTIBLE_PRIMITIVES.has(geometrySpec.type)) return NEEDS_A_MESH;
    return null;
  }

  function loadCage(nodeId, selectedBefore) {
    const geometrySpec = geometrySpecOf(controller.exportRecipe(), nodeId);
    const refusal = refusalFor(geometrySpec, controller.exportRecipe(), nodeId);
    if (refusal) return refusal;
    if (geometrySpec.type !== 'mesh') return NEEDS_A_MESH;
    const parts = controller.scene.parts.filter(candidate => candidate.name === nodeId);
    const part = parts[0];
    const source = part ? meshEditSourceOf(part.geometry) : null;
    if (!source) return NEEDS_A_MESH;
    const mesh = source.mesh;
    const previous = state;
    const edits = geometrySpec.edits ?? [];
    state = {
      nodeId,
      geometryId: geometrySpec.id,
      editCount: edits.length,
      logEntries: edits.map(entry => JSON.stringify(entry)),
      part,
      parts,
      mesh,
      positions: Float32Array.from(mesh.positions),
      renderVertexSource: source.renderVertexSource,
      ...modifierPreviewState(geometrySpec, part, source.renderVertexSource),
      tooLarge: triangleCountOf(mesh) > CAGE_TRIANGLE_BUDGET,
      mode: previous?.mode ?? 'face',
      selected: new Set(),
    };
    // A pick is a number in this mesh, so it stays only while the cage has the same counts and the two logs agree up to the
    // shorter one: an undo or a redo of a move keeps it, an edit that replaced an entry may have renumbered everything.
    const sameMesh = previous && previous.nodeId === nodeId && previous.geometryId === geometrySpec.id
      && previous.mesh.vertexCount === mesh.vertexCount && previous.mesh.edgeCount === mesh.edgeCount && previous.mesh.faceCount === mesh.faceCount;
    state.ghostParts = previous?.parts?.length === parts.length && previous.parts.every((entry, index) => entry === parts[index]) ? previous.ghostParts : null;
    state.ghostPart = state.ghostParts?.[0] ?? null;
    showSurface();
    if (sameMesh && (writingOwnEntry || logsShareTheirPrefix(previous.logEntries, state.logEntries))) state.selected = new Set(selectedBefore);
    return null;
  }

  // The geometry of the node becomes a mesh of its own before the first edit, in one scene change (one undo step).
  function giveNodeItsOwnMesh(nodeId) {
    const { operations } = planOwnMesh(controller.exportRecipe(), nodeId);
    if (operations.length > 0) controller.applyImportOperations(operations, { detail: { kind: 'topology', nodeId } });
  }

  // The mesh the node would become on Tab, or null: Studio loads the code that builds it before it calls enter().
  function conversionOf(nodeId) {
    return meshGeometryOfPrimitive(geometrySpecOf(controller.exportRecipe(), nodeId));
  }

  function enter() {
    if (state) return { ok: true };
    const nodeId = controller.selectedNodeId;
    if (!nodeId) return refuse('Select a mesh to edit it.');
    const recipe = controller.exportRecipe();
    const refusal = refusalFor(geometrySpecOf(recipe, nodeId), recipe, nodeId);
    if (refusal) return refuse(refusal);
    giveNodeItsOwnMesh(nodeId);
    const loadFailure = loadCage(nodeId, []);
    if (loadFailure) return refuse(loadFailure);
    controller.setTool('translate');
    controller.setElementSession(session);
    if (state.tooLarge) {
      announce(TOO_LARGE_TO_DRAW);
    } else {
      announce(EDIT_MODE_HINT);
      hintShowing = true;
    }
    return { ok: true };
  }

  function leave() {
    if (!state) return;
    hintShowing = false;
    circle = null;
    endBoxSelect();
    // The controller drag goes first, through the session, so the cage, the buffers and the pointer state are put back.
    if (controller.dragging) controller.cancelGizmoDrag();
    bevelLoop.cancel();
    cancelDrag();
    state = null;
    controller.setElementSession(null);
  }

  // The surface of the edited part is drawn faint while see-through is on, so the far side shows through it. Parts are frozen
  // and the scene never changes: Studio draws this copy of the part in its place (`partsToDraw`), so nothing reaches the
  // recipe or the undo history.
  function showSurface() {
    if (!state) return;
    if (!seeThrough) {
      state.ghostParts = null;
      state.ghostPart = null;
    } else if (!state.ghostParts) {
      state.ghostParts = buildSeeThroughParts(state.parts, SEE_THROUGH_SURFACE_OPACITY);
      state.ghostPart = state.ghostParts[0] ?? null;
    }
    state.previewPart = state.previewGeometry ? previewPartForCage(state.part, state.ghostPart, state.previewGeometry) : null;
  }

  /** The parts Studio draws: the same list, with the edited part replaced by a live bevel or modifier preview or faint surface. */
  function partsToDraw(parts) {
    const previewed = bevelLoop.partsToDraw(parts);
    if (previewed) return previewed;
    if (!state) return parts;
    if (state.previewPart) {
      const slotParts = new Set(state.parts);
      return parts.flatMap(candidate => (candidate === state.part ? [state.previewPart] : slotParts.has(candidate) ? [] : [candidate]));
    }
    if (!state.ghostParts) return parts;
    const replacements = new Map(state.parts.map((candidate, index) => [candidate, state.ghostParts[index]]));
    return parts.map(candidate => replacements.get(candidate) ?? candidate);
  }

  /** Turns the see-through view on or off. Returns the new value. It changes how the cage draws and what a pick reaches, never the mesh. */
  function setSeeThrough(enabled) {
    if (typeof enabled !== 'boolean') {
      throw new TypeError(`Pass true or false to turn see-through on or off, not ${String(enabled)}.`);
    }
    seeThrough = enabled;
    showSurface();
    return seeThrough;
  }

  function selectedVertices() {
    const vertices = new Set();
    if (!state) return vertices;
    const { mesh } = state;
    for (const element of state.selected) {
      if (state.mode === 'vertex') {
        vertices.add(element);
      } else if (state.mode === 'edge') {
        vertices.add(mesh.edgeVertices[element * 2]);
        vertices.add(mesh.edgeVertices[element * 2 + 1]);
      } else {
        for (let corner = mesh.faceOffsets[element]; corner < mesh.faceOffsets[element + 1]; corner += 1) vertices.add(mesh.cornerVertices[corner]);
      }
    }
    return vertices;
  }

  // The selection follows a change of mode through its vertices: an edge or a face stays selected when all its vertices are.
  function setMode(mode) {
    if (!MESH_SELECTION_MODES.includes(mode)) {
      throw new RangeError(`Unknown selection mode "${String(mode)}"; use one of ${MESH_SELECTION_MODES.join(', ')}.`);
    }
    if (!state || state.mode === mode || isBusy()) return;
    const vertices = selectedVertices();
    const { mesh } = state;
    const converted = new Set();
    if (mode === 'vertex') {
      for (const vertex of vertices) converted.add(vertex);
    } else if (mode === 'edge') {
      for (let edge = 0; edge < mesh.edgeCount; edge += 1) {
        if (vertices.has(mesh.edgeVertices[edge * 2]) && vertices.has(mesh.edgeVertices[edge * 2 + 1])) converted.add(edge);
      }
    } else {
      for (const face of facesInsideVertexSet(mesh, vertices).faces) converted.add(face);
    }
    state.mode = mode;
    state.selected = converted;
    controller.setTool('translate');
  }

  function clearSelection() {
    if (!state || state.selected.size === 0) return false;
    state.selected = new Set();
    controller.setTool('translate');
    return true;
  }

  function noteSelectionChanged() {
    controller.setTool('translate');
    if (hintShowing && state.selected.size > 0) {
      hintShowing = false;
      announce('');
    }
  }

  /** Alt+A: nothing selected, in any mode. True when something was selected. */
  function selectNone() {
    return clearSelection();
  }

  /** Ctrl+I: every element of the current mode that was not selected becomes selected, and the selected ones are not. */
  function invertSelection() {
    if (!state || isBusy()) return false;
    const { mesh } = state;
    const count = state.mode === 'vertex' ? mesh.vertexCount : state.mode === 'edge' ? mesh.edgeCount : mesh.faceCount;
    const inverted = new Set();
    for (let element = 0; element < count; element += 1) {
      if (!state.selected.has(element)) inverted.add(element);
    }
    state.selected = inverted;
    noteSelectionChanged();
    return true;
  }

  /** C: the brush. Returns false outside edit mode or in the middle of a drag. */
  function beginCircleSelect() {
    if (!state || isBusy()) return false;
    if (circle) return true;
    endBoxSelect();
    circle = { centre: null };
    wheelTravel = 0;
    hintShowing = false;
    announce(CIRCLE_SELECT_HINT);
    return true;
  }

  function endCircleSelect() {
    if (!circle) return false;
    circle = null;
    wheelTravel = 0;
    announce('');
    return true;
  }

  /**
   * The wheel as the page reports it: the travel is summed, so a trackpad swipe and a mouse wheel of the same distance
   * resize alike. One step per 100 pixels up (bigger) or down (smaller); the remainder waits for the next event and a turn around drops it.
   */
  function wheelCircleBrush(deltaY, deltaMode = 0) {
    if (!Number.isFinite(deltaY) || deltaY === 0) return brushRadius;
    const pixelsPerUnit = deltaMode === WHEEL_DELTA_PAGE ? WHEEL_PIXELS_PER_PAGE : deltaMode === WHEEL_DELTA_LINE ? WHEEL_PIXELS_PER_LINE : 1;
    const travel = -deltaY * pixelsPerUnit;
    if (Math.sign(travel) !== Math.sign(wheelTravel)) wheelTravel = 0;
    wheelTravel += travel;
    const steps = Math.trunc(wheelTravel / WHEEL_PIXELS_PER_STEP);
    if (steps === 0) return brushRadius;
    wheelTravel -= steps * WHEEL_PIXELS_PER_STEP;
    return resizeCircleBrush(steps);
  }

  /** The wheel: one notch up (steps > 0) makes the brush bigger, one down smaller; the result stays inside the brush limits. */
  function resizeCircleBrush(steps) {
    if (!Number.isFinite(steps)) {
      throw new RangeError(`Resize the brush by a finite number of wheel steps, not ${String(steps)}.`);
    }
    const resized = brushRadius * CIRCLE_BRUSH_STEP_FACTOR ** steps;
    brushRadius = Math.min(CIRCLE_BRUSH_MAX_PIXELS, Math.max(CIRCLE_BRUSH_MIN_PIXELS, Math.round(resized)));
    return brushRadius;
  }

  function moveCircle(pixelX, pixelY) {
    if (circle) circle.centre = { x: pixelX, y: pixelY };
  }

  // The brush reaches only what faces the camera.
  function circleHits(pixelX, pixelY) {
    const projected = projectCage();
    const { mesh } = state;
    const radiusSquared = brushRadius ** 2;
    const hits = [];
    if (state.mode === 'vertex') {
      for (let vertex = 0; vertex < mesh.vertexCount; vertex += 1) {
        if (!projected.visible[vertex] || !projected.nearVertex[vertex]) continue;
        if ((projected.screenX[vertex] - pixelX) ** 2 + (projected.screenY[vertex] - pixelY) ** 2 <= radiusSquared) hits.push(vertex);
      }
    } else if (state.mode === 'edge') {
      for (let edge = 0; edge < mesh.edgeCount; edge += 1) {
        const start = mesh.edgeVertices[edge * 2];
        const end = mesh.edgeVertices[edge * 2 + 1];
        if (!projected.nearEdge[edge] || !projected.visible[start] || !projected.visible[end]) continue;
        const distance = distanceToSegmentSquared(pixelX, pixelY, projected.screenX[start], projected.screenY[start], projected.screenX[end], projected.screenY[end]);
        if (distance <= radiusSquared) hits.push(edge);
      }
    } else {
      for (let face = 0; face < mesh.faceCount; face += 1) {
        if (projected.nearFace[face] && faceTouchesCircle(face, projected, pixelX, pixelY, radiusSquared)) hits.push(face);
      }
    }
    return hits;
  }

  // A face is under the brush when the circle overlaps its drawn polygon: an edge within reach, or the circle centre inside it.
  function faceTouchesCircle(face, projected, pixelX, pixelY, radiusSquared) {
    const { mesh } = state;
    const first = mesh.faceOffsets[face];
    const end = mesh.faceOffsets[face + 1];
    let inside = false;
    for (let corner = first; corner < end; corner += 1) {
      const current = mesh.cornerVertices[corner];
      const following = mesh.cornerVertices[corner + 1 < end ? corner + 1 : first];
      if (!projected.visible[current] || !projected.visible[following]) return false;
      const currentX = projected.screenX[current];
      const currentY = projected.screenY[current];
      const followingX = projected.screenX[following];
      const followingY = projected.screenY[following];
      if (distanceToSegmentSquared(pixelX, pixelY, currentX, currentY, followingX, followingY) <= radiusSquared) return true;
      const crossesRay = (currentY > pixelY) !== (followingY > pixelY);
      if (crossesRay && pixelX < ((followingX - currentX) * (pixelY - currentY)) / (followingY - currentY) + currentX) inside = !inside;
    }
    return inside;
  }

  /** One dab of the brush at a pixel: every element of the mode under it joins the selection, or leaves it with `deselect`. Returns how many changed. */
  function paintCircle(pixelX, pixelY, { deselect = false } = {}) {
    if (!state || !circle || isBusy()) return 0;
    circle.centre = { x: pixelX, y: pixelY };
    let changed = 0;
    for (const element of circleHits(pixelX, pixelY)) {
      if (deselect) {
        if (state.selected.delete(element)) changed += 1;
      } else if (!state.selected.has(element)) {
        state.selected.add(element);
        changed += 1;
      }
    }
    if (changed > 0) noteSelectionChanged();
    return changed;
  }

  function projectCage() {
    const project = controller.worldPointProjector();
    const matrix = state.part.matrix;
    const vertexCount = state.mesh.vertexCount;
    const screenX = new Float32Array(vertexCount);
    const screenY = new Float32Array(vertexCount);
    const visible = new Uint8Array(vertexCount);
    const { nearVertex, nearEdge, nearFace } = nearSideOf();
    for (let vertex = 0; vertex < vertexCount; vertex += 1) {
      const world = transformPoint(matrix, state.positions[vertex * 3], state.positions[vertex * 3 + 1], state.positions[vertex * 3 + 2]);
      const point = project(world);
      screenX[vertex] = point.x;
      screenY[vertex] = point.y;
      visible[vertex] = point.visible ? 1 : 0;
    }
    return { screenX, screenY, visible, nearVertex, nearEdge, nearFace };
  }

  // A vertex or an edge is on the far side when every face that uses it faces away from the camera; with see-through on, nothing is.
  function nearSideOf() {
    const { mesh, positions } = state;
    const nearVertex = new Uint8Array(mesh.vertexCount);
    const nearEdge = new Uint8Array(mesh.edgeCount);
    const nearFace = new Uint8Array(mesh.faceCount);
    const inverse = mat4.invert(mat4.create(), state.part.matrix);
    if (!inverse || seeThrough) {
      nearVertex.fill(1);
      nearEdge.fill(1);
      nearFace.fill(1);
      return { nearVertex, nearEdge, nearFace };
    }
    const camera = controller.viewCamera;
    const eye = transformPoint(inverse, ...camera.eye);
    const forward = transformDirection(inverse, camera.target[0] - camera.eye[0], camera.target[1] - camera.eye[1], camera.target[2] - camera.eye[2]);
    const orthographic = camera.projection === 'orthographic';
    const mirrored = mat4.determinant(state.part.matrix) < 0;
    for (let face = 0; face < mesh.faceCount; face += 1) {
      const first = mesh.faceOffsets[face];
      const end = mesh.faceOffsets[face + 1];
      let normalX = 0;
      let normalY = 0;
      let normalZ = 0;
      for (let corner = first; corner < end; corner += 1) {
        const current = mesh.cornerVertices[corner] * 3;
        const following = mesh.cornerVertices[corner + 1 < end ? corner + 1 : first] * 3;
        normalX += (positions[current + 1] - positions[following + 1]) * (positions[current + 2] + positions[following + 2]);
        normalY += (positions[current + 2] - positions[following + 2]) * (positions[current] + positions[following]);
        normalZ += (positions[current] - positions[following]) * (positions[current + 1] + positions[following + 1]);
      }
      const anchor = mesh.cornerVertices[first] * 3;
      const towardX = orthographic ? -forward[0] : eye[0] - positions[anchor];
      const towardY = orthographic ? -forward[1] : eye[1] - positions[anchor + 1];
      const towardZ = orthographic ? -forward[2] : eye[2] - positions[anchor + 2];
      const facing = normalX * towardX + normalY * towardY + normalZ * towardZ;
      if (mirrored ? facing >= 0 : facing <= 0) continue;
      nearFace[face] = 1;
      for (let corner = first; corner < end; corner += 1) {
        nearVertex[mesh.cornerVertices[corner]] = 1;
        nearEdge[mesh.cornerEdges[corner]] = 1;
      }
    }
    return { nearVertex, nearEdge, nearFace };
  }

  function beginBoxSelect() {
    if (!state || isBusy()) return false;
    circle = null;
    boxArmed = true;
    return true;
  }

  function endBoxSelect() {
    if (boxArmed) announce('');
    boxArmed = false;
    boxRectangle = null;
  }

  /** The rectangle being dragged, drawn until the pointer lets go; null takes it away. */
  function previewBox(rectangle) {
    if (boxArmed) boxRectangle = rectangle;
  }

  /**
   * Selects every element of the mode that lies wholly inside the rectangle (pixels, any two opposite corners). A far-side element
   * joins only while see-through is on. `additive` keeps the current selection. Returns how many elements are selected afterwards.
   */
  function selectInRectangle(firstX, firstY, secondX, secondY, { additive = false } = {}) {
    if (!state || isBusy()) return 0;
    for (const value of [firstX, firstY, secondX, secondY]) {
      if (!Number.isFinite(value)) throw new RangeError(`Pass the rectangle as four finite pixel values, not ${String(value)}.`);
    }
    const left = Math.min(firstX, secondX);
    const right = Math.max(firstX, secondX);
    const top = Math.min(firstY, secondY);
    const bottom = Math.max(firstY, secondY);
    const projected = projectCage();
    const { mesh } = state;
    const inside = vertex => projected.visible[vertex] 
      && projected.screenX[vertex] >= left && projected.screenX[vertex] <= right && projected.screenY[vertex] >= top && projected.screenY[vertex] <= bottom;
    const hits = [];
    if (state.mode === 'vertex') {
      for (let vertex = 0; vertex < mesh.vertexCount; vertex += 1) {
        if (projected.nearVertex[vertex] && inside(vertex)) hits.push(vertex);
      }
    } else if (state.mode === 'edge') {
      for (let edge = 0; edge < mesh.edgeCount; edge += 1) {
        if (projected.nearEdge[edge] && inside(mesh.edgeVertices[edge * 2]) && inside(mesh.edgeVertices[edge * 2 + 1])) hits.push(edge);
      }
    } else {
      for (let face = 0; face < mesh.faceCount; face += 1) {
        if (!projected.nearFace[face]) continue;
        let wholly = true;
        for (let corner = mesh.faceOffsets[face]; corner < mesh.faceOffsets[face + 1]; corner += 1) wholly = wholly && inside(mesh.cornerVertices[corner]);
        if (wholly) hits.push(face);
      }
    }
    state.selected = additive ? new Set([...state.selected, ...hits]) : new Set(hits);
    noteSelectionChanged();
    return state.selected.size;
  }

  function nearestVertex(pixelX, pixelY, projected) {
    const best = { near: null, far: null };
    const bestDistance = { near: VERTEX_PICK_RADIUS_PIXELS ** 2, far: VERTEX_PICK_RADIUS_PIXELS ** 2 };
    for (let vertex = 0; vertex < state.mesh.vertexCount; vertex += 1) {
      if (!projected.visible[vertex]) continue;
      const distance = (projected.screenX[vertex] - pixelX) ** 2 + (projected.screenY[vertex] - pixelY) ** 2;
      const side = projected.nearVertex[vertex] ? 'near' : 'far';
      if (distance < bestDistance[side]) {
        bestDistance[side] = distance;
        best[side] = vertex;
      }
    }
    return best.near ?? best.far;
  }

  function nearestEdge(pixelX, pixelY, projected) {
    const best = { near: null, far: null };
    const bestDistance = { near: EDGE_PICK_RADIUS_PIXELS ** 2, far: EDGE_PICK_RADIUS_PIXELS ** 2 };
    const { edgeVertices } = state.mesh;
    for (let edge = 0; edge < state.mesh.edgeCount; edge += 1) {
      const start = edgeVertices[edge * 2];
      const end = edgeVertices[edge * 2 + 1];
      if (!projected.visible[start] || !projected.visible[end]) continue;
      const distance = distanceToSegmentSquared(pixelX, pixelY, projected.screenX[start], projected.screenY[start], projected.screenX[end], projected.screenY[end]);
      const side = projected.nearEdge[edge] ? 'near' : 'far';
      if (distance < bestDistance[side]) {
        bestDistance[side] = distance;
        best[side] = edge;
      }
    }
    return best.near ?? best.far;
  }

  function faceUnderPointer(pixelX, pixelY) {
    const ray = controller.screenRay(pixelX, pixelY);
    const inverse = mat4.invert(mat4.create(), state.part.matrix);
    if (!inverse) return null;
    const origin = transformPoint(inverse, ...ray.origin);
    const direction = transformDirection(inverse, ...ray.direction);
    const { mesh, positions } = state;
    const cornerPoint = corner => {
      const vertex = mesh.cornerVertices[corner];
      return [positions[vertex * 3], positions[vertex * 3 + 1], positions[vertex * 3 + 2]];
    };
    let best = null;
    let bestDistance = Infinity;
    for (let face = 0; face < mesh.faceCount; face += 1) {
      const first = mesh.faceOffsets[face];
      const anchor = cornerPoint(first);
      for (let corner = first + 1; corner + 1 < mesh.faceOffsets[face + 1]; corner += 1) {
        const distance = rayTriangleDistance(origin, direction, anchor, cornerPoint(corner), cornerPoint(corner + 1));
        if (distance !== null && distance < bestDistance) {
          bestDistance = distance;
          best = face;
        }
      }
    }
    return best;
  }

  // With see-through on, a click reaches every face drawn under the pointer, front or back: the one whose centre is nearest wins.
  function faceBehindPointer(pixelX, pixelY) {
    const projected = projectCage();
    const { mesh } = state;
    let best = null;
    let bestDistance = Infinity;
    for (let face = 0; face < mesh.faceCount; face += 1) {
      if (!faceTouchesCircle(face, projected, pixelX, pixelY, 0)) continue;
      const first = mesh.faceOffsets[face];
      const end = mesh.faceOffsets[face + 1];
      let centreX = 0;
      let centreY = 0;
      for (let corner = first; corner < end; corner += 1) {
        centreX += projected.screenX[mesh.cornerVertices[corner]];
        centreY += projected.screenY[mesh.cornerVertices[corner]];
      }
      const distance = (centreX / (end - first) - pixelX) ** 2 + (centreY / (end - first) - pixelY) ** 2;
      if (distance < bestDistance) {
        bestDistance = distance;
        best = face;
      }
    }
    return best;
  }

  /** Picks the element of the current mode under the pixel; `additive` (Shift) toggles it, a click on nothing clears. */
  function pick(pixelX, pixelY, { additive = false } = {}) {
    if (!state || isBusy()) return null;
    const { hit } = elementUnderPointer(pixelX, pixelY);
    if (hit === null) {
      if (!additive) state.selected = new Set();
    } else if (!additive) {
      state.selected = new Set([hit]);
    } else if (state.selected.has(hit)) {
      state.selected.delete(hit);
    } else {
      state.selected.add(hit);
    }
    controller.setTool('translate');
    if (hintShowing && state.selected.size > 0) {
      hintShowing = false;
      announce('');
    }
    return hit;
  }

  // The element of the current mode under the pixel, as pick() finds it, with the projected cage the hit was found on.
  function elementUnderPointer(pixelX, pixelY) {
    const projected = projectCage();
    if (state.mode === 'face') {
      return { hit: seeThrough ? faceBehindPointer(pixelX, pixelY) : faceUnderPointer(pixelX, pixelY), projected };
    }
    const hit = state.mode === 'vertex' ? nearestVertex(pixelX, pixelY, projected) : nearestEdge(pixelX, pixelY, projected);
    return { hit, projected };
  }

  // The edge of a face whose screen segment is nearest the pixel.
  function nearestEdgeOfFace(face, pixelX, pixelY, projected) {
    const { mesh } = state;
    let best = mesh.cornerEdges[mesh.faceOffsets[face]];
    let bestDistance = Infinity;
    for (let corner = mesh.faceOffsets[face]; corner < mesh.faceOffsets[face + 1]; corner += 1) {
      const edge = mesh.cornerEdges[corner];
      const start = mesh.edgeVertices[edge * 2];
      const end = mesh.edgeVertices[edge * 2 + 1];
      const distance = distanceToSegmentSquared(pixelX, pixelY, projected.screenX[start], projected.screenY[start], projected.screenX[end], projected.screenY[end]);
      if (distance < bestDistance) {
        bestDistance = distance;
        best = edge;
      }
    }
    return best;
  }

  // The next edge round a quad, which a face ring crosses instead of the nearest one; any other face has only its nearest.
  function neighbouringEdgeOfFace(face, edge) {
    const { mesh } = state;
    const first = mesh.faceOffsets[face];
    if (mesh.faceOffsets[face + 1] - first !== 4) return edge;
    for (let offset = 0; offset < 4; offset += 1) {
      if (mesh.cornerEdges[first + offset] === edge) return mesh.cornerEdges[first + (offset + 1) % 4];
    }
    return edge;
  }

  function verticesOfEdges(edges) {
    const vertices = new Set();
    for (const edge of edges) {
      vertices.add(state.mesh.edgeVertices[edge * 2]);
      vertices.add(state.mesh.edgeVertices[edge * 2 + 1]);
    }
    return [...vertices];
  }

  function applySelection(elements, additive) {
    state.selected = additive ? new Set([...state.selected, ...elements]) : new Set(elements);
    noteSelectionChanged();
  }

  /**
   * Alt+click: the loop under the pixel. An edge (or a vertex, by its edges) picks the loop of the nearest edge; a face picks the band of faces
   * that crosses the edge nearest the pixel. `ring` (Ctrl+Alt+click) picks the ring of edges, or in face mode the band across
   * the next edge round the face. Returns how many elements are selected, or null when nothing is under the pixel.
   */
  function pickLoop(pixelX, pixelY, { ring = false, additive = false } = {}) {
    if (!state || isBusy()) return null;
    const { mesh } = state;
    let found = null;
    if (state.mode === 'face') {
      const { hit, projected } = elementUnderPointer(pixelX, pixelY);
      if (hit !== null) {
        const nearest = nearestEdgeOfFace(hit, pixelX, pixelY, projected);
        found = faceLoop(mesh, hit, ring ? neighbouringEdgeOfFace(hit, nearest) : nearest);
      }
    } else {
      const projected = projectCage();
      const edge = nearestEdge(pixelX, pixelY, projected);
      if (edge !== null) {
        const edges = ring ? edgeRing(mesh, edge) : edgeLoop(mesh, edge);
        found = state.mode === 'vertex' ? verticesOfEdges(edges) : edges;
      }
    }
    if (found === null) {
      if (!additive) state.selected = new Set();
      return null;
    }
    applySelection(found, additive);
    return found.length;
  }

  /** L: everything joined to the element under the pixel joins the selection. Returns how many are selected, or null when nothing is there. */
  function selectLinkedAt(pixelX, pixelY) {
    if (!state || isBusy()) return null;
    const { hit } = elementUnderPointer(pixelX, pixelY);
    if (hit === null) return null;
    applySelection(selectLinked(state.mesh, state.mode, [hit]), true);
    return state.selected.size;
  }

  /** Ctrl+L: everything joined to the selection joins it. Returns how many are selected. */
  function selectLinkedFromSelection() {
    if (!state || isBusy() || state.selected.size === 0) return 0;
    applySelection(selectLinked(state.mesh, state.mode, [...state.selected]), false);
    return state.selected.size;
  }

  /** One step of adjacency outward (direction 1) or inward (direction -1) in the current mode. Returns how many are selected. */
  function stepSelection(direction) {
    if (!state || isBusy() || state.selected.size === 0) return 0;
    const step = direction > 0 ? growSelection : shrinkSelection;
    applySelection(step(state.mesh, state.mode, [...state.selected]), false);
    return state.selected.size;
  }

  function selectionCentreWorld() {
    const vertices = selectedVertices();
    if (vertices.size === 0) return null;
    const sum = [0, 0, 0];
    for (const vertex of vertices) {
      for (let axis = 0; axis < 3; axis += 1) sum[axis] += state.positions[vertex * 3 + axis];
    }
    return transformPoint(state.part.matrix, sum[0] / vertices.size, sum[1] / vertices.size, sum[2] / vertices.size);
  }

  /** The mean of the picked vertices in the object's own space, or null when nothing is picked. */
  function selectionCentreLocal() {
    const vertices = selectedVertices();
    if (!state || vertices.size === 0) return null;
    const sum = [0, 0, 0];
    for (const vertex of vertices) {
      for (let axis = 0; axis < 3; axis += 1) sum[axis] += state.positions[vertex * 3 + axis];
    }
    return sum.map(component => component / vertices.size);
  }

  function writePreview() {
    if (!drag.previewing) return;
    if (state.stackedPreview) {
      try {
        state.previewGeometry = evaluateModifierPreview(state);
        state.previewPart = previewPartForCage(state.part, state.ghostPart, state.previewGeometry);
        previewRevision += 1;
      } catch {
        drag.previewing = false;
      }
      return;
    }
    try {
      gatherRenderPositions({ positions: state.positions }, state.renderVertexSource, drag.renderPositions);
      previewNormalsOf(wholeGeometryOfParts(state.parts).indices, drag.renderPositions, drag.renderNormals);
      for (const candidate of state.ghostParts ?? state.parts) updatePart(getRenderer(), candidate, drag.renderPositions, drag.renderNormals);
    } catch {
      // A part the renderer cannot rewrite in place (skinned, morphed, LOD) keeps its look; only the cage moves.
      drag.previewing = false;
    }
  }

  function restoreDraggedPositions() {
    const { vertices, basePositions } = drag;
    vertices.forEach((vertex, slot) => {
      for (let axis = 0; axis < 3; axis += 1) state.positions[vertex * 3 + axis] = basePositions[slot * 3 + axis];
    });
    if (state.previewGeometry) {
      state.previewGeometry = null;
      state.previewPart = null;
      previewRevision += 1;
    }
    if (drag.previewing && !state.stackedPreview) {
      try {
        for (const candidate of state.ghostParts ?? state.parts) updatePart(getRenderer(), candidate, drag.originalRenderPositions, drag.originalRenderNormals);
      } catch {
        drag.previewing = false;
      }
    }
    // The preview marked the geometry live (its values change in place); its values are final again, so caches may measure it.
    if (!drag.wasLive && !state.stackedPreview) for (const candidate of state.parts) unmarkLiveGeometry(candidate.geometry);
  }

  function cancelDrag() {
    if (!drag) return;
    restoreDraggedPositions();
    drag = null;
  }

  // The vertices a move changes with their weights (1 for the picked ones, the falloff curve for the ones around them), and where
  // each of them stands before the move.
  function dragTargets(seeds, falloff) {
    let vertices = seeds;
    let weights = null;
    if (falloff) {
      const weightOf = spatialFalloffWeights(state.positions, state.mesh.vertexCount, new Set(seeds), falloff, { maxFalloffVisits });
      vertices = [...weightOf.keys()];
      weights = Float32Array.from(weightOf.values());
    }
    const basePositions = new Float32Array(vertices.length * 3);
    vertices.forEach((vertex, slot) => {
      for (let axis = 0; axis < 3; axis += 1) basePositions[slot * 3 + axis] = state.positions[vertex * 3 + axis];
    });
    return { vertices, weights, basePositions };
  }

  function beginDrag() {
    if (!state) throw new RangeError('Enter edit mode before moving the selection.');
    const vertices = [...selectedVertices()];
    if (vertices.length === 0) throw new RangeError('Pick a vertex, edge or face to move first.');
    if (state.editCount >= MAX_LOG_ENTRIES) throw new RangeError(LOG_IS_FULL);
    const falloff = proportional?.falloff() ?? null;
    // Refused here, before the pointer moves: a finished drag is never thrown away.
    planMeshMove(state.mesh, vertices, [0, 0, 0], falloff);
    drag = createDrag(vertices, falloff);
  }

  // What a held change keeps to put the cage and the drawn surface back: where each vertex stood, and the buffers of the preview.
  function createDrag(vertices, falloff) {
    const bufferPreview = !state.stackedPreview && state.previewable && getRenderer() !== null;
    const previewing = state.stackedPreview ? state.previewable : bufferPreview;
    return {
      seeds: vertices,
      falloff,
      ...dragTargets(vertices, falloff),
      localDelta: [0, 0, 0],
      worldDelta: [0, 0, 0],
      previewing,
      wasLive: isLiveGeometry(state.part.geometry),
      renderPositions: bufferPreview ? new Float32Array(state.part.geometry.positions.length) : null,
      renderNormals: bufferPreview ? new Float32Array(state.part.geometry.normals.length) : null,
      originalRenderPositions: bufferPreview ? Float32Array.from(state.part.geometry.positions) : null,
      originalRenderNormals: bufferPreview ? Float32Array.from(state.part.geometry.normals) : null,
    };
  }

  function moveDrag(worldDelta) {
    if (!drag) return;
    // The edit is in the geometry's own space, so the world move goes through the inverse of the node's matrix: rotation and
    // any non-uniform scale included.
    const inverse = mat4.invert(mat4.create(), state.part.matrix);
    if (!inverse) return;
    const localDelta = transformDirection(inverse, worldDelta[0], worldDelta[1], worldDelta[2]);
    drag.localDelta = localDelta;
    drag.worldDelta = worldDelta;
    drag.vertices.forEach((vertex, slot) => {
      const weight = drag.weights ? drag.weights[slot] : 1;
      for (let axis = 0; axis < 3; axis += 1) state.positions[vertex * 3 + axis] = drag.basePositions[slot * 3 + axis] + localDelta[axis] * weight;
    });
    writePreview();
  }

  function finishDrag(changed) {
    if (!drag) return;
    const { seeds, falloff, localDelta } = drag;
    restoreDraggedPositions();
    drag = null;
    // A move below the rounding step would be an entry that moves nothing and takes one of the 64 slots.
    if (!changed || roundVector(localDelta).every(component => component === 0)) return;
    try {
      writeEntry(planMeshMove(state.mesh, seeds, localDelta, falloff));
    } catch (error) {
      announce(error);
    }
  }

  // One entry of the edit log, as one scene change (one undo step); the cage is read again after it.
  function writeEntry(edit) {
    const { nodeId, geometryId } = state;
    writingOwnEntry = true;
    try {
      controller.applyImportOperations([{ type: 'edit-mesh', geometry: geometryId, edits: [edit] }], { detail: { kind: 'topology', nodeId } });
    } finally {
      refresh();
      writingOwnEntry = false;
    }
  }

  // The topology edits of the Delete and Merge menus: the selection goes in as one entry. The pick is gone after it, because
  // the numbers of the old mesh mean nothing in the new one.
  function runTopologyEdit(plan, done) {
    if (!state) return refuse('Enter edit mode before dissolving or merging.');
    if (isBusy()) return refuse('Let go of the move before dissolving or merging.');
    if (state.editCount >= MAX_LOG_ENTRIES) return refuse(LOG_IS_FULL_FOR_EDIT);
    try {
      writeEntry(plan());
    } catch (error) {
      return refuse(error.message);
    }
    announce(done);
    return { ok: true };
  }

  /** Dissolves the selection as "vertices", "edges" or "faces" (the Delete menu): one undo step. */
  function dissolve(kind) {
    return runTopologyEdit(() => planMeshDissolve(state.mesh, state.mode, state.selected, kind), `Dissolved ${kind}`);
  }

  /** Merges the selected vertices at "center", "first", "last" or "collapse" (the Merge menu): one undo step. */
  function merge(at) {
    return runTopologyEdit(() => planMeshMerge(state.mesh, state.mode, state.selected, at), `Merged the vertices ${at === 'collapse' ? 'by collapse' : `at ${at}`}`);
  }

  /** Makes a face from 3+ picked vertices or splits a shared face with an edge between 2 picked vertices (F): one undo step. */
  function makeFace() {
    return runTopologyEdit(() => planMeshMakeFace(state.mesh, state.mode, state.selected), 'Created face or edge');
  }

  /** Fills the selected boundary loop or caps all open boundaries when nothing is picked: one undo step. */
  function fill() {
    return runTopologyEdit(() => planMeshFill(state.mesh, state.mode, state.selected), 'Filled selection');
  }

  /** Fills closed even-sided boundary loops in the selection with quad grids: one undo step. */
  function gridFill() {
    return runTopologyEdit(() => planMeshGridFill(state.mesh, state.mode, state.selected), 'Filled with grid');
  }

  /** Bridges two selected boundary edge loops with a strip of quads: one undo step. */
  function bridge(options = {}) {
    return runTopologyEdit(() => planMeshBridge(state.mesh, state.mode, state.selected, options), 'Bridged edge loops');
  }

  /** Subdivides the selected edges (and splits quads across them): one undo step. */
  function subdivide(options = {}) {
    return runTopologyEdit(() => planMeshSubdivide(state.mesh, state.mode, state.selected, options), 'Subdivided selection');
  }

  /** Symmetrizes the mesh across the chosen axis plane: one undo step. */
  function symmetrize(options = {}) {
    return runTopologyEdit(() => planMeshSymmetrize(state.mesh, state.mode, state.selected, options), 'Symmetrized mesh');
  }

  /** Recalculates face winding outward on the mesh or picked faces: one undo step. */
  function recalcNormals(options = {}) {
    return runTopologyEdit(() => planMeshRecalcNormals(options), 'Recalculated normals');
  }

  /** Toggles subdivision crease (1 or 0) on picked edges: one undo step. */
  function toggleCrease(weight = 1) {
    return runTopologyEdit(() => planMeshCrease(state.mesh, state.mode, state.selected, weight), 'Toggled edge crease');
  }

  /** Toggles UV seam or sharp shading on picked edges: one undo step. */
  function toggleEdgeMark(attribute) {
    return runTopologyEdit(() => planMeshMarkEdge(state.mesh, state.mode, state.selected, attribute), `Marked edges as ${attribute}`);
  }

  /** Connects picked vertices across a shared face by splitting it: one undo step. */
  function connectVerts() {
    return runTopologyEdit(() => planMeshConnectVerts(state.mesh, state.mode, state.selected), 'Connected vertices');
  }

  /** Rips picked vertices or boundary edges open cleanly: one undo step. */
  function rip(options = {}) {
    return runTopologyEdit(() => planMeshRip(state.mesh, state.mode, state.selected, options), 'Ripped selection');
  }

  /** Deletes the selected whole faces (X -> Delete Faces): one undo step. */
  function deleteFaces() {
    return runTopologyEdit(() => planMeshDeleteFaces(state.mesh, state.mode, state.selected), 'Deleted faces');
  }

  /** Deletes loose vertices and edges not attached to any face (X -> Delete Loose): one undo step. */
  function deleteLoose() {
    return runTopologyEdit(() => planMeshDeleteLoose(), 'Deleted loose elements');
  }

  /** Welds vertices closer than `distance` across the mesh (M -> By Distance): one undo step. */
  function mergeByDistance(distance = 0.001) {
    return runTopologyEdit(() => planMeshMergeByDistance(distance), `Merged vertices within ${roundAmount(distance)}`);
  }

  /** Reverses winding on selected whole faces, or on all faces when nothing is picked: one undo step. */
  function flipNormals() {
    return runTopologyEdit(() => planMeshFlipNormals(state.mesh, state.mode, state.selected), 'Flipped normals');
  }

  /** Applies one `transform_selection` (rotate and/or scale) directly to the current selection: one undo step. */
  function transformSelection({ pivot, rotation, scale } = {}) {
    const falloff = proportional?.falloff() ?? null;
    return runTopologyEdit(
      () => planMeshTransform(state.mesh, state.mode, state.selected, {
        pivot: pivot ?? selectionCentreLocal() ?? undefined,
        rotation,
        scale,
        falloff,
      }),
      rotation && scale ? 'Transformed selection' : rotation ? 'Rotated selection' : 'Scaled selection',
    );
  }

  /**
   * The radius or the curve changed while a move is held: the vertices it reaches are chosen again from where they stood before
   * the move, and the move already made is applied to them, so the hill widens under the pointer.
   */
  function reweighDrag() {
    if (!drag || !drag.falloff) return true;
    const { vertices, basePositions } = drag;
    vertices.forEach((vertex, slot) => {
      for (let axis = 0; axis < 3; axis += 1) state.positions[vertex * 3 + axis] = basePositions[slot * 3 + axis];
    });
    drag.falloff = proportional.falloff() ?? drag.falloff;
    drag.snapSources = null;
    try {
      Object.assign(drag, dragTargets(drag.seeds, drag.falloff));
    } catch (error) {
      cancelDrag();
      announce(error);
      return false;
    }
    moveDrag(drag.worldDelta);
    return true;
  }

  // The faces a pick stands for when it is whole faces, else null: in face mode the picked faces; in vertex and edge mode the faces
  // whose vertices are all picked, provided no picked vertex is left over.
  function pickedWholeFaces() {
    if (state.mode === 'face') return state.selected.size > 0 ? [...state.selected].sort((first, second) => first - second) : null;
    const picked = selectedVertices();
    const { faces, covered } = facesInsideVertexSet(state.mesh, picked);
    return faces.length > 0 && covered.size === picked.size ? faces : null;
  }

  /**
   * E (extrude) and I (inset): holds the picked faces under a tool whose amount the pointer sets (`moveFaceTool`) until
   * `finishFaceTool` writes it as one entry of the log or `cancelFaceTool` puts everything back. `pointerX` and `pointerY` are
   * where the amount is zero. Refuses, with a notice, a pick that is not whole faces.
   */
  function beginFaceTool(kind, pointerX, pointerY) {
    const tool = FACE_TOOLS[kind];
    if (!tool) throw new RangeError(`Unknown face tool "${String(kind)}"; use extrude or inset.`);
    if (!state) return refuse(`Enter edit mode on a mesh to ${tool.verb} faces.`);
    if (isBusy()) return refuse(`Let go of the move before you ${tool.verb}.`);
    const faces = pickedWholeFaces();
    if (!faces) return refuse(PICK_FACES_FIRST(tool.verb));
    if (state.editCount >= MAX_LOG_ENTRIES) return refuse(LOG_IS_FULL_FOR_TOOL);
    let frame;
    try {
      frame = faceToolFrame(state.mesh, kind, faces);
    } catch {
      return refuse(tool.cannotStart);
    }
    const vertices = [...verticesOfSelection(state.mesh, 'face', new Set(faces))];
    drag = { ...createDrag(vertices, null), tool: { kind, faces, frame, start: { x: pointerX, y: pointerY }, amount: 0 } };
    announce(tool.hint);
    return { ok: true };
  }

  /** The pointer moved while a face tool is held: the faces show what the tool does at the amount it now stands for. */
  function moveFaceTool(pixelX, pixelY) {
    if (!drag?.tool) return;
    const { kind, faces, frame, start } = drag.tool;
    const project = local => controller.worldPointProjector()(transformPoint(state.part.matrix, local[0], local[1], local[2]));
    const rawAmount = faceToolAmount(kind, frame, project, start, { x: pixelX, y: pixelY });
    const isInset = kind === 'inset' || kind === 'insetIndividual';
    const amount = roundAmount(isInset ? Math.max(0, rawAmount) : rawAmount);
    let result;
    try {
      result = faceToolTargets(state.mesh, kind, faces, amount);
    } catch {
      return;
    }
    const { targets, usedAmount } = result;
    // The log keeps the amount the engine used, so an inset the pointer pushed past the limit is written at the limit.
    drag.tool.amount = roundAmount(usedAmount);
    drag.vertices.forEach(vertex => {
      const target = targets.get(vertex);
      for (let axis = 0; axis < 3; axis += 1) state.positions[vertex * 3 + axis] = target[axis];
    });
    writePreview();
  }

  /** Confirms the held face tool: one entry of the log. An amount that rounds to nothing writes nothing. */
  function finishFaceTool() {
    if (!drag?.tool) return;
    const { kind, faces, amount } = drag.tool;
    restoreDraggedPositions();
    drag = null;
    if (amount === 0) return;
    try {
      writeEntry(faceToolEdit(kind, faces, amount));
    } catch (error) {
      announce(error);
      return;
    }
    announce(`${FACE_TOOLS[kind].past} ${faces.length} ${faces.length === 1 ? 'face' : 'faces'}`);
  }

  /** Esc or a right click: the faces go back where they stood and nothing is written. */
  function cancelFaceTool() {
    if (drag?.tool) cancelDrag();
  }

  // Rodrigues' rotation of local `point` around unit `axis` by `angle` radians.
  function rotateOffsetAboutAxis(point, axis, angle) {
    const cosine = Math.cos(angle);
    const sine = Math.sin(angle);
    const along = axis[0] * point[0] + axis[1] * point[1] + axis[2] * point[2];
    const crossX = axis[1] * point[2] - axis[2] * point[1];
    const crossY = axis[2] * point[0] - axis[0] * point[2];
    const crossZ = axis[0] * point[1] - axis[1] * point[0];
    return [
      point[0] * cosine + crossX * sine + axis[0] * along * (1 - cosine),
      point[1] * cosine + crossY * sine + axis[1] * along * (1 - cosine),
      point[2] * cosine + crossZ * sine + axis[2] * along * (1 - cosine),
    ];
  }

  function localViewAxis() {
    const inverse = mat4.invert(mat4.create(), state.part.matrix);
    const camera = controller.viewCamera;
    if (!inverse || !camera?.eye || !camera?.target) return [0, 0, 1];
    const direction = transformDirection(
      inverse,
      camera.eye[0] - camera.target[0],
      camera.eye[1] - camera.target[1],
      camera.eye[2] - camera.target[2],
    );
    const length = Math.hypot(direction[0], direction[1], direction[2]);
    return length > 1e-9 ? [direction[0] / length, direction[1] / length, direction[2] / length] : [0, 0, 1];
  }

  function axisVectorForConstraint(constraint, defaultAxis) {
    if (constraint === 'x') return [1, 0, 0];
    if (constraint === 'y') return [0, 1, 0];
    if (constraint === 'z') return [0, 0, 1];
    return defaultAxis;
  }

  function applyTransformPreview() {
    if (!drag?.transform) return;
    const { kind, pivot, axis, angle, scale, constraint } = drag.transform;
    const unitAxis = axisVectorForConstraint(constraint, axis);
    const factors = kind === 'scale'
      ? (constraint === 'x' ? [scale, 1, 1] : constraint === 'y' ? [1, scale, 1] : constraint === 'z' ? [1, 1, scale] : [scale, scale, scale])
      : [1, 1, 1];
    drag.vertices.forEach((vertex, slot) => {
      const weight = drag.weights ? drag.weights[slot] : 1;
      const offset = [
        (drag.basePositions[slot * 3] - pivot[0]) * (1 + weight * (factors[0] - 1)),
        (drag.basePositions[slot * 3 + 1] - pivot[1]) * (1 + weight * (factors[1] - 1)),
        (drag.basePositions[slot * 3 + 2] - pivot[2]) * (1 + weight * (factors[2] - 1)),
      ];
      const transformed = kind === 'rotate' ? rotateOffsetAboutAxis(offset, unitAxis, angle * weight) : offset;
      state.positions[vertex * 3] = pivot[0] + transformed[0];
      state.positions[vertex * 3 + 1] = pivot[1] + transformed[1];
      state.positions[vertex * 3 + 2] = pivot[2] + transformed[2];
    });
    writePreview();
  }

  /**
   * Starts interactive Edit Mode Rotate (`rotate`) or Scale (`scale`) around the selection's local pivot.
   * Pointer movement previews live; X/Y/Z constrains the axis; click or Enter commits one `transform_selection` edit.
   */
  function beginTransformTool(kind, pointerX, pointerY) {
    if (kind !== 'rotate' && kind !== 'scale') {
      throw new RangeError(`Unknown edit transform tool "${String(kind)}"; use rotate or scale.`);
    }
    if (!state) return refuse(`Enter edit mode on a mesh to ${kind} the selection.`);
    if (isBusy()) return refuse(`Let go of the current tool before you ${kind}.`);
    const vertices = [...selectedVertices()];
    if (vertices.length === 0) return refuse(`Pick a vertex, edge or face to ${kind} first.`);
    if (state.editCount >= MAX_LOG_ENTRIES) return refuse(LOG_IS_FULL);
    const pivot = selectionCentreLocal();
    const falloff = proportional?.falloff() ?? null;
    try {
      planMeshTransform(state.mesh, state.mode, state.selected, {
        pivot,
        ...(kind === 'rotate' ? { rotation: { axis: [0, 1, 0], angle: 0 } } : { scale: 1 }),
        falloff,
      });
    } catch (error) {
      return refuse(error.message);
    }
    const worldPivot = selectionCentreWorld();
    const screenPivot = controller.worldPointProjector()(worldPivot);
    const startVectorX = pointerX - screenPivot.x;
    const startVectorY = pointerY - screenPivot.y;
    const startRadius = Math.hypot(startVectorX, startVectorY);
    drag = {
      ...createDrag(vertices, falloff),
      transform: {
        kind,
        pivot,
        axis: localViewAxis(),
        constraint: null,
        screenPivot: { x: screenPivot.x, y: screenPivot.y },
        startPointer: { x: pointerX, y: pointerY },
        startAngle: startRadius > 4 ? Math.atan2(startVectorY, startVectorX) : 0,
        startRadius: Math.max(startRadius, 24),
        hasRadialStart: startRadius > 4,
        angle: 0,
        scale: 1,
      },
    };
    announce(kind === 'rotate'
      ? 'Rotate selection: move pointer, X/Y/Z axis, click or Enter to confirm, Esc or right click to cancel.'
      : 'Scale selection: move pointer, X/Y/Z axis, click or Enter to confirm, Esc or right click to cancel.');
    return { ok: true };
  }

  /** Updates the live Rotate or Scale preview from pointer coordinates in viewport pixels. */
  function moveTransformTool(pixelX, pixelY) {
    if (!drag?.transform) return;
    const sessionData = drag.transform;
    if (sessionData.kind === 'rotate') {
      const dx = pixelX - sessionData.screenPivot.x;
      const dy = pixelY - sessionData.screenPivot.y;
      let deltaAngle = sessionData.hasRadialStart && Math.hypot(dx, dy) > 4
        ? Math.atan2(dy, dx) - sessionData.startAngle
        : (pixelX - sessionData.startPointer.x) / 100;
      while (deltaAngle > Math.PI) deltaAngle -= 2 * Math.PI;
      while (deltaAngle < -Math.PI) deltaAngle += 2 * Math.PI;
      sessionData.angle = roundAmount(deltaAngle);
      const degrees = Math.round((sessionData.angle * 180) / Math.PI);
      const axisTag = sessionData.constraint ? ` (${sessionData.constraint.toUpperCase()})` : '';
      announce(`Rotate selection${axisTag}: ${degrees} deg`);
    } else {
      const radius = Math.hypot(pixelX - sessionData.screenPivot.x, pixelY - sessionData.screenPivot.y);
      const rawScale = sessionData.hasRadialStart
        ? radius / sessionData.startRadius
        : 1 + (pixelX - sessionData.startPointer.x) / 120;
      sessionData.scale = roundAmount(Math.max(0.05, Math.min(100, rawScale)));
      const axisTag = sessionData.constraint ? ` (${sessionData.constraint.toUpperCase()})` : '';
      announce(`Scale selection${axisTag}: ${sessionData.scale}x`);
    }
    applyTransformPreview();
  }

  /** Sets or toggles an X, Y or Z axis constraint while Rotate or Scale is active in Edit Mode. */
  function setTransformToolAxis(axis) {
    if (!drag?.transform) return false;
    if (axis !== null && axis !== 'x' && axis !== 'y' && axis !== 'z') {
      throw new RangeError(`Transform axis must be x, y, z or null, not "${String(axis)}".`);
    }
    drag.transform.constraint = drag.transform.constraint === axis ? null : axis;
    applyTransformPreview();
    const label = drag.transform.constraint ? drag.transform.constraint.toUpperCase() : 'Free';
    announce(`${drag.transform.kind === 'rotate' ? 'Rotate' : 'Scale'} axis: ${label}`);
    return true;
  }

  /** Confirms the active Edit Mode Rotate or Scale as one atomic `transform_selection` edit. */
  function finishTransformTool() {
    if (!drag?.transform) return;
    const { kind, pivot, axis, constraint, angle, scale } = drag.transform;
    const { falloff } = drag;
    restoreDraggedPositions();
    drag = null;
    if (kind === 'rotate' && angle === 0) return;
    if (kind === 'scale' && scale === 1) return;
    const resolvedAxis = axisVectorForConstraint(constraint, axis);
    const scaleValue = constraint === 'x' ? [scale, 1, 1] : constraint === 'y' ? [1, scale, 1] : constraint === 'z' ? [1, 1, scale] : scale;
    try {
      writeEntry(planMeshTransform(state.mesh, state.mode, state.selected, {
        pivot,
        ...(kind === 'rotate' ? { rotation: { axis: resolvedAxis, angle } } : { scale: scaleValue }),
        falloff,
      }));
    } catch (error) {
      announce(error.message ?? String(error));
      return;
    }
    announce(kind === 'rotate' ? 'Rotated selection' : 'Scaled selection');
  }

  /** Cancels the active Edit Mode Rotate or Scale and restores vertex positions. */
  function cancelTransformTool() {
    if (drag?.transform) cancelDrag();
  }

  const session = {
    pivot: () => (state ? selectionCentreWorld() : null),
    snapSources: () => (drag ? (drag.snapSources ??= buildEditSnapSources({ mesh: state.mesh, positions: state.positions, basePositions: drag.basePositions, movedVertices: drag.vertices, seedVertices: drag.seeds, matrix: state.part.matrix })) : null),
    begin: beginDrag,
    move: moveDrag,
    finish: finishDrag,
    cancel: cancelDrag,
  };

  function sceneStillHoldsDraggedPart() {
    return controller.selectedNodeId === state.nodeId && controller.scene.parts.find(candidate => candidate.name === state.nodeId) === state.part;
  }

  function cancelRunningDrag() {
    if (controller.dragging) {
      controller.cancelGizmoDrag();
    } else {
      bevelLoop.cancel();
      cancelDrag();
    }
  }

  /** Reads the cage again after the scene changed under it (undo, redo, a load); the selection stays while its indices still fit. */
  function refresh() {
    if (!state) return;
    if (isBusy()) {
      // A drag keeps its cage while the scene under it is the same one it began on. An undo, a redo or a load that replaced or
      // removed the edited geometry puts the drag away first, then the cage is read again (or edit mode ends) below.
      if (!sceneStillHoldsDraggedPart()) cancelRunningDrag();
      if (isBusy()) return;
    }
    if (controller.selectedNodeId !== state.nodeId) {
      leave();
      return;
    }
    if (geometrySpecOf(controller.exportRecipe(), state.nodeId)?.id !== state.geometryId) {
      announce(MESH_CHANGED);
      leave();
      return;
    }
    const loadFailure = loadCage(state.nodeId, [...state.selected]);
    if (loadFailure) {
      announce(loadFailure);
      leave();
    }
  }

  /**
   * How far the picked element reaches from the move handles' centre on screen, in pixels (0 for one vertex or nothing picked).
   * The handles read it to leave that much of the middle clear, so the picked element stays in view.
   */
  function selectionScreenRadius() {
    const vertices = selectedVertices();
    const centre = selectionCentreWorld();
    if (!centre || vertices.size === 0) return 0;
    const project = controller.worldPointProjector();
    const middle = project(centre);
    let reach = 0;
    for (const vertex of vertices) {
      const world = transformPoint(state.part.matrix, state.positions[vertex * 3], state.positions[vertex * 3 + 1], state.positions[vertex * 3 + 2]);
      const point = project(world);
      if (point.visible) reach = Math.max(reach, Math.hypot(point.x - middle.x, point.y - middle.y));
    }
    return reach;
  }

  // The stroke and fill of these paths come from the stylesheet (`--studio-*` tokens), so the cage follows the theme. `layer` says
  // whether a path goes under the move handles or over them: picked vertices and edges go over, or the handles' centre dot hides them.
  // The circle of the proportional radius around the picked elements, facing the camera. The radius is in the mesh's own units,
  // so the node's scale turns it into a world length.
  function proportionalReachPath() {
    const falloff = proportional?.falloff();
    const centre = falloff ? selectionCentreWorld() : null;
    if (!centre) return '';
    const matrix = state.part.matrix;
    const scale = (Math.hypot(matrix[0], matrix[1], matrix[2]) + Math.hypot(matrix[4], matrix[5], matrix[6]) + Math.hypot(matrix[8], matrix[9], matrix[10])) / 3;
    const project = controller.worldPointProjector();
    const middle = project(centre);
    if (!middle.visible) return '';
    return proportionalCirclePath(centre, falloff.radius * scale, controller.screenRay(middle.x, middle.y).direction, project);
  }

  function cagePaths() {
    if (!state) return [];
    const { screenX, screenY, visible, nearVertex, nearEdge } = projectCage();
    const { mesh } = state;
    const paths = [];
    const point = vertex => `${screenX[vertex].toFixed(1)} ${screenY[vertex].toFixed(1)}`;
    const edgeSegment = edge => {
      const start = mesh.edgeVertices[edge * 2];
      const end = mesh.edgeVertices[edge * 2 + 1];
      return visible[start] && visible[end] ? `M${point(start)}L${point(end)}` : '';
    };
    const dot = vertex => (visible[vertex] ? `M${point(vertex)}h0` : '');
    if (!state.tooLarge && !bevelLoop.hideDefaultCage) {
      let nearEdges = '';
      let farEdges = '';
      for (let edge = 0; edge < mesh.edgeCount; edge += 1) {
        if (nearEdge[edge]) nearEdges += edgeSegment(edge);
        else farEdges += edgeSegment(edge);
      }
      paths.push({ className: 'crucible-studio-cage-halo', pathData: nearEdges, layer: 'under' });
      paths.push({ className: 'crucible-studio-cage-edges-far', pathData: farEdges, layer: 'under' });
      paths.push({ className: 'crucible-studio-cage-edges', pathData: nearEdges, layer: 'under' });
      if (state.mode === 'vertex') {
        let nearDots = '';
        let farDots = '';
        for (let vertex = 0; vertex < mesh.vertexCount; vertex += 1) {
          if (nearVertex[vertex]) nearDots += dot(vertex);
          else farDots += dot(vertex);
        }
        paths.push({ className: 'crucible-studio-cage-vertices-halo', pathData: nearDots, layer: 'under' });
        paths.push({ className: 'crucible-studio-cage-vertices-far', pathData: farDots, layer: 'under' });
        paths.push({ className: 'crucible-studio-cage-vertices', pathData: nearDots, layer: 'under' });
      }
    }
    if (!bevelLoop.hideDefaultCage) {
      let selectedShape = '';
      for (const element of state.selected) {
        if (state.mode === 'vertex') {
          selectedShape += dot(element);
        } else if (state.mode === 'edge') {
          selectedShape += edgeSegment(element);
        } else {
          const corners = [];
          for (let corner = mesh.faceOffsets[element]; corner < mesh.faceOffsets[element + 1]; corner += 1) corners.push(mesh.cornerVertices[corner]);
          if (corners.every(vertex => visible[vertex])) selectedShape += `M${corners.map(point).join('L')}Z`;
        }
      }
      if (state.mode === 'face') {
        paths.push({ className: 'crucible-studio-cage-selected crucible-studio-cage-selected-face', pathData: selectedShape, layer: 'under' });
      } else {
        paths.push({ className: `crucible-studio-cage-selected-halo crucible-studio-cage-selected-halo-${state.mode}`, pathData: selectedShape, layer: 'over' });
        paths.push({ className: `crucible-studio-cage-selected crucible-studio-cage-selected-${state.mode}`, pathData: selectedShape, layer: 'over' });
      }
    }
    const reach = proportionalReachPath();
    if (reach) paths.push({ className: 'crucible-studio-proportional-reach', pathData: reach, layer: 'over' });
    if (boxRectangle) {
      const { left, top, right, bottom } = boxRectangle;
      paths.push({ className: 'crucible-studio-cage-box', pathData: `M${left.toFixed(1)} ${top.toFixed(1)}H${right.toFixed(1)}V${bottom.toFixed(1)}H${left.toFixed(1)}Z`, layer: 'over' });
    }
    if (circle?.centre) {
      const { x, y } = circle.centre;
      const diameter = brushRadius * 2;
      const outline = `M${(x - brushRadius).toFixed(1)} ${y.toFixed(1)}a${brushRadius} ${brushRadius} 0 1 0 ${diameter} 0a${brushRadius} ${brushRadius} 0 1 0 ${-diameter} 0`;
      paths.push({ className: 'crucible-studio-cage-brush', pathData: outline, layer: 'over' });
    }
    paths.push(...bevelLoop.previewPaths());
    return paths;
  }

  // The cage goes under the move handles, which are already in the svg; the picked vertices and edges go over them.
  function draw(documentReference, svg) {
    const under = [];
    const over = [];
    for (const { className, pathData, layer } of cagePaths()) {
      if (pathData === '') continue;
      const path = documentReference.createElementNS(SVG_NAMESPACE, 'path');
      path.setAttribute('class', className);
      path.setAttribute('d', pathData);
      (layer === 'over' ? over : under).push(path);
    }
    svg.prepend(...under);
    svg.append(...over);
  }

  // The faces a pick stands for: the picked faces, or in vertex and edge mode every face whose vertices are all picked.
  function selectedFaces() {
    if (!state) return [];
    if (state.mode === 'face') return [...state.selected].sort((first, second) => first - second);
    const vertices = selectedVertices();
    const { mesh } = state;
    const faces = [];
    for (let face = 0; face < mesh.faceCount; face += 1) {
      let covered = true;
      for (let corner = mesh.faceOffsets[face]; corner < mesh.faceOffsets[face + 1]; corner += 1) covered &&= vertices.has(mesh.cornerVertices[corner]);
      if (covered) faces.push(face);
    }
    return faces;
  }

  // The picked faces become a node of their own, in one scene change (one undo step); the object keeps the rest and edit mode stays on it.
  function separateSelection() {
    if (!state || isBusy()) return refuse('Enter edit mode on a mesh to separate part of it.');
    const faces = selectedFaces();
    if (faces.length === 0) return refuse('Pick the faces to separate first.');
    if (faces.length === state.mesh.faceCount) return refuse('Pick part of the mesh: separating every face would leave this object empty.');
    const { nodeId } = state;
    const takenIds = new Set(controller.exportRecipe().nodes.map(node => node.id));
    let partId = `${nodeId}-part`;
    for (let suffix = 2; takenIds.has(partId); suffix += 1) partId = `${nodeId}-part-${suffix}`;
    try {
      controller.applyImportOperations([{ type: 'separate-faces', node: nodeId, faces, id: partId }], { detail: { kind: 'topology', nodeId } });
    } catch (error) {
      return refuse(error.message);
    }
    refresh();
    announce(`Separated ${faces.length} ${faces.length === 1 ? 'face' : 'faces'} into ${partId}`);
    return { ok: true, nodeId: partId };
  }

  function selectedFaceSlots() {
    return state ? selectedFaceSlotsState(controller.exportRecipe(), state.nodeId, state.mesh, selectedFaces()) : null;
  }

  function assignMaterial(target) {
    if (!state || isBusy()) return refuse('Enter edit mode on a mesh to assign face materials.');
    const faces = selectedFaces();
    if (faces.length === 0) return refuse('Pick the faces to assign a material to first.');
    return applyEditModeFaceMaterial({ controller, nodeId: state.nodeId, faces, target, refresh, announce, refuse });
  }

  return Object.freeze({
    get active() { return state !== null; },
    get mode() { return state?.mode ?? null; },
    get nodeId() { return state?.nodeId ?? null; },
    get selection() { return state ? { mode: state.mode, indices: [...state.selected].sort((first, second) => first - second) } : null; },
    get selectionCentre() { return state ? selectionCentreWorld() : null; },
    get cage() { return state ? { positions: state.positions, mesh: state.mesh, tooLarge: state.tooLarge, editCount: state.editCount } : null; },
    conversionOf,
    enter,
    leave,
    setMode,
    clearSelection,
    separateSelection,
    selectedFaceSlots,
    assignMaterial,
    dissolve,
    merge,
    makeFace,
    fill,
    gridFill,
    bridge,
    subdivide,
    symmetrize,
    selectNone,
    invertSelection,
    selectInRectangle,
    beginBoxSelect,
    endBoxSelect,
    previewBox,
    get boxSelecting() { return boxArmed; },
    setSeeThrough,
    partsToDraw,
    get seeThrough() { return seeThrough; },
    beginCircleSelect,
    endCircleSelect,
    resizeCircleBrush,
    wheelCircleBrush,
    moveCircle,
    paintCircle,
    get circleSelecting() { return circle !== null; },
    get brushRadius() { return brushRadius; },
    pick,
    pickLoop,
    selectLinkedAt,
    selectLinkedFromSelection,
    growSelection: () => stepSelection(1),
    shrinkSelection: () => stepSelection(-1),
    refresh,
    cagePaths,
    selectionScreenRadius,
    selectionCentreLocal,
    reweighDrag,
    beginFaceTool,
    moveFaceTool,
    finishFaceTool,
    cancelFaceTool,
    beginTransformTool,
    moveTransformTool,
    setTransformToolAxis,
    finishTransformTool,
    cancelTransformTool,
    transformSelection,
    beginTopologyTool: (kind, pixelX, pixelY) => bevelLoop.begin(kind, pixelX, pixelY),
    moveTopologyTool: (pixelX, pixelY) => bevelLoop.move(pixelX, pixelY),
    stepTopologyTool: delta => bevelLoop.stepCount(delta),
    stepBevelProfile: delta => bevelLoop.stepProfile(delta),
    toggleBevelAffect: () => bevelLoop.toggleAffect(),
    toggleBevelClamp: () => bevelLoop.toggleClamp(),
    clickTopologyTool: (pixelX, pixelY) => bevelLoop.click(pixelX, pixelY),
    toggleKnifeThrough: () => bevelLoop.toggleKnifeThrough(),
    finishTopologyTool: () => bevelLoop.confirm(),
    cancelTopologyTool: () => bevelLoop.cancel(),
    deleteFaces,
    deleteLoose,
    mergeByDistance,
    flipNormals,
    recalcNormals,
    toggleCrease,
    toggleEdgeMark,
    connectVerts,
    rip,
    get holdingFaceTool() { return Boolean(drag?.tool); },
    get holdingTransformTool() { return Boolean(drag?.transform); },
    get holdingTopologyTool() { return bevelLoop.active; },
    get holdingMove() { return drag !== null && !drag.tool && !drag.transform; },
    get previewRevision() { return previewRevision; },
    get viewKey() { return `${seeThrough}|${bevelLoop.viewRevision}|${previewRevision}`; },
    proportional,
    draw,
  });
}
