// Edit Mode interactive face tools (E/I) and transform tools (R/S) extracted from studio-mesh-edit.js
// so the main mesh editor module stays below the large-file limit.
import { mat4 } from 'gl-matrix';
import {
  DEFAULT_INSET_OPTIONS,
  FACE_TOOLS,
  MAX_LOG_ENTRIES,
  PICK_FACES_FIRST,
  faceToolAmount,
  faceToolEdit,
  faceToolFrame,
  faceToolTargets,
  normalizeInsetOptions,
  roundAmount,
} from './studio-mesh-tool.js';
import {
  createMeshEditActions,
  planMeshInset,
} from './studio-mesh-edit-actions.js';
import {
  facesInsideVertexSet,
  planMeshDeleteFaces,
  planMeshDeleteLoose,
  planMeshFlipNormals,
  planMeshMergeByDistance,
  planMeshTransform,
  verticesOfSelection,
} from './studio-mesh-tools.js';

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

function axisVectorForConstraint(constraint, defaultAxis) {
  if (constraint === 'x') return [1, 0, 0];
  if (constraint === 'y') return [0, 1, 0];
  if (constraint === 'z') return [0, 0, 1];
  return defaultAxis;
}

/**
 * Creates the Edit Mode interactive face tools (`beginFaceTool`, `moveFaceTool`, `finishFaceTool`, `cancelFaceTool`)
 * and interactive Rotate/Scale transform tools (`beginTransformTool`, `moveTransformTool`, `setTransformToolAxis`,
 * `finishTransformTool`, `cancelTransformTool`) bound to the mesh editor's shared state.
 */
export function createMeshDragTools({
  controller,
  getState,
  getDrag,
  setDrag,
  createDrag,
  isBusy,
  refuse,
  selectedVertices,
  selectElements,
  selectionCentreLocal,
  selectionCentreWorld,
  transformPoint,
  transformDirection,
  writePreview,
  restoreDraggedPositions,
  writeEntry,
  cancelDrag,
  runTopologyEdit,
  proportional,
  logIsFullMessage,
  logIsFullForToolMessage,
  announce,
}) {
  let insetOptions = { ...DEFAULT_INSET_OPTIONS };

  function insetSummaryText(kind, options, amount) {
    const modeLabel = kind === 'insetIndividual' ? 'individual' : 'region';
    const tags = [modeLabel];
    if (!options.boundary) tags.push('no boundary');
    if (options.outset) tags.push('outset');
    if (options.relative) tags.push('relative');
    if (!options.even) tags.push('uneven');
    if (options.edgeRail) tags.push('edge rail');
    if (options.depth !== 0) tags.push(`depth ${options.depth}`);
    return `Inset (${tags.join(', ')}): thickness ${roundAmount(amount)}`;
  }

  function applyCurrentInsetPreview() {
    const state = getState();
    const drag = getDrag();
    if (!drag?.tool) return false;
    const { kind, faces, amount, options } = drag.tool;
    const previewAmount = amount > 0 ? amount : 1e-4;
    let result;
    try {
      result = faceToolTargets(state.mesh, kind, faces, previewAmount, options);
    } catch {
      return false;
    }
    const { targets, usedAmount } = result;
    if (amount > 0) drag.tool.amount = roundAmount(usedAmount);
    drag.vertices.forEach(vertex => {
      const target = targets.get(vertex);
      if (!target) return;
      for (let axis = 0; axis < 3; axis += 1) state.positions[vertex * 3 + axis] = target[axis];
    });
    writePreview();
    announce(insetSummaryText(kind, options, drag.tool.amount));
    return true;
  }

  function getInsetOptions() {
    return { ...insetOptions };
  }

  function setInsetOptions(patch = {}) {
    insetOptions = normalizeInsetOptions({ ...insetOptions, ...patch });
    const drag = getDrag();
    if (drag?.tool && (drag.tool.kind === 'inset' || drag.tool.kind === 'insetIndividual')) {
      drag.tool.kind = insetOptions.mode === 'individual' ? 'insetIndividual' : 'inset';
      drag.tool.options = { ...insetOptions };
      applyCurrentInsetPreview();
    }
    return { ...insetOptions };
  }

  function toggleInsetMode() {
    const nextMode = insetOptions.mode === 'individual' ? 'region' : 'individual';
    return setInsetOptions({ mode: nextMode });
  }

  function toggleInsetOption(flag) {
    if (!Object.hasOwn(DEFAULT_INSET_OPTIONS, flag) || typeof DEFAULT_INSET_OPTIONS[flag] !== 'boolean') {
      throw new RangeError(`Unknown inset flag "${String(flag)}".`);
    }
    return setInsetOptions({ [flag]: !insetOptions[flag] });
  }

  function stepInsetDepth(delta) {
    if (typeof delta !== 'number' || !Number.isFinite(delta)) return getInsetOptions();
    return setInsetOptions({ depth: roundAmount(Math.max(-1000, Math.min(1000, insetOptions.depth + delta))) });
  }

  function applyInset(options = {}) {
    const state = getState();
    const merged = { ...insetOptions, ...options };
    const { thickness = 0.05, ...rest } = merged;
    insetOptions = normalizeInsetOptions(rest);
    const label = insetOptions.mode === 'individual' ? 'Inset faces individually' : 'Inset face region';
    return runTopologyEdit(() => planMeshInset(state.mesh, state.mode, state.selected, { ...insetOptions, thickness }), label);
  }

  function pickedWholeFaces() {
    const state = getState();
    if (state.mode === 'face') return state.selected.size > 0 ? [...state.selected].sort((first, second) => first - second) : null;
    const picked = selectedVertices();
    const { faces, covered } = facesInsideVertexSet(state.mesh, picked);
    return faces.length > 0 && covered.size === picked.size ? faces : null;
  }

  function beginFaceTool(kind, pointerX, pointerY) {
    const state = getState();
    let effectiveKind = kind;
    if (kind === 'inset' && insetOptions.mode === 'individual') effectiveKind = 'insetIndividual';
    else if (kind === 'insetIndividual') insetOptions = { ...insetOptions, mode: 'individual' };
    const tool = FACE_TOOLS[effectiveKind];
    if (!tool) throw new RangeError(`Unknown face tool "${String(kind)}"; use extrude or inset.`);
    if (!state) return refuse(`Enter edit mode on a mesh to ${tool.verb} faces.`);
    if (isBusy()) return refuse(`Let go of the move before you ${tool.verb}.`);
    const faces = pickedWholeFaces();
    if (!faces) return refuse(PICK_FACES_FIRST(tool.verb));
    if (state.editCount >= MAX_LOG_ENTRIES) return refuse(logIsFullForToolMessage);
    const isInset = effectiveKind === 'inset' || effectiveKind === 'insetIndividual';
    const toolOptions = isInset ? { ...insetOptions } : null;
    let frame;
    try {
      frame = faceToolFrame(state.mesh, effectiveKind, faces, toolOptions);
    } catch {
      return refuse(tool.cannotStart);
    }
    const vertices = [...verticesOfSelection(state.mesh, 'face', new Set(faces))];
    setDrag({ ...createDrag(vertices, null), tool: { kind: effectiveKind, faces, frame, start: { x: pointerX, y: pointerY }, amount: 0, options: toolOptions } });
    announce(tool.hint);
    return { ok: true };
  }

  function moveFaceTool(pixelX, pixelY) {
    const state = getState();
    const drag = getDrag();
    if (!drag?.tool) return;
    const { kind, faces, frame, start, options } = drag.tool;
    const project = local => controller.worldPointProjector()(transformPoint(state.part.matrix, local[0], local[1], local[2]));
    const rawAmount = faceToolAmount(kind, frame, project, start, { x: pixelX, y: pixelY });
    const isInset = kind === 'inset' || kind === 'insetIndividual';
    const amount = roundAmount(isInset ? Math.max(0, rawAmount) : rawAmount);
    if (isInset && amount === 0) return;
    let result;
    try {
      result = faceToolTargets(state.mesh, kind, faces, amount, options);
    } catch {
      return;
    }
    const { targets, usedAmount } = result;
    drag.tool.amount = roundAmount(usedAmount);
    drag.vertices.forEach(vertex => {
      const target = targets.get(vertex);
      for (let axis = 0; axis < 3; axis += 1) state.positions[vertex * 3 + axis] = target[axis];
    });
    writePreview();
  }

  function finishFaceTool() {
    const drag = getDrag();
    if (!drag?.tool) return;
    const { kind, faces, amount, options } = drag.tool;
    restoreDraggedPositions();
    setDrag(null);
    if (amount === 0) return;
    try {
      writeEntry(faceToolEdit(kind, faces, amount, options));
    } catch (error) {
      announce(error);
      return;
    }
    announce(`${FACE_TOOLS[kind].past} ${faces.length} ${faces.length === 1 ? 'face' : 'faces'}`);
  }

  function cancelFaceTool() {
    if (getDrag()?.tool) cancelDrag();
  }

  function localViewAxis() {
    const state = getState();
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

  function applyTransformPreview() {
    const state = getState();
    const drag = getDrag();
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

  function beginTransformTool(kind, pointerX, pointerY) {
    const state = getState();
    if (kind !== 'rotate' && kind !== 'scale') {
      throw new RangeError(`Unknown edit transform tool "${String(kind)}"; use rotate or scale.`);
    }
    if (!state) return refuse(`Enter edit mode on a mesh to ${kind} the selection.`);
    if (isBusy()) return refuse(`Let go of the current tool before you ${kind}.`);
    const vertices = [...selectedVertices()];
    if (vertices.length === 0) return refuse(`Pick a vertex, edge or face to ${kind} first.`);
    if (state.editCount >= MAX_LOG_ENTRIES) return refuse(logIsFullMessage);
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
    setDrag({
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
    });
    announce(kind === 'rotate'
      ? 'Rotate selection: move pointer, X/Y/Z axis, click or Enter to confirm, Esc or right click to cancel.'
      : 'Scale selection: move pointer, X/Y/Z axis, click or Enter to confirm, Esc or right click to cancel.');
    return { ok: true };
  }

  function moveTransformTool(pixelX, pixelY) {
    const drag = getDrag();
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

  function setTransformToolAxis(axis) {
    const drag = getDrag();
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

  function finishTransformTool() {
    const state = getState();
    const drag = getDrag();
    if (!drag?.transform) return;
    const { kind, pivot, axis, constraint, angle, scale } = drag.transform;
    const { falloff } = drag;
    restoreDraggedPositions();
    setDrag(null);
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

  function cancelTransformTool() {
    if (getDrag()?.transform) cancelDrag();
  }

  function deleteFaces() {
    const state = getState();
    return runTopologyEdit(() => planMeshDeleteFaces(state.mesh, state.mode, state.selected), 'Deleted faces');
  }

  function deleteLoose() {
    return runTopologyEdit(() => planMeshDeleteLoose(), 'Deleted loose elements');
  }

  function mergeByDistance(distance = 0.001) {
    return runTopologyEdit(() => planMeshMergeByDistance(distance), `Merged vertices within ${roundAmount(distance)}`);
  }

  function flipNormals() {
    const state = getState();
    return runTopologyEdit(() => planMeshFlipNormals(state.mesh, state.mode, state.selected), 'Flipped normals');
  }

  function transformSelection({ pivot, rotation, scale } = {}) {
    const state = getState();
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

  const editActions = createMeshEditActions({
    getState,
    isBusy,
    refuse,
    selectedVertices,
    selectElements,
    runTopologyEdit,
    announce,
  });

  return {
    beginFaceTool,
    moveFaceTool,
    finishFaceTool,
    cancelFaceTool,
    getInsetOptions,
    setInsetOptions,
    toggleInsetMode,
    toggleInsetOption,
    stepInsetDepth,
    applyInset,
    beginTransformTool,
    moveTransformTool,
    setTransformToolAxis,
    finishTransformTool,
    cancelTransformTool,
    deleteFaces,
    deleteLoose,
    mergeByDistance,
    flipNormals,
    transformSelection,
    ...editActions,
  };
}
