// Interactive Sculpt Mode: lazy-loaded via studio.js when pressing B on a selected mesh or convertible primitive.
// Previews strokes live into the GPU buffers with updatePartVertices and commits each pointer stroke as one atomic
// `edit-mesh` `sculpt` entry (one undo step).
import { mat4 } from 'gl-matrix';
import { meshEditSourceOf } from './agent-mesh.js';
import { gatherRenderPositions } from './mesh-render.js';
import { wholeGeometryOfParts } from './mesh-material-slots.js';
import { MAX_SCULPT_STROKES, MAX_SCULPT_VISITS, SCULPT_FALLOFF_TYPES } from './mesh-operations.js';
import { sculptMesh } from './mesh-sculpt.js';
import { createRadialControl, createRadialState, sanitizeRadialSettings } from './studio-sculpt-radial.js';
import { MAX_LOG_ENTRIES, roundAmount } from './studio-mesh-tool.js';
import { previewNormalsOf } from './studio-modifier-cage.js';
import { CONVERTIBLE_PRIMITIVES, planOwnMesh } from './studio-own-mesh.js';
import {
  createSculptAssistSection,
  dispatchSculptAssist,
  dyntopoRefineEdges,
  recipeSafeStrokes,
  roundVector3,
  visibleFaceRuleOf,
  wholeMeshCoverage,
} from './studio-sculpt-assist.js';
import { createDetailControls, createDetailTool } from './studio-sculpt-detail.js';
import { createSculptGestureControls, createSculptGestures } from './studio-sculpt-gestures.js';
import { createSurfaceBrushControls, createSurfaceBrushState } from './studio-sculpt-surface-brushes.js';
import { createStrokePanel } from './studio-sculpt-stroke-panel.js';
import { MAX_SPACING_PERCENT, MAX_STABILISE_PERCENT, MIN_SPACING_PERCENT, autoMaskRule, createStrokeOptions, intersectRules, resampleSegment, ropeStep } from './studio-sculpt-stroke-options.js';
import { createMaskOverlay } from './studio-sculpt-overlay.js';
import { updatePartVertices } from './update-part-vertices.js';
import './studio-modeling-extras.js';

export const SCULPT_BRUSH_GROUPS = Object.freeze([
  Object.freeze({
    id: 'form',
    label: 'Form',
    brushes: Object.freeze(['draw', 'drawSharp', 'clay', 'clayStrips', 'layer', 'inflate', 'blob']),
  }),
  Object.freeze({
    id: 'detail',
    label: 'Detail',
    brushes: Object.freeze(['crease', 'pinch', 'flatten', 'scrape', 'multiplaneScrape', 'fill']),
  }),
  Object.freeze({
    id: 'deform',
    label: 'Deform',
    brushes: Object.freeze(['grab', 'snakeHook', 'elasticDeform', 'thumb', 'rotate', 'pose', 'nudge', 'cloth', 'clayThumb', 'boundary']),
  }),
  Object.freeze({
    id: 'maskRefine',
    label: 'Mask & Refine',
    brushes: Object.freeze(['smooth', 'slideRelax', 'mask', 'faceSet']),
  }),
  Object.freeze({
    id: 'paint',
    label: 'Paint',
    brushes: Object.freeze(['color']),
  }),
]);

export const SCULPT_BRUSHES = Object.freeze(SCULPT_BRUSH_GROUPS.flatMap(group => group.brushes));

export const SCULPT_FALLOFFS = SCULPT_FALLOFF_TYPES;
export const DEFAULT_SCULPT_FALLOFF = 'smooth';
export const DEFAULT_SCULPT_RADIUS = 0.25;
export const DEFAULT_SCULPT_STRENGTH = 0.35;
export const DEFAULT_SCULPT_REMESH_RESOLUTION = 32;
export const MIN_SCULPT_REMESH_RESOLUTION = 8;
export const MAX_SCULPT_REMESH_RESOLUTION = 128;
export const DEFAULT_SCULPT_MULTIRES_LEVEL = 0;
export const MAX_SCULPT_MULTIRES_LEVEL = 4;
export const DEFAULT_SCULPT_DYNTOPO_DETAIL = 0.15;
export const MIN_SCULPT_DYNTOPO_DETAIL = 0.02;
export const MAX_SCULPT_DYNTOPO_DETAIL = 1;

const SCULPT_REMESH_MODES = Object.freeze(['voxel', 'blocks', 'smooth', 'sharp']);
const FALLOFF_LABELS = Object.freeze({
  smooth: 'Smooth',
  sphere: 'Sphere',
  sharp: 'Sharp',
  linear: 'Linear',
  constant: 'Constant',
});

const MIN_SCULPT_RADIUS = 0.02;
const MAX_SCULPT_RADIUS = 5;
const MIN_SCULPT_STRENGTH = 0.02;
const MAX_SCULPT_STRENGTH = 1;
const RADIUS_STEP_FACTOR = 1.15;
const FALLBACK_CURSOR_PIXELS = 24;
const SVG_NAMESPACE = 'http://www.w3.org/2000/svg';
const NEEDS_A_MESH = 'Sculpt mode needs a mesh geometry or a shape of the Add menu.';

const ANCHORED_DRAG_BRUSHES = new Set(['grab', 'elasticDeform', 'thumb', 'rotate', 'pose', 'nudge', 'cloth', 'clayThumb']);
const DELTA_RECIPE_CONVERT_BRUSHES = new Set(['snakeHook', 'elasticDeform', 'thumb', 'pose', 'nudge']);
const UNIT_CLAMP_BRUSHES = new Set(['smooth', 'slideRelax', 'flatten', 'clayThumb', 'color']);
const SIGNED_UNIT_BRUSHES = new Set(['pinch', 'scrape', 'fill', 'mask', 'boundary']);

const BRUSH_LABELS = Object.freeze({
  draw: 'Draw',
  drawSharp: 'Draw Sharp',
  clay: 'Clay',
  clayStrips: 'Clay Strips',
  layer: 'Layer',
  inflate: 'Inflate',
  blob: 'Blob',
  crease: 'Crease',
  pinch: 'Pinch',
  flatten: 'Flatten',
  scrape: 'Scrape',
  multiplaneScrape: 'Multiplane',
  fill: 'Fill',
  grab: 'Grab',
  snakeHook: 'Snake Hook',
  elasticDeform: 'Elastic',
  thumb: 'Thumb',
  rotate: 'Rotate',
  pose: 'Pose',
  nudge: 'Nudge',
  cloth: 'Cloth',
  clayThumb: 'Clay Thumb',
  boundary: 'Boundary',
  color: 'Color',
  smooth: 'Smooth',
  slideRelax: 'Slide Relax',
  mask: 'Mask',
  faceSet: 'Face Set',
});

function clampNumber(value, minimum, maximum) {
  return Math.min(maximum, Math.max(minimum, value));
}

export function transformPoint(matrix, x, y, z) {
  return [
    matrix[0] * x + matrix[4] * y + matrix[8] * z + matrix[12],
    matrix[1] * x + matrix[5] * y + matrix[9] * z + matrix[13],
    matrix[2] * x + matrix[6] * y + matrix[10] * z + matrix[14],
  ];
}

export function rayTriangleDistance(origin, direction, cornerA, cornerB, cornerC) {
  const edgeOne = [cornerB[0] - cornerA[0], cornerB[1] - cornerA[1], cornerB[2] - cornerA[2]];
  const edgeTwo = [cornerC[0] - cornerA[0], cornerC[1] - cornerA[1], cornerC[2] - cornerA[2]];
  const pVector = [
    direction[1] * edgeTwo[2] - direction[2] * edgeTwo[1],
    direction[2] * edgeTwo[0] - direction[0] * edgeTwo[2],
    direction[0] * edgeTwo[1] - direction[1] * edgeTwo[0],
  ];
  const determinant = edgeOne[0] * pVector[0] + edgeOne[1] * pVector[1] + edgeOne[2] * pVector[2];
  if (Math.abs(determinant) < 1e-12) return null;
  const toOrigin = [origin[0] - cornerA[0], origin[1] - cornerA[1], origin[2] - cornerA[2]];
  const u = (toOrigin[0] * pVector[0] + toOrigin[1] * pVector[1] + toOrigin[2] * pVector[2]) / determinant;
  if (u < 0 || u > 1) return null;
  const qVector = [
    toOrigin[1] * edgeOne[2] - toOrigin[2] * edgeOne[1],
    toOrigin[2] * edgeOne[0] - toOrigin[0] * edgeOne[2],
    toOrigin[0] * edgeOne[1] - toOrigin[1] * edgeOne[0],
  ];
  const v = (direction[0] * qVector[0] + direction[1] * qVector[1] + direction[2] * qVector[2]) / determinant;
  if (v < 0 || u + v > 1) return null;
  const distance = (edgeTwo[0] * qVector[0] + edgeTwo[1] * qVector[1] + edgeTwo[2] * qVector[2]) / determinant;
  return distance > 0 ? distance : null;
}

function vertexAt(positions, index) {
  const base = index * 3;
  return [positions[base], positions[base + 1], positions[base + 2]];
}

function screenRightVector(controller) {
  const camera = controller.viewCamera;
  if (!camera?.eye || !camera?.target) return [1, 0, 0];
  const fx = camera.target[0] - camera.eye[0];
  const fy = camera.target[1] - camera.eye[1];
  const fz = camera.target[2] - camera.eye[2];
  const up = camera.up ?? [0, 1, 0];
  const rx = fy * up[2] - fz * up[1];
  const ry = fz * up[0] - fx * up[2];
  const rz = fx * up[1] - fy * up[0];
  const length = Math.hypot(rx, ry, rz);
  return length > 1e-9 ? [rx / length, ry / length, rz / length] : [1, 0, 0];
}

function viewPlaneNormalLocal(inverseWorldMatrix, controller) {
  const camera = controller.viewCamera;
  if (!camera?.eye || !camera?.target) return [0, 0, 1];
  const worldForward = [
    camera.target[0] - camera.eye[0],
    camera.target[1] - camera.eye[1],
    camera.target[2] - camera.eye[2],
  ];
  const localOrigin = transformPoint(inverseWorldMatrix, 0, 0, 0);
  const localTip = transformPoint(inverseWorldMatrix, worldForward[0], worldForward[1], worldForward[2]);
  const dx = localTip[0] - localOrigin[0];
  const dy = localTip[1] - localOrigin[1];
  const dz = localTip[2] - localOrigin[2];
  const length = Math.hypot(dx, dy, dz);
  return length > 1e-9 ? [dx / length, dy / length, dz / length] : [0, 0, 1];
}

/** Interactive Sculpt Mode controller bound to a Studio scene controller. */
export function createSculptMode({ controller, announce = () => {}, getRenderer = () => null, updatePart = updatePartVertices } = {}) {
  let state = null;
  let brush = 'draw';
  let falloff = DEFAULT_SCULPT_FALLOFF;
  let radius = DEFAULT_SCULPT_RADIUS;
  let strength = DEFAULT_SCULPT_STRENGTH;
  let remeshResolution = DEFAULT_SCULPT_REMESH_RESOLUTION;
  let multiresLevel = DEFAULT_SCULPT_MULTIRES_LEVEL;
  let dyntopoEnabled = false;
  let dyntopoDetail = DEFAULT_SCULPT_DYNTOPO_DETAIL;
  let activeFaceSet = 1;
  let hiddenMask = null;
  const symmetry = new Set();
  const radialState = createRadialState();
  const strokeOptions = createStrokeOptions();
  const surfaceState = createSurfaceBrushState();
  let cursor = null;
  let activeStroke = null;
  let writingOwnEntry = false;

  function geometrySpecOf(recipe, nodeId) {
    const node = recipe.nodes.find(candidate => candidate.id === nodeId);
    return recipe.geometries?.find(candidate => candidate.id === node?.geometry) ?? null;
  }

  function conversionOf(nodeId = controller.selectedNodeId) {
    if (!nodeId) return null;
    const spec = geometrySpecOf(controller.exportRecipe(), nodeId);
    return spec && CONVERTIBLE_PRIMITIVES.has(spec.type) ? spec : null;
  }

  function loadTarget(nodeId) {
    const recipe = controller.exportRecipe();
    const spec = geometrySpecOf(recipe, nodeId);
    if (!spec || spec.type !== 'mesh') return NEEDS_A_MESH;
    const parts = controller.scene.parts.filter(candidate => candidate.name === nodeId);
    const part = parts[0];
    const source = part ? meshEditSourceOf(part.geometry) : null;
    if (!source) return NEEDS_A_MESH;
    const inverseWorldMatrix = mat4.invert(mat4.create(), part.matrix) ?? mat4.create();
    if (hiddenMask && hiddenMask.length !== source.mesh.vertexCount) hiddenMask = null;
    state = {
      nodeId,
      geometryId: spec.id,
      part,
      parts,
      mesh: source.mesh,
      renderVertexSource: source.renderVertexSource,
      worldMatrix: part.matrix,
      inverseWorldMatrix,
      editCount: (spec.edits ?? []).length,
    };
    return null;
  }

  function enter(nodeId = controller.selectedNodeId) {
    if (!nodeId) {
      announce('Select a mesh or shape first to sculpt it.');
      return { ok: false, message: 'Select a mesh or shape first to sculpt it.' };
    }
    const recipe = controller.exportRecipe();
    const spec = geometrySpecOf(recipe, nodeId);
    if (!spec || (spec.type !== 'mesh' && !CONVERTIBLE_PRIMITIVES.has(spec.type))) {
      announce(NEEDS_A_MESH);
      return { ok: false, message: NEEDS_A_MESH };
    }
    if (spec.type !== 'mesh') {
      const { operations } = planOwnMesh(recipe, nodeId);
      if (operations.length > 0) controller.applyImportOperations(operations, { detail: { kind: 'topology', nodeId } });
    }
    hiddenMask = null;
    const error = loadTarget(nodeId);
    if (error) {
      announce(error);
      return { ok: false, message: error };
    }
    cursor = null;
    announce('Sculpt mode: drag to sculpt, Ctrl reverses, [ and ] resize, Esc leaves');
    return { ok: true, nodeId };
  }

  function restorePreviewGeometry() {
    if (!state || !activeStroke?.originalPositions) return;
    try {
      for (const candidate of state.parts) {
        updatePart(getRenderer(), candidate, activeStroke.originalPositions, activeStroke.originalNormals);
      }
    } catch {
      // Headless tests or static parts without mutable buffers ignore preview restore errors.
    }
  }

  function cancelStroke() {
    if (gestures.cancel() || detailTool.cancel()) return true;
    if (!activeStroke) return false;
    restorePreviewGeometry();
    activeStroke = null;
    return true;
  }

  function leave() {
    if (!state) return false;
    cancelStroke();
    gestures.cancel();
    detailTool.setActive(false);
    maskOverlay.dispose();
    state = null;
    hiddenMask = null;
    cursor = null;
    announce('');
    return true;
  }

  function refresh() {
    if (!state || writingOwnEntry) return false;
    const activeNodeId = controller.selectedNodeId;
    if (!activeNodeId || activeNodeId !== state.nodeId) {
      leave();
      return false;
    }
    if (loadTarget(activeNodeId)) {
      leave();
      return false;
    }
    return true;
  }

  function setBrush(name) {
    if (!SCULPT_BRUSHES.includes(name)) {
      throw new RangeError(`Unknown sculpt brush "${name}". Choose one of: ${SCULPT_BRUSHES.join(', ')}.`);
    }
    brush = name;
    detailTool.setActive(false);
    return brush;
  }

  function setRadius(value) {
    if (!Number.isFinite(value)) throw new TypeError('Sculpt brush radius must be a finite number.');
    radius = roundAmount(clampNumber(value, MIN_SCULPT_RADIUS, MAX_SCULPT_RADIUS));
    return radius;
  }

  function stepRadius(direction) {
    const factor = direction >= 0 ? RADIUS_STEP_FACTOR : 1 / RADIUS_STEP_FACTOR;
    return setRadius(radius * factor);
  }

  function setStrength(value) {
    if (!Number.isFinite(value)) throw new TypeError('Sculpt brush strength must be a finite number.');
    strength = roundAmount(clampNumber(value, MIN_SCULPT_STRENGTH, MAX_SCULPT_STRENGTH));
    return strength;
  }

  function brushSettings() {
    return {
      brush,
      radius,
      strength,
      spacingPercent: strokeOptions.spacingPercent,
      stabilisePercent: strokeOptions.stabilisePercent,
      autoMaskConnected: strokeOptions.autoMaskConnected,
      autoMaskFaceSet: strokeOptions.autoMaskFaceSet,
      ...radialState.settings(),
    };
  }

  function applyBrushSettings(settings) {
    setBrush(settings.brush);
    setRadius(settings.radius);
    setStrength(settings.strength);
    strokeOptions.setSpacing(settings.spacingPercent);
    strokeOptions.setStabilise(settings.stabilisePercent);
    strokeOptions.setAutoMaskConnected(settings.autoMaskConnected);
    strokeOptions.setAutoMaskFaceSet(settings.autoMaskFaceSet);
    radialState.apply(settings);
    return brushSettings();
  }

  /** Stored settings as valid ones, or null when the brush is unknown or a number is missing. */
  function sanitizeBrushSettings(settings) {
    if (!settings || !SCULPT_BRUSHES.includes(settings.brush)) return null;
    const numbers = [settings.radius, settings.strength, settings.spacingPercent, settings.stabilisePercent];
    if (!numbers.every(Number.isFinite)) return null;
    return {
      brush: settings.brush,
      radius: roundAmount(clampNumber(settings.radius, MIN_SCULPT_RADIUS, MAX_SCULPT_RADIUS)),
      strength: roundAmount(clampNumber(settings.strength, MIN_SCULPT_STRENGTH, MAX_SCULPT_STRENGTH)),
      spacingPercent: clampNumber(Math.round(settings.spacingPercent), MIN_SPACING_PERCENT, MAX_SPACING_PERCENT),
      stabilisePercent: clampNumber(Math.round(settings.stabilisePercent), 0, MAX_STABILISE_PERCENT),
      autoMaskConnected: Boolean(settings.autoMaskConnected),
      autoMaskFaceSet: Boolean(settings.autoMaskFaceSet),
      ...sanitizeRadialSettings(settings),
    };
  }

  function setFalloff(curve) {
    if (!SCULPT_FALLOFFS.includes(curve)) {
      throw new RangeError(`Unknown sculpt falloff "${String(curve)}". Choose one of: ${SCULPT_FALLOFFS.join(', ')}.`);
    }
    falloff = curve;
    return falloff;
  }

  function setRemeshResolution(value) {
    if (!Number.isFinite(value)) throw new TypeError('Voxel remesh resolution must be a finite number.');
    remeshResolution = Math.round(clampNumber(value, MIN_SCULPT_REMESH_RESOLUTION, MAX_SCULPT_REMESH_RESOLUTION));
    return remeshResolution;
  }

  function runAtomicEdits(edits, successMessage, extraResult = {}) {
    const { nodeId, geometryId } = state;
    writingOwnEntry = true;
    try {
      controller.applyImportOperations(
        [{ type: 'edit-mesh', geometry: geometryId, edits }],
        { detail: { kind: 'topology', nodeId } },
      );
    } catch (error) {
      const message = error?.message ?? String(error);
      announce(message);
      return { ok: false, message };
    } finally {
      writingOwnEntry = false;
      refresh();
    }
    if (successMessage) announce(successMessage);
    return { ok: true, ...extraResult };
  }

  function readyForMeshCommand(actionLabel) {
    if (!state) {
      const message = `Enter sculpt mode on a mesh before ${actionLabel}.`;
      announce(message);
      return { ok: false, message };
    }
    if (activeStroke) {
      const message = `Finish the current stroke before ${actionLabel}.`;
      announce(message);
      return { ok: false, message };
    }
    if (state.editCount >= MAX_LOG_ENTRIES) {
      const message = `This mesh already has ${MAX_LOG_ENTRIES} edits, the most one mesh holds, so it cannot take another edit.`;
      announce(message);
      return { ok: false, message };
    }
    return null;
  }

  function setMultiresLevel(value) {
    if (!Number.isFinite(value)) throw new TypeError('Multires level must be a finite number.');
    multiresLevel = Math.round(clampNumber(value, DEFAULT_SCULPT_MULTIRES_LEVEL, MAX_SCULPT_MULTIRES_LEVEL));
    return multiresLevel;
  }

  function applyMultires({ level = multiresLevel } = {}) {
    const targetLevel = setMultiresLevel(level);
    const blocked = readyForMeshCommand('applying multires');
    if (blocked) return blocked;
    if (targetLevel === 0) {
      const message = 'Multires level 0 is the base mesh.';
      announce(message);
      return { ok: true, level: 0, message };
    }
    return runAtomicEdits(
      [{ op: 'multires', levels: targetLevel, sculptLevel: targetLevel, mode: 'catmull_clark' }],
      `Applied Multires level ${targetLevel}`,
      { level: targetLevel },
    );
  }

  function toggleDyntopo(force) {
    dyntopoEnabled = force === undefined ? !dyntopoEnabled : Boolean(force);
    if (state) announce(dyntopoEnabled ? `Dyntopo enabled (detail ${dyntopoDetail})` : 'Dyntopo disabled');
    return dyntopoEnabled;
  }

  function setDyntopoDetail(value) {
    if (!Number.isFinite(value)) throw new TypeError('Dyntopo detail size must be a finite number.');
    dyntopoDetail = roundAmount(clampNumber(value, MIN_SCULPT_DYNTOPO_DETAIL, MAX_SCULPT_DYNTOPO_DETAIL));
    return dyntopoDetail;
  }

  function setActiveFaceSet(id) {
    if (!Number.isFinite(id) || Math.round(id) < 1) throw new RangeError('Face set ID must be a positive integer.');
    activeFaceSet = Math.round(id);
    return activeFaceSet;
  }

  function nextFaceSet() {
    activeFaceSet += 1;
    return activeFaceSet;
  }

  function applyWholeMaskStroke(type, strokeStrength, message) {
    const blocked = readyForMeshCommand('updating the sculpt mask');
    if (blocked) return blocked;
    const coverage = wholeMeshCoverage(state.mesh);
    const edit = {
      op: 'sculpt',
      strokes: [{ type, center: coverage.center, radius: coverage.radius, strength: strokeStrength, falloff: 'constant' }],
    };
    return runAtomicEdits([edit], message);
  }

  function invertMask() {
    return applyWholeMaskStroke('invert_mask', 1, 'Inverted sculpt mask');
  }

  function clearMask() {
    return applyWholeMaskStroke('mask', -1, 'Cleared sculpt mask');
  }

  function smoothMask() {
    return applyWholeMaskStroke('smooth_mask', 0.5, 'Smoothed sculpt mask');
  }

  function hideMasked() {
    if (!state) {
      const message = 'Enter sculpt mode on a mesh before hiding masked vertices.';
      announce(message);
      return { ok: false, message };
    }
    const maskData = state.mesh.attributes.point.mask?.data;
    if (!maskData) {
      const message = 'Paint a mask first before hiding masked vertices.';
      announce(message);
      return { ok: false, message };
    }
    const nextHidden = new Uint8Array(state.mesh.vertexCount);
    let hiddenVertices = 0;
    for (let vertex = 0; vertex < state.mesh.vertexCount; vertex++) {
      if (maskData[vertex] >= 0.5) {
        nextHidden[vertex] = 1;
        hiddenVertices += 1;
      }
    }
    if (hiddenVertices === 0) {
      const message = 'Paint a mask first before hiding masked vertices.';
      announce(message);
      return { ok: false, message };
    }
    const visibleRule = visibleFaceRuleOf(state.mesh, nextHidden);
    if (!visibleRule) {
      const message = 'Leave at least some unmasked faces visible.';
      announce(message);
      return { ok: false, message };
    }
    hiddenMask = nextHidden;
    announce(`Hid ${hiddenVertices} masked ${hiddenVertices === 1 ? 'vertex' : 'vertices'}`);
    return { ok: true, hiddenCount: hiddenVertices, visibleFaceCount: visibleRule.faces.length };
  }

  function showAllFaceSets() {
    if (!state) {
      const message = 'Enter sculpt mode on a mesh before showing all face sets.';
      announce(message);
      return { ok: false, message };
    }
    const hadHidden = hiddenMask !== null;
    hiddenMask = null;
    const faceSetData = state.mesh.attributes.face?.face_set?.data;
    const sets = new Set();
    if (faceSetData) {
      for (let face = 0; face < faceSetData.length; face++) {
        if (faceSetData[face] > 0) sets.add(faceSetData[face]);
      }
    }
    const message = hadHidden
      ? `Revealed all faces and face sets (${sets.size})`
      : `Showing all face sets (${sets.size})`;
    announce(message);
    return { ok: true, faceSetCount: sets.size, revealed: hadHidden };
  }

  function extractActiveFaceSet() {
    const blocked = readyForMeshCommand('extracting a face set');
    if (blocked) return blocked;
    const faceSetData = state.mesh.attributes.face?.face_set?.data;
    if (!faceSetData) {
      const message = 'Paint a face set first before extracting.';
      announce(message);
      return { ok: false, message };
    }
    let targetSet = activeFaceSet;
    let faces = [];
    for (let face = 0; face < faceSetData.length; face++) {
      if (faceSetData[face] === targetSet) faces.push(face);
    }
    if (faces.length === 0) {
      const firstNonZero = faceSetData.find(value => value > 0) ?? 0;
      if (firstNonZero > 0) {
        targetSet = firstNonZero;
        for (let face = 0; face < faceSetData.length; face++) {
          if (faceSetData[face] === targetSet) faces.push(face);
        }
      }
    }
    if (faces.length === 0) {
      const message = 'Paint a face set first before extracting.';
      announce(message);
      return { ok: false, message };
    }
    if (faces.length >= state.mesh.faceCount) {
      const message = 'Cannot extract every face; leave at least one face behind.';
      announce(message);
      return { ok: false, message };
    }
    const { nodeId } = state;
    const takenIds = new Set(controller.exportRecipe().nodes.map(node => node.id));
    let partId = `${nodeId}-faceset-${targetSet}`;
    for (let suffix = 2; takenIds.has(partId); suffix += 1) partId = `${nodeId}-faceset-${targetSet}-${suffix}`;
    writingOwnEntry = true;
    try {
      controller.applyImportOperations(
        [{ type: 'separate-faces', node: nodeId, faces, id: partId }],
        { detail: { kind: 'topology', nodeId } },
      );
    } catch (error) {
      const message = error?.message ?? String(error);
      announce(message);
      return { ok: false, message };
    } finally {
      writingOwnEntry = false;
      refresh();
    }
    announce(`Extracted ${faces.length} ${faces.length === 1 ? 'face' : 'faces'} into ${partId}`);
    return { ok: true, nodeId: partId, faceSet: targetSet, faceCount: faces.length };
  }

  function askSculptAssist(prompt) {
    const activeNodeId = state?.nodeId ?? controller.selectedNodeId ?? null;
    const nodeLabel = activeNodeId
      ? controller.exportRecipe().nodes.find(candidate => candidate.id === activeNodeId)?.label ?? activeNodeId
      : null;
    return dispatchSculptAssist({ prompt, nodeId: activeNodeId, label: nodeLabel, announce });
  }

  function voxelRemesh({ resolution = remeshResolution, mode = 'voxel' } = {}) {
    if (!state) {
      const message = 'Enter sculpt mode on a mesh before remeshing.';
      announce(message);
      return { ok: false, message };
    }
    if (activeStroke) {
      const message = 'Finish the current stroke before remeshing.';
      announce(message);
      return { ok: false, message };
    }
    if (state.editCount >= MAX_LOG_ENTRIES) {
      const message = `This mesh already has ${MAX_LOG_ENTRIES} edits, the most one mesh holds, so it cannot take a remesh.`;
      announce(message);
      return { ok: false, message };
    }
    if (!SCULPT_REMESH_MODES.includes(mode)) {
      throw new RangeError(`Unknown remesh mode "${String(mode)}". Choose one of: ${SCULPT_REMESH_MODES.join(', ')}.`);
    }
    const targetResolution = setRemeshResolution(resolution);
    return runAtomicEdits(
      [{ op: 'remesh', mode, resolution: targetResolution }],
      `Voxel remeshed at resolution ${targetResolution}`,
      { resolution: targetResolution, mode },
    );
  }

  function toggleSymmetry(axis) {
    if (!['x', 'y', 'z'].includes(axis)) {
      throw new RangeError(`Sculpt symmetry axis must be x, y, or z, not "${axis}".`);
    }
    if (symmetry.has(axis)) symmetry.delete(axis);
    else symmetry.add(axis);
    return symmetry.has(axis);
  }

  function localRay(pixelX, pixelY) {
    const worldRay = controller.screenRay?.(pixelX, pixelY);
    if (!worldRay) return null;
    const origin = transformPoint(state.inverseWorldMatrix, worldRay.origin[0], worldRay.origin[1], worldRay.origin[2]);
    const tip = transformPoint(
      state.inverseWorldMatrix,
      worldRay.origin[0] + worldRay.direction[0],
      worldRay.origin[1] + worldRay.direction[1],
      worldRay.origin[2] + worldRay.direction[2],
    );
    const dx = tip[0] - origin[0];
    const dy = tip[1] - origin[1];
    const dz = tip[2] - origin[2];
    const length = Math.hypot(dx, dy, dz);
    if (length <= 1e-12) return null;
    return { origin, direction: [dx / length, dy / length, dz / length] };
  }

  function raycastSurface(pixelX, pixelY) {
    if (!state) return null;
    const ray = localRay(pixelX, pixelY);
    if (!ray) return null;
    const geometry = state.part.geometry;
    const positions = geometry.positions;
    const indices = geometry.indices;
    const triangleVertices = indices ? indices.length : Math.floor(positions.length / 3);
    let bestDistance = Infinity;
    for (let offset = 0; offset + 2 < triangleVertices; offset += 3) {
      const aIndex = indices ? indices[offset] : offset;
      const bIndex = indices ? indices[offset + 1] : offset + 1;
      const cIndex = indices ? indices[offset + 2] : offset + 2;
      const distance = rayTriangleDistance(
        ray.origin,
        ray.direction,
        vertexAt(positions, aIndex),
        vertexAt(positions, bIndex),
        vertexAt(positions, cIndex),
      );
      if (distance !== null && distance < bestDistance) bestDistance = distance;
    }
    if (!Number.isFinite(bestDistance)) return null;
    const localPoint = [
      ray.origin[0] + ray.direction[0] * bestDistance,
      ray.origin[1] + ray.direction[1] * bestDistance,
      ray.origin[2] + ray.direction[2] * bestDistance,
    ];
    const worldPoint = transformPoint(state.worldMatrix, localPoint[0], localPoint[1], localPoint[2]);
    return { localPoint, worldPoint, distance: bestDistance };
  }

  function cursorScreenRadius(hit) {
    const project = controller.worldPointProjector?.();
    if (!hit || !project) return FALLBACK_CURSOR_PIXELS;
    const right = screenRightVector(controller);
    const center = project(hit.worldPoint);
    const edge = project([
      hit.worldPoint[0] + right[0] * radius,
      hit.worldPoint[1] + right[1] * radius,
      hit.worldPoint[2] + right[2] * radius,
    ]);
    const measured = center.visible && edge.visible ? Math.hypot(edge.x - center.x, edge.y - center.y) : FALLBACK_CURSOR_PIXELS;
    return clampNumber(measured, 6, 200);
  }

  function hover(pixelX, pixelY) {
    if (!state) {
      cursor = null;
      return null;
    }
    const hit = raycastSurface(pixelX, pixelY);
    cursor = hit
      ? { pixelX, pixelY, screenRadius: cursorScreenRadius(hit), localPoint: hit.localPoint }
      : { pixelX, pixelY, screenRadius: FALLBACK_CURSOR_PIXELS, localPoint: null };
    return cursor;
  }

  function uploadWorkingPreview() {
    if (!activeStroke || !state) return;
    try {
      gatherRenderPositions({ positions: activeStroke.workingMesh.positions }, state.renderVertexSource, activeStroke.renderPositions);
      previewNormalsOf(activeStroke.indices, activeStroke.renderPositions, activeStroke.renderNormals);
      for (const candidate of state.parts) {
        updatePart(getRenderer(), candidate, activeStroke.renderPositions, activeStroke.renderNormals);
      }
    } catch {
      // Static or headless parts skip live buffer uploads cleanly.
    }
  }

  function dabBudgetReached() {
    if (!activeStroke) return true;
    const visitLimit = Math.max(1, Math.floor(MAX_SCULPT_VISITS / Math.max(1, state.mesh.vertexCount)));
    return activeStroke.strokes.length >= Math.min(MAX_SCULPT_STROKES, visitLimit);
  }

  function activeSelectRule() {
    if (!state) return null;
    return visibleFaceRuleOf(state.mesh, hiddenMask);
  }

  function applyDab(dab) {
    if (!activeStroke || dabBudgetReached()) return false;
    const symmetryAxes = [...symmetry];
    const result = sculptMesh(activeStroke.workingMesh, {
      select: activeStroke.selectRule,
      strokes: [dab],
      symmetry: symmetryAxes,
      radial: radialState.radial,
    });
    activeStroke.workingMesh = result.mesh;
    activeStroke.strokes.push(dab);
    uploadWorkingPreview();
    return true;
  }

  function buildDab(center, delta = null, overrideStrength = null) {
    const baseStrength = overrideStrength ?? (activeStroke.invert ? -strength : strength);
    const signedStrength = roundAmount(baseStrength);
    let resolvedStrength = signedStrength;
    if (brush === 'faceSet') {
      resolvedStrength = activeStroke.invert ? -activeFaceSet : activeFaceSet;
    } else if (UNIT_CLAMP_BRUSHES.has(brush)) {
      resolvedStrength = clampNumber(Math.abs(signedStrength), 0, 1);
    } else if (SIGNED_UNIT_BRUSHES.has(brush)) {
      resolvedStrength = clampNumber(signedStrength, -1, 1);
    }
    const dab = {
      type: brush,
      center: roundVector3(center),
      radius,
      strength: resolvedStrength,
      falloff,
    };
    if (brush === 'grab' || brush === 'clayThumb' || (DELTA_RECIPE_CONVERT_BRUSHES.has(brush) && delta !== null)) {
      dab.delta = roundVector3(delta ?? [0, 0, 0]);
    }
    if (brush === 'crease') dab.pinch = 0.5;
    Object.assign(dab, surfaceState.strokeFieldsFor(brush));
    return dab;
  }

  function beginStroke(pixelX, pixelY, { invert = false } = {}) {
    if (!state) return false;
    if (gestures.active) return gestures.begin(pixelX, pixelY);
    if (detailTool.active) return detailTool.begin(pixelX, pixelY);
    if (state.editCount >= MAX_LOG_ENTRIES) {
      announce(`This mesh already has ${MAX_LOG_ENTRIES} edits, the most one mesh holds, so it cannot take another sculpt.`);
      return false;
    }
    const hit = raycastSurface(pixelX, pixelY);
    if (!hit) return false;
    activeStroke = newActiveStroke({
      invert: Boolean(invert),
      selectRule: intersectRules(activeSelectRule(), autoMaskRule(state.mesh, hit.localPoint, {
        connected: strokeOptions.autoMaskConnected,
        faceSet: strokeOptions.autoMaskFaceSet,
      })),
      point: hit.localPoint,
    });
    hover(pixelX, pixelY);
    if (!ANCHORED_DRAG_BRUSHES.has(brush) && brush !== 'snakeHook') {
      applyDab(buildDab(hit.localPoint));
    }
    return true;
  }

  function newActiveStroke({ invert, selectRule, point }) {
    const geometry = state.part.geometry;
    const originalPositions = Float32Array.from(geometry.positions);
    const originalNormals = Float32Array.from(geometry.normals);
    const indices = wholeGeometryOfParts(state.parts).indices;
    return {
      invert,
      selectRule,
      brushPoint: point,
      spacingCarry: 0,
      workingMesh: state.mesh,
      originalPositions,
      originalNormals,
      renderPositions: new Float32Array(originalPositions.length),
      renderNormals: new Float32Array(originalNormals.length),
      indices,
      strokes: [],
      lastCenter: point,
      grabAnchor: point,
      lastPlanePoint: point,
      grabMesh: state.mesh,
      grabNormal: viewPlaneNormalLocal(state.inverseWorldMatrix, controller),
    };
  }

  /** A full stroke is committed as its own edit and the drag goes on in a new one, so a long drag never goes dead. */
  function applyDabOrContinue(dab) {
    if (applyDab(dab)) return true;
    if (!activeStroke || !dabBudgetReached()) return false;
    const previous = activeStroke;
    if (!commitActiveStroke()) return false;
    if (state.editCount >= MAX_LOG_ENTRIES) {
      announce(`This mesh already has ${MAX_LOG_ENTRIES} edits, the most one mesh holds, so it cannot take another sculpt.`);
      return false;
    }
    activeStroke = {
      ...newActiveStroke({ invert: previous.invert, selectRule: previous.selectRule, point: previous.lastCenter }),
      brushPoint: previous.brushPoint,
      spacingCarry: previous.spacingCarry,
    };
    return applyDab(dab);
  }

  function planePointAtPixel(pixelX, pixelY, anchor, normal) {
    const ray = localRay(pixelX, pixelY);
    if (!ray) return null;
    const denom = ray.direction[0] * normal[0] + ray.direction[1] * normal[1] + ray.direction[2] * normal[2];
    if (Math.abs(denom) < 1e-8) return null;
    const diff = [anchor[0] - ray.origin[0], anchor[1] - ray.origin[1], anchor[2] - ray.origin[2]];
    const distance = (diff[0] * normal[0] + diff[1] * normal[1] + diff[2] * normal[2]) / denom;
    if (!Number.isFinite(distance) || distance <= 0) return null;
    return [
      ray.origin[0] + ray.direction[0] * distance,
      ray.origin[1] + ray.direction[1] * distance,
      ray.origin[2] + ray.direction[2] * distance,
    ];
  }

  function moveStroke(pixelX, pixelY) {
    if (gestures.dragging) return gestures.move(pixelX, pixelY);
    if (detailTool.dragging) return detailTool.move(pixelX, pixelY);
    if (!activeStroke || !state) return false;
    hover(pixelX, pixelY);
    if (ANCHORED_DRAG_BRUSHES.has(brush)) {
      const point = planePointAtPixel(pixelX, pixelY, activeStroke.grabAnchor, activeStroke.grabNormal);
      if (!point) return false;
      const delta = [
        point[0] - activeStroke.grabAnchor[0],
        point[1] - activeStroke.grabAnchor[1],
        point[2] - activeStroke.grabAnchor[2],
      ];
      let dab;
      if (brush === 'rotate') {
        const right = screenRightVector(controller);
        const projection = delta[0] * right[0] + delta[1] * right[1] + delta[2] * right[2];
        const signedAngle = clampNumber((projection / Math.max(0.05, radius)) * Math.PI * (activeStroke.invert ? -strength : strength), -Math.PI, Math.PI);
        dab = buildDab(activeStroke.grabAnchor, null, signedAngle);
      } else {
        dab = buildDab(activeStroke.grabAnchor, delta);
      }
      const result = sculptMesh(activeStroke.grabMesh, {
        select: activeStroke.selectRule,
        strokes: [dab],
        symmetry: [...symmetry],
        radial: radialState.radial,
      });
      activeStroke.workingMesh = result.mesh;
      activeStroke.strokes = [dab];
      uploadWorkingPreview();
      return true;
    }
    if (brush === 'snakeHook') {
      const point = planePointAtPixel(pixelX, pixelY, activeStroke.lastPlanePoint, activeStroke.grabNormal);
      if (!point) return false;
      const delta = [
        point[0] - activeStroke.lastPlanePoint[0],
        point[1] - activeStroke.lastPlanePoint[1],
        point[2] - activeStroke.lastPlanePoint[2],
      ];
      if (Math.hypot(delta[0], delta[1], delta[2]) < strokeOptions.spacingFor(radius)) return false;
      const dab = buildDab(activeStroke.lastPlanePoint, delta);
      activeStroke.lastPlanePoint = point;
      return applyDab(dab);
    }
    const hit = raycastSurface(pixelX, pixelY);
    if (!hit) return false;
    // The brush trails the pointer on a rope, then dabs fall at an even distance along the brush's path.
    const brushPoint = ropeStep(activeStroke.brushPoint, hit.localPoint, strokeOptions.ropeLengthFor(radius));
    const segment = resampleSegment(activeStroke.lastCenter, brushPoint, strokeOptions.spacingFor(radius), activeStroke.spacingCarry);
    activeStroke.brushPoint = brushPoint;
    activeStroke.lastCenter = segment.reached;
    activeStroke.spacingCarry = segment.carry;
    let applied = false;
    for (const center of segment.dabs) {
      if (!activeStroke) break;
      applied = applyDabOrContinue(buildDab(center)) || applied;
    }
    return applied;
  }

  function endStroke() {
    if (gestures.dragging) return gestures.end();
    if (detailTool.dragging) return detailTool.end();
    return commitActiveStroke();
  }

  function commitActiveStroke() {
    if (!activeStroke || !state) return false;
    const strokeToCommit = activeStroke;
    activeStroke = null;
    if (strokeToCommit.strokes.length === 0) {
      restorePreviewGeometry();
      return false;
    }
    const symmetryAxes = [...symmetry];
    const commitStrokes = recipeSafeStrokes(strokeToCommit.strokes);
    const edit = { op: 'sculpt', strokes: commitStrokes };
    if (strokeToCommit.selectRule) edit.select = strokeToCommit.selectRule;
    if (symmetryAxes.length > 0) edit.symmetry = symmetryAxes;
    if (radialState.radial) edit.radial = radialState.radial;
    const edits = [];
    const radialNotice = radialState.dyntopoNotice(dyntopoEnabled);
    if (radialNotice) announce(radialNotice);
    if (dyntopoEnabled && !radialState.radial && state.editCount + 1 < MAX_LOG_ENTRIES) {
      const edges = dyntopoRefineEdges(state.mesh, commitStrokes, symmetryAxes, dyntopoDetail);
      if (edges.length > 0) edits.push({ op: 'subdivide_edges', edges: { edges }, cuts: 1 });
    }
    edits.push(edit);
    const { nodeId, geometryId } = state;
    writingOwnEntry = true;
    try {
      controller.applyImportOperations(
        [{ type: 'edit-mesh', geometry: geometryId, edits }],
        { detail: { kind: 'topology', nodeId } },
      );
    } finally {
      writingOwnEntry = false;
      refresh();
    }
    return true;
  }

  function draw(documentReference, svg) {
    if (state) maskOverlay.draw(documentReference, svg, { mesh: state.mesh, worldMatrix: state.worldMatrix, project: controller.worldPointProjector?.() });
    if (state && gestures.active) {
      gestures.draw(documentReference, svg);
      return;
    }
    if (!state || !cursor) return;
    const { pixelX, pixelY, screenRadius } = cursor;
    const diameter = screenRadius * 2;
    const path = documentReference.createElementNS(SVG_NAMESPACE, 'path');
    path.setAttribute('class', 'crucible-studio-sculpt-cursor');
    path.setAttribute('d', `M${(pixelX - screenRadius).toFixed(1)} ${pixelY.toFixed(1)}a${screenRadius} ${screenRadius} 0 1 0 ${diameter} 0a${screenRadius} ${screenRadius} 0 1 0 ${-diameter} 0`);
    svg.append(path);
  }

  const maskOverlay = createMaskOverlay({ announce });
  const gestures = createSculptGestures({
    controller,
    announce,
    host: {
      target: () => (state ? { mesh: state.mesh, worldMatrix: state.worldMatrix } : null),
      ready: () => readyForMeshCommand('applying a gesture'),
      commit: (edits, message, extra) => runAtomicEdits(edits, message, extra),
      hiddenMask: () => hiddenMask,
      activeFaceSet: () => activeFaceSet,
    },
  });

  function readyToRefine() {
    const blocked = readyForMeshCommand('using the Refine tool');
    if (blocked) return blocked;
    if (!hiddenMask) return null;
    const message = 'Show all faces before refining: Refine would change the faces that are hidden.';
    announce(message);
    return { ok: false, message };
  }

  const detailTool = createDetailTool({
    host: {
      target: () => (state ? { mesh: state.mesh } : null),
      ready: () => readyToRefine(),
      radialOn: () => Boolean(radialState.radial),
      raycast: raycastSurface,
      radius: () => radius,
      symmetry: () => [...symmetry],
      commit: (edits, message) => runAtomicEdits(edits, message),
    },
  });

  return Object.freeze({
    gestures,
    detail: detailTool,
    strokeOptions,
    surfaceBrushes: surfaceState,
    setRedrawWake: callback => maskOverlay.setWake(callback),
    conversionOf,
    enter,
    leave,
    refresh,
    hover,
    beginStroke,
    moveStroke,
    endStroke,
    cancelStroke,
    draw,
    setBrush,
    setFalloff,
    brushSettings,
    applyBrushSettings,
    sanitizeBrushSettings,
    setRadius,
    stepRadius,
    setStrength,
    setRemeshResolution,
    voxelRemesh,
    setMultiresLevel,
    applyMultires,
    toggleDyntopo,
    setDyntopoDetail,
    toggleSymmetry,
    invertMask,
    clearMask,
    smoothMask,
    hideMasked,
    setActiveFaceSet,
    nextFaceSet,
    showAllFaceSets,
    extractActiveFaceSet,
    askSculptAssist,
    get active() { return state !== null; },
    get stroking() { return activeStroke !== null; },
    get nodeId() { return state?.nodeId ?? null; },
    get brush() { return brush; },
    get falloff() { return falloff; },
    get radius() { return radius; },
    get strength() { return strength; },
    get remeshResolution() { return remeshResolution; },
    get multiresLevel() { return multiresLevel; },
    get dyntopoEnabled() { return dyntopoEnabled; },
    get dyntopoDetail() { return dyntopoDetail; },
    get activeFaceSet() { return activeFaceSet; },
    get hiddenCount() { return hiddenMask ? hiddenMask.reduce((sum, flag) => sum + flag, 0) : 0; },
    get symmetry() { return [...symmetry]; },
    radial: radialState,
  });
}

function createDomElement(documentReference, tag, properties = {}, ...children) {
  const element = documentReference.createElement(tag);
  if (properties.className) element.className = properties.className;
  if (properties.textContent !== undefined) element.textContent = properties.textContent;
  for (const [name, value] of Object.entries(properties.attributes ?? {})) element.setAttribute(name, value);
  for (const [key, value] of Object.entries(properties.dataset ?? {})) element.dataset[key] = value;
  element.append(...children);
  return element;
}

/** Floating viewport bar shown while Interactive Sculpt Mode is active. */
export function createSculptBar({ documentReference, sculptMode, onLeave = () => sculptMode.leave(), onUpdate = () => {}, presetStorage } = {}) {
  const brushButtons = [];
  const brushGroups = SCULPT_BRUSH_GROUPS.map(group => {
    const buttons = group.brushes.map(name => {
      const button = createDomElement(documentReference, 'button', {
        className: 'crucible-studio-sculpt-chip',
        textContent: BRUSH_LABELS[name] ?? name,
        dataset: { sculptBrush: name, sculptBrushGroup: group.id },
        attributes: { type: 'button', 'aria-pressed': name === sculptMode.brush ? 'true' : 'false' },
      });
      button.addEventListener('click', () => {
        sculptMode.setBrush(name);
        sync();
        onUpdate();
      });
      brushButtons.push(button);
      return button;
    });
    return createDomElement(
      documentReference,
      'div',
      { className: 'crucible-studio-sculpt-brush-group', dataset: { sculptGroup: group.id } },
      createDomElement(documentReference, 'span', { className: 'crucible-studio-sculpt-group-title', textContent: group.label }),
      ...buttons,
    );
  });

  const actionButton = (label, datasetKey, onClick, ariaLabel = label) => {
    const button = createDomElement(documentReference, 'button', {
      className: 'crucible-studio-sculpt-chip',
      textContent: label,
      dataset: { [datasetKey]: 'true' },
      attributes: { type: 'button', 'aria-label': ariaLabel },
    });
    button.addEventListener('click', () => {
      onClick();
      sync();
      onUpdate();
    });
    return button;
  };

  const radiusInput = createDomElement(documentReference, 'input', {
    className: 'crucible-studio-sculpt-slider',
    attributes: {
      type: 'range',
      min: String(MIN_SCULPT_RADIUS),
      max: String(MAX_SCULPT_RADIUS),
      step: '0.01',
      value: String(sculptMode.radius),
      'aria-label': 'Sculpt brush radius',
    },
  });
  radiusInput.addEventListener('input', () => {
    sculptMode.setRadius(Number(radiusInput.value));
    sync();
    onUpdate();
  });

  const strengthInput = createDomElement(documentReference, 'input', {
    className: 'crucible-studio-sculpt-slider',
    attributes: {
      type: 'range',
      min: String(MIN_SCULPT_STRENGTH),
      max: String(MAX_SCULPT_STRENGTH),
      step: '0.01',
      value: String(sculptMode.strength),
      'aria-label': 'Sculpt brush strength',
    },
  });
  strengthInput.addEventListener('input', () => {
    sculptMode.setStrength(Number(strengthInput.value));
    sync();
    onUpdate();
  });

  const symmetryButtons = ['x', 'y', 'z'].map(axis => {
    const button = createDomElement(documentReference, 'button', {
      className: 'crucible-studio-sculpt-chip',
      textContent: axis.toUpperCase(),
      dataset: { sculptSymmetry: axis },
      attributes: { type: 'button', 'aria-pressed': 'false', 'aria-label': `Mirror sculpt strokes on ${axis.toUpperCase()}` },
    });
    button.addEventListener('click', () => {
      sculptMode.toggleSymmetry(axis);
      sync();
      onUpdate();
    });
    return button;
  });

  const falloffSelect = createDomElement(
    documentReference,
    'select',
    {
      className: 'crucible-studio-sculpt-select',
      dataset: { sculptFalloff: 'true' },
      attributes: { 'aria-label': 'Sculpt brush falloff' },
    },
    ...SCULPT_FALLOFFS.map(curve => createDomElement(documentReference, 'option', {
      textContent: FALLOFF_LABELS[curve] ?? curve,
      attributes: { value: curve },
    })),
  );
  falloffSelect.value = sculptMode.falloff;
  falloffSelect.addEventListener('change', () => {
    sculptMode.setFalloff(falloffSelect.value);
    sync();
    onUpdate();
  });

  const remeshInput = createDomElement(documentReference, 'input', {
    className: 'crucible-studio-sculpt-number',
    dataset: { sculptRemeshResolution: 'true' },
    attributes: {
      type: 'number',
      min: String(MIN_SCULPT_REMESH_RESOLUTION),
      max: String(MAX_SCULPT_REMESH_RESOLUTION),
      step: '4',
      value: String(sculptMode.remeshResolution),
      'aria-label': 'Voxel remesh resolution',
    },
  });
  remeshInput.addEventListener('change', () => {
    const parsed = Number(remeshInput.value);
    if (remeshInput.value !== '' && Number.isFinite(parsed)) sculptMode.setRemeshResolution(parsed);
    sync();
    onUpdate();
  });

  const remeshButton = actionButton('Voxel Remesh', 'sculptRemesh', () => sculptMode.voxelRemesh({ resolution: sculptMode.remeshResolution }), 'Voxel remesh sculpt mesh');

  const multiresInput = createDomElement(documentReference, 'input', {
    className: 'crucible-studio-sculpt-number',
    dataset: { sculptMultiresLevel: 'true' },
    attributes: {
      type: 'number',
      min: String(DEFAULT_SCULPT_MULTIRES_LEVEL),
      max: String(MAX_SCULPT_MULTIRES_LEVEL),
      step: '1',
      value: String(sculptMode.multiresLevel),
      'aria-label': 'Multires level',
    },
  });
  multiresInput.addEventListener('change', () => {
    const parsed = Number(multiresInput.value);
    if (multiresInput.value !== '' && Number.isFinite(parsed)) sculptMode.setMultiresLevel(parsed);
    sync();
    onUpdate();
  });
  const multiresButton = actionButton('Apply Multires', 'sculptMultiresApply', () => sculptMode.applyMultires({ level: sculptMode.multiresLevel }), 'Apply multires level');

  const dyntopoToggle = createDomElement(documentReference, 'button', {
    className: 'crucible-studio-sculpt-chip',
    textContent: 'Dyntopo',
    dataset: { sculptDyntopo: 'true' },
    attributes: { type: 'button', 'aria-pressed': sculptMode.dyntopoEnabled ? 'true' : 'false', 'aria-label': 'Toggle dynamic topology detail' },
  });
  dyntopoToggle.addEventListener('click', () => {
    sculptMode.toggleDyntopo();
    sync();
    onUpdate();
  });
  const dyntopoDetailInput = createDomElement(documentReference, 'input', {
    className: 'crucible-studio-sculpt-number',
    dataset: { sculptDyntopoDetail: 'true' },
    attributes: {
      type: 'number',
      min: String(MIN_SCULPT_DYNTOPO_DETAIL),
      max: String(MAX_SCULPT_DYNTOPO_DETAIL),
      step: '0.01',
      value: String(sculptMode.dyntopoDetail),
      'aria-label': 'Dyntopo detail size',
    },
  });
  dyntopoDetailInput.addEventListener('change', () => {
    const parsed = Number(dyntopoDetailInput.value);
    if (dyntopoDetailInput.value !== '' && Number.isFinite(parsed)) sculptMode.setDyntopoDetail(parsed);
    sync();
    onUpdate();
  });

  const maskButtons = [
    actionButton('Invert Mask', 'sculptMaskInvert', () => sculptMode.invertMask()),
    actionButton('Clear Mask', 'sculptMaskClear', () => sculptMode.clearMask()),
    actionButton('Smooth Mask', 'sculptMaskSmooth', () => sculptMode.smoothMask()),
    actionButton('Hide Masked', 'sculptMaskHide', () => sculptMode.hideMasked()),
  ];

  const faceSetIdInput = createDomElement(documentReference, 'input', {
    className: 'crucible-studio-sculpt-number',
    dataset: { sculptFaceSetId: 'true' },
    attributes: { type: 'number', min: '1', max: '999', step: '1', value: String(sculptMode.activeFaceSet), 'aria-label': 'Active face set ID' },
  });
  faceSetIdInput.addEventListener('change', () => {
    const parsed = Number(faceSetIdInput.value);
    if (faceSetIdInput.value !== '' && Number.isFinite(parsed) && parsed >= 1) sculptMode.setActiveFaceSet(parsed);
    sync();
    onUpdate();
  });

  const faceSetButtons = [
    actionButton('Show All Face Sets', 'sculptFaceSetsShowAll', () => sculptMode.showAllFaceSets()),
    actionButton('Extract Active Face Set', 'sculptFaceSetExtract', () => sculptMode.extractActiveFaceSet()),
  ];

  const doneButton = createDomElement(documentReference, 'button', {
    className: 'crucible-studio-sculpt-chip',
    textContent: 'Done',
    dataset: { sculptDone: 'true' },
    attributes: { type: 'button' },
  });
  doneButton.addEventListener('click', () => onLeave());

  sculptMode.setRedrawWake(onUpdate);
  const gestureControls = createSculptGestureControls({ documentReference, gestures: sculptMode.gestures, onUpdate });
  const detailControls = createDetailControls({ documentReference, sculptMode, detailTool: sculptMode.detail, onUpdate });
  const assistRow = createSculptAssistSection({ documentReference, sculptMode, onUpdate });
  const radialControl = createRadialControl({ documentReference, radialState: sculptMode.radial, onUpdate });
  const surfaceControls = createSurfaceBrushControls({ documentReference, sculptMode, surfaceState: sculptMode.surfaceBrushes, onUpdate });
  const strokePanel = createStrokePanel({ documentReference, sculptMode, onUpdate, storage: presetStorage });

  const element = createDomElement(
    documentReference,
    'div',
    {
      className: 'crucible-studio-sculpt-bar crucible-studio-island',
      attributes: { role: 'toolbar', 'aria-label': 'Sculpt tools' },
    },
    createDomElement(documentReference, 'div', { className: 'crucible-studio-sculpt-brushes' }, ...brushGroups),
    createDomElement(
      documentReference,
      'div',
      { className: 'crucible-studio-sculpt-controls' },
      createDomElement(documentReference, 'label', { className: 'crucible-studio-sculpt-field' }, createDomElement(documentReference, 'span', { textContent: 'Size' }), radiusInput),
      createDomElement(documentReference, 'label', { className: 'crucible-studio-sculpt-field' }, createDomElement(documentReference, 'span', { textContent: 'Strength' }), strengthInput),
      createDomElement(documentReference, 'label', { className: 'crucible-studio-sculpt-field' }, createDomElement(documentReference, 'span', { textContent: 'Falloff' }), falloffSelect),
      createDomElement(documentReference, 'div', { className: 'crucible-studio-sculpt-group' }, createDomElement(documentReference, 'span', { className: 'crucible-studio-sculpt-label', textContent: 'Sym' }), ...symmetryButtons),
      radialControl.element,
      surfaceControls.element,
      strokePanel.trigger,
      doneButton,
    ),
    createDomElement(
      documentReference,
      'div',
      { className: 'crucible-studio-sculpt-row' },
      createDomElement(documentReference, 'div', { className: 'crucible-studio-sculpt-remesh' }, createDomElement(documentReference, 'label', { className: 'crucible-studio-sculpt-field' }, createDomElement(documentReference, 'span', { textContent: 'Res' }), remeshInput), remeshButton),
      createDomElement(documentReference, 'div', { className: 'crucible-studio-sculpt-remesh' }, createDomElement(documentReference, 'label', { className: 'crucible-studio-sculpt-field' }, createDomElement(documentReference, 'span', { textContent: 'Multires' }), multiresInput), multiresButton),
      createDomElement(documentReference, 'div', { className: 'crucible-studio-sculpt-remesh' }, dyntopoToggle, createDomElement(documentReference, 'label', { className: 'crucible-studio-sculpt-field' }, createDomElement(documentReference, 'span', { textContent: 'Detail' }), dyntopoDetailInput)),
    ),
    detailControls.element,
    createDomElement(
      documentReference,
      'div',
      { className: 'crucible-studio-sculpt-row' },
      createDomElement(documentReference, 'div', { className: 'crucible-studio-sculpt-group' }, createDomElement(documentReference, 'span', { className: 'crucible-studio-sculpt-label', textContent: 'Mask' }), ...maskButtons),
      createDomElement(documentReference, 'div', { className: 'crucible-studio-sculpt-group' }, createDomElement(documentReference, 'span', { className: 'crucible-studio-sculpt-label', textContent: 'Set' }), faceSetIdInput, ...faceSetButtons),
    ),
    gestureControls.element,
    assistRow,
    strokePanel.popover,
  );
  element.hidden = true;

  function sync() {
    element.hidden = !sculptMode.active;
    brushButtons.forEach(button => {
      button.setAttribute('aria-pressed', button.dataset.sculptBrush === sculptMode.brush ? 'true' : 'false');
    });
    const axes = new Set(sculptMode.symmetry);
    symmetryButtons.forEach(button => {
      button.setAttribute('aria-pressed', axes.has(button.dataset.sculptSymmetry) ? 'true' : 'false');
    });
    radiusInput.value = String(sculptMode.radius);
    strengthInput.value = String(sculptMode.strength);
    falloffSelect.value = sculptMode.falloff;
    remeshInput.value = String(sculptMode.remeshResolution);
    multiresInput.value = String(sculptMode.multiresLevel);
    dyntopoToggle.setAttribute('aria-pressed', sculptMode.dyntopoEnabled ? 'true' : 'false');
    dyntopoDetailInput.value = String(sculptMode.dyntopoDetail);
    faceSetIdInput.value = String(sculptMode.activeFaceSet);
    detailControls.sync();
    gestureControls.sync();
    strokePanel.sync();
    radialControl.sync();
    surfaceControls.sync();
  }

  return Object.freeze({ element, sync, dispose: () => strokePanel.close() });
}
