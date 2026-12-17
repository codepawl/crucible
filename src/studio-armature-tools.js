// Interactive bone-editing tools for the Physics & Rig Armature inspector card in Crucible Studio.
// Wraps src/armature-edit.js operations so each edit updates the armature (and synced bone references) in one undo step.
import {
  duplicateBones,
  extrudeBone,
  fillBones,
  oppositeSideName,
  renameBoneSides,
  subdivideBone,
  symmetrizeBones,
} from './armature-edit.js';
import { boneNodeId } from './rig.js';
import { ARMATURE_TOOLS_CSS } from './studio-armature-pose-styles.js';

export { ARMATURE_TOOLS_CSS };
export const DEFAULT_BONE_EDIT_OFFSET = Object.freeze([0, 0.2, 0]);
export const SYMMETRY_AXES = Object.freeze(['x', 'y', 'z']);
export const SYMMETRY_DIRECTIONS = Object.freeze([
  Object.freeze({ value: 'positive', label: '+ to -' }),
  Object.freeze({ value: 'negative', label: '- to +' }),
]);

/** Drops preset/fit fields when persisting explicitly edited bones so normalizeArmatures never sees both. */
export function editableArmatureSpec(armature) {
  if (!armature || typeof armature !== 'object') {
    throw new TypeError('Armature must be an object.');
  }
  if (!Array.isArray(armature.bones) || armature.bones.length === 0) {
    throw new RangeError(`Armature ${armature.id ?? ''} needs resolved bones before editing.`);
  }
  const { preset: _preset, fit: _fit, ...editable } = structuredClone(armature);
  return editable;
}

/** Finds an armature by ID inside a recipe and validates it has editable bones. */
export function requireEditableArmature(recipe, armatureId) {
  const armatures = recipe?.armatures ?? [];
  const target = armatures.find(candidate => candidate.id === armatureId);
  if (!target) {
    throw new RangeError(`Armature ${JSON.stringify(armatureId)} is no longer in the scene.`);
  }
  return editableArmatureSpec(target);
}

function replaceArmatureInList(recipe, armatureId, nextArmature) {
  const clean = editableArmatureSpec(nextArmature);
  return (recipe.armatures ?? []).map(candidate => (candidate.id === armatureId ? clean : candidate));
}

/** Validates a 3-number offset vector for extrude/duplicate bone tools. */
export function validatedBoneOffset(offset, { requireNonZero = false, actionName = 'bone edit' } = {}) {
  if (!Array.isArray(offset) || offset.length !== 3 || offset.some(component => !Number.isFinite(component))) {
    throw new RangeError(`Provide three finite X, Y, Z numbers for ${actionName} offset.`);
  }
  if (requireNonZero && Math.hypot(offset[0], offset[1], offset[2]) <= 1e-6) {
    throw new RangeError(`${actionName} requires a nonzero offset vector.`);
  }
  return offset.slice();
}

/** Validates integer subdivision cuts (>= 1). */
export function validatedSubdivideCuts(cuts) {
  if (!Number.isInteger(cuts) || cuts < 1 || cuts > 32) {
    throw new RangeError('Subdivide cuts must be a whole number between 1 and 32.');
  }
  return cuts;
}

/** Rewrites motion node IDs when side naming changes on an armature so bone animation stays connected. */
export function renameBoneReferencesInMotion(motion, armature, nameMap) {
  const entries = nameMap instanceof Map ? [...nameMap.entries()] : Object.entries(nameMap ?? {});
  if (!motion || entries.length === 0) {
    return null;
  }
  const nodeNameMap = new Map();
  for (const [oldName, nextName] of entries) {
    nodeNameMap.set(boneNodeId({ prefix: armature.prefix ?? '' }, oldName), boneNodeId({ prefix: armature.prefix ?? '' }, nextName));
  }
  const remapId = candidate => (typeof candidate === 'string' && nodeNameMap.has(candidate) ? nodeNameMap.get(candidate) : candidate);
  let changed = false;
  const nextMotion = structuredClone(motion);

  if (Array.isArray(nextMotion.tracks)) {
    nextMotion.tracks = nextMotion.tracks.map(track => {
      if ((track.kind === undefined || track.kind === 'node') && nodeNameMap.has(track.id)) {
        changed = true;
        return { ...track, id: nodeNameMap.get(track.id) };
      }
      return track;
    });
  }
  if (Array.isArray(nextMotion.constraints)) {
    nextMotion.constraints = nextMotion.constraints.map(constraint => {
      const nextNode = remapId(constraint.node);
      const nextTarget = remapId(constraint.target);
      if (nextNode !== constraint.node || nextTarget !== constraint.target) {
        changed = true;
        return { ...constraint, ...(constraint.node !== undefined ? { node: nextNode } : {}), ...(constraint.target !== undefined ? { target: nextTarget } : {}) };
      }
      return constraint;
    });
  }
  if (Array.isArray(nextMotion.ik)) {
    nextMotion.ik = nextMotion.ik.map(solver => {
      const nextSolver = { ...solver };
      for (const field of ['joint', 'root', 'middle', 'end']) {
        if (typeof solver[field] === 'string') {
          const mapped = remapId(solver[field]);
          if (mapped !== solver[field]) {
            changed = true;
            nextSolver[field] = mapped;
          }
        }
      }
      for (const listField of ['chain', 'joints']) {
        if (Array.isArray(solver[listField])) {
          const mappedList = solver[listField].map(remapId);
          if (mappedList.some((entry, index) => entry !== solver[listField][index])) {
            changed = true;
            nextSolver[listField] = mappedList;
          }
        }
      }
      return nextSolver;
    });
  }
  if (Array.isArray(nextMotion.springs?.chains)) {
    nextMotion.springs = {
      ...nextMotion.springs,
      chains: nextMotion.springs.chains.map(chain => {
        if (!Array.isArray(chain.bones)) {
          return chain;
        }
        const mappedBones = chain.bones.map(remapId);
        if (mappedBones.some((entry, index) => entry !== chain.bones[index])) {
          changed = true;
          return { ...chain, bones: mappedBones };
        }
        return chain;
      }),
    };
  }
  return changed ? nextMotion : null;
}

/** Pure planner returning operations + message for any armature edit action. */
export function planArmatureEditOperations(recipe, armatureId, action, params = {}) {
  const armature = requireEditableArmature(recipe, armatureId);
  const bones = armature.bones;
  const boneName = params.boneName;
  const optionalName = typeof params.name === 'string' && params.name.trim() ? params.name.trim() : undefined;

  if (action === 'extrude') {
    if (!boneName || !bones.some(candidate => candidate.name === boneName)) {
      throw new RangeError('Select an existing bone to extrude.');
    }
    const offset = validatedBoneOffset(params.offset ?? DEFAULT_BONE_EDIT_OFFSET, { requireNonZero: true, actionName: 'Extrude bone' });
    const nextArmature = extrudeBone(armature, boneName, { offset, ...(optionalName ? { name: optionalName } : {}) });
    return {
      operations: [{ type: 'set-armatures', armatures: replaceArmatureInList(recipe, armatureId, nextArmature) }],
      message: `Extruded bone from ${boneName}`,
    };
  }

  if (action === 'duplicate') {
    if (!boneName || !bones.some(candidate => candidate.name === boneName)) {
      throw new RangeError('Select an existing bone to duplicate.');
    }
    const offset = validatedBoneOffset(params.offset ?? DEFAULT_BONE_EDIT_OFFSET, { requireNonZero: true, actionName: 'Duplicate bone' });
    const nextArmature = duplicateBones(armature, [boneName], { offset });
    return {
      operations: [{ type: 'set-armatures', armatures: replaceArmatureInList(recipe, armatureId, nextArmature) }],
      message: `Duplicated bone ${boneName}`,
    };
  }

  if (action === 'subdivide') {
    if (!boneName || !bones.some(candidate => candidate.name === boneName)) {
      throw new RangeError('Select an existing bone to subdivide.');
    }
    const cuts = validatedSubdivideCuts(params.cuts);
    const nextArmature = subdivideBone(armature, boneName, { cuts });
    return {
      operations: [{ type: 'set-armatures', armatures: replaceArmatureInList(recipe, armatureId, nextArmature) }],
      message: `Subdivided ${boneName} with ${cuts} cut${cuts === 1 ? '' : 's'}`,
    };
  }

  if (action === 'fill') {
    if (bones.length < 2) {
      throw new RangeError('Fill bones requires at least two bones in the armature.');
    }
    const toBone = params.toBoneName;
    if (!boneName || !toBone || !bones.some(candidate => candidate.name === boneName) || !bones.some(candidate => candidate.name === toBone)) {
      throw new RangeError('Select two existing bones before filling between them.');
    }
    if (boneName === toBone) {
      throw new RangeError('Fill bones needs a second target bone distinct from the selected bone.');
    }
    const nextArmature = fillBones(armature, boneName, toBone, ...(optionalName ? [{ name: optionalName }] : [{}]));
    return {
      operations: [{ type: 'set-armatures', armatures: replaceArmatureInList(recipe, armatureId, nextArmature) }],
      message: `Filled bone between ${boneName} and ${toBone}`,
    };
  }

  if (action === 'symmetrize') {
    const axis = params.axis ?? 'x';
    const direction = params.direction ?? 'positive';
    const nextArmature = symmetrizeBones(armature, { axis, direction });
    return {
      operations: [{ type: 'set-armatures', armatures: replaceArmatureInList(recipe, armatureId, nextArmature) }],
      message: `Symmetrized bones across ${axis.toUpperCase()}`,
    };
  }

  if (action === 'rename-sides') {
    const targetBones = Array.isArray(params.bones) && params.bones.length > 0
      ? params.bones
      : bones.map(bone => bone.name).filter(name => oppositeSideName(name) !== null);
    if (targetBones.length === 0) {
      throw new RangeError('Rename bone sides needs bones with a side marker such as .L/.R, _l/_r, or Left/Right.');
    }
    const renamed = renameBoneSides(armature, { bones: targetBones });
    const operations = [{ type: 'set-armatures', armatures: replaceArmatureInList(recipe, armatureId, renamed.armature) }];
    const updatedMotion = renameBoneReferencesInMotion(recipe.motion, armature, renamed.nameMap);
    if (updatedMotion) {
      operations.push({ type: 'set-motion', motion: updatedMotion });
    }
    const count = renamed.nameMap instanceof Map ? renamed.nameMap.size : Object.keys(renamed.nameMap ?? {}).length;
    return {
      operations,
      message: `Swapped side markers on ${count} bone${count === 1 ? '' : 's'}`,
    };
  }

  throw new RangeError(`Unsupported armature edit action: ${JSON.stringify(action)}.`);
}

/** Renders Armature bone-editing controls inside the Armature card for one armature. */
export function createArmatureToolsSection({
  documentReference,
  createElement,
  controller,
  announce,
  applyOperations,
  run,
  armature,
  boneSelect,
}) {
  const bones = armature.bones ?? [];
  const fieldRow = (labelText, control) => createElement(
    documentReference,
    'label',
    { className: 'crucible-studio-sim-field' },
    createElement(documentReference, 'span', { className: 'crucible-studio-sim-field-label', textContent: labelText }),
    control,
  );

  const offsetInputs = ['X', 'Y', 'Z'].map((axisLabel, axisIndex) => createElement(documentReference, 'input', {
    type: 'number',
    step: '0.05',
    value: String(DEFAULT_BONE_EDIT_OFFSET[axisIndex]),
    attributes: { 'aria-label': `Bone edit offset ${axisLabel}` },
  }));

  function readOffsetVector() {
    return offsetInputs.map(input => {
      const text = input.value.trim();
      return text === '' ? Number.NaN : Number(text);
    });
  }

  const nameInput = createElement(documentReference, 'input', {
    type: 'text',
    value: '',
    placeholder: 'Auto name',
    attributes: { 'aria-label': 'New bone name' },
  });

  const cutsInput = createElement(documentReference, 'input', {
    type: 'number',
    min: '1',
    max: '32',
    step: '1',
    value: '1',
    attributes: { 'aria-label': 'Subdivide cuts' },
  });

  const fillTargetSelect = createElement(
    documentReference,
    'select',
    { attributes: { 'aria-label': 'Fill target bone' } },
    ...(bones.length < 2
      ? [createElement(documentReference, 'option', { value: '', textContent: 'Need second bone' })]
      : bones.map(bone => createElement(documentReference, 'option', { value: bone.name, textContent: bone.name }))),
  );

  function syncDefaultFillTarget() {
    if (bones.length < 2) {
      fillTargetSelect.value = '';
      return;
    }
    const alternate = bones.find(bone => bone.name !== boneSelect.value);
    if (alternate) {
      fillTargetSelect.value = alternate.name;
    }
  }
  syncDefaultFillTarget();

  const axisSelect = createElement(
    documentReference,
    'select',
    { attributes: { 'aria-label': 'Symmetry axis' } },
    ...SYMMETRY_AXES.map(axis => createElement(documentReference, 'option', { value: axis, textContent: axis.toUpperCase() })),
  );
  axisSelect.value = 'x';

  const directionSelect = createElement(
    documentReference,
    'select',
    { attributes: { 'aria-label': 'Symmetry direction' } },
    ...SYMMETRY_DIRECTIONS.map(entry => createElement(documentReference, 'option', { value: entry.value, textContent: entry.label })),
  );
  directionSelect.value = 'positive';

  function commitEdit(action, buildParams) {
    run(() => {
      const recipe = controller.exportRecipe();
      const planned = planArmatureEditOperations(recipe, armature.id, action, buildParams());
      applyOperations(planned.operations);
      announce(planned.message);
    });
  }

  const extrudeButton = createElement(documentReference, 'button', {
    type: 'button',
    textContent: 'Extrude',
    disabled: bones.length === 0,
    attributes: { 'aria-label': 'Extrude selected bone' },
  });
  extrudeButton.addEventListener('click', () => commitEdit('extrude', () => ({
    boneName: boneSelect.value,
    offset: readOffsetVector(),
    name: nameInput.value,
  })));

  const duplicateButton = createElement(documentReference, 'button', {
    type: 'button',
    textContent: 'Duplicate',
    disabled: bones.length === 0,
    attributes: { 'aria-label': 'Duplicate selected bone' },
  });
  duplicateButton.addEventListener('click', () => commitEdit('duplicate', () => ({
    boneName: boneSelect.value,
    offset: readOffsetVector(),
  })));

  const subdivideButton = createElement(documentReference, 'button', {
    type: 'button',
    textContent: 'Subdivide',
    disabled: bones.length === 0,
    attributes: { 'aria-label': 'Subdivide selected bone' },
  });
  subdivideButton.addEventListener('click', () => commitEdit('subdivide', () => {
    const raw = cutsInput.value.trim();
    const cuts = raw === '' ? Number.NaN : Number(raw);
    return { boneName: boneSelect.value, cuts };
  }));

  const fillButton = createElement(documentReference, 'button', {
    type: 'button',
    textContent: 'Fill bone',
    disabled: bones.length === 0,
    attributes: { 'aria-label': 'Fill bone to target' },
  });
  fillButton.addEventListener('click', () => commitEdit('fill', () => ({
    boneName: boneSelect.value,
    toBoneName: fillTargetSelect.value,
    name: nameInput.value,
  })));

  const symmetrizeButton = createElement(documentReference, 'button', {
    type: 'button',
    textContent: 'Symmetrize',
    disabled: bones.length === 0,
    attributes: { 'aria-label': 'Symmetrize bones' },
  });
  symmetrizeButton.addEventListener('click', () => commitEdit('symmetrize', () => ({
    axis: axisSelect.value,
    direction: directionSelect.value,
  })));

  const renameButton = createElement(documentReference, 'button', {
    type: 'button',
    textContent: 'Rename L/R',
    disabled: bones.length === 0,
    attributes: { 'aria-label': 'Swap left and right bone side names' },
  });
  renameButton.addEventListener('click', () => commitEdit('rename-sides', () => ({})));

  const offsetRow = createElement(
    documentReference,
    'div',
    { className: 'crucible-studio-armature-vector-field' },
    createElement(documentReference, 'span', { className: 'crucible-studio-sim-field-label', textContent: 'Edit offset' }),
    createElement(documentReference, 'div', { className: 'crucible-studio-armature-vector' }, ...offsetInputs),
  );

  return createElement(
    documentReference,
    'div',
    { className: 'crucible-studio-armature-section', attributes: { 'aria-label': 'Armature edit tools' } },
    createElement(documentReference, 'span', { className: 'crucible-studio-armature-heading', textContent: 'Bone edit tools' }),
    offsetRow,
    fieldRow('New bone name', nameInput),
    fieldRow('Subdivide cuts', cutsInput),
    fieldRow('Fill target', fillTargetSelect),
    fieldRow('Symmetry axis', axisSelect),
    fieldRow('Symmetry side', directionSelect),
    createElement(
      documentReference,
      'div',
      { className: 'crucible-studio-armature-buttons' },
      extrudeButton,
      duplicateButton,
      subdivideButton,
      fillButton,
      symmetrizeButton,
      renameButton,
    ),
  );
}

/** Builds the complete Armature inspector card (bone pose Y, preset fit, bone edit tools, and pose library). */
export function createArmatureCard({
  documentReference,
  createElement,
  controller,
  announce,
  applyOperations,
  applyMotion,
  baseMotion,
  requireNodeId,
  fieldRow,
  cardShell,
  run,
  recipe,
  rigPresets,
  eulerDegreesToQuaternion,
  quaternionToEulerDegrees,
  selectedBoneName,
  onSelectBone,
  onRemoveArmature,
  renderPoseSection,
}) {
  const armature = (recipe.armatures ?? [])[0];
  const bones = armature.bones ?? [];
  const prefix = armature.prefix ?? '';
  const boneSelect = createElement(
    documentReference,
    'select',
    { attributes: { 'aria-label': 'Armature bone' } },
    ...bones.map(bone => createElement(documentReference, 'option', { value: bone.name, textContent: bone.name })),
  );
  const activeNodeBone = bones.find(bone => `${prefix}${bone.name}` === controller.selectedNodeId)?.name;
  const chosenBone = activeNodeBone ?? (bones.some(bone => bone.name === selectedBoneName) ? selectedBoneName : bones[0]?.name);
  if (chosenBone) {
    boneSelect.value = chosenBone;
    onSelectBone(chosenBone);
  }
  const readBoneRotY = boneName => {
    const node = boneName ? (recipe.nodes ?? []).find(candidate => candidate.id === `${prefix}${boneName}`) : null;
    return quaternionToEulerDegrees(node?.rotation ?? [0, 0, 0, 1])[1];
  };
  const rotYInput = createElement(documentReference, 'input', {
    type: 'number',
    step: '5',
    value: String(readBoneRotY(chosenBone)),
    attributes: { 'aria-label': 'Bone pose Y rotation' },
  });
  boneSelect.addEventListener('change', () => {
    onSelectBone(boneSelect.value);
    rotYInput.value = String(readBoneRotY(boneSelect.value));
  });
  rotYInput.addEventListener('change', () => {
    const boneNode = `${prefix}${boneSelect.value}`;
    run(() => {
      const nextMotion = baseMotion(controller.exportRecipe());
      const rotation = eulerDegreesToQuaternion([0, Number(rotYInput.value), 0]);
      const isBoneRotation = track => track.kind === 'node' && track.id === boneNode && track.property === 'rotation';
      const wasMuted = (nextMotion.tracks ?? []).some(track => isBoneRotation(track) && track.muted === true);
      const nextTracks = [...(nextMotion.tracks ?? []).filter(track => !isBoneRotation(track)), {
        kind: 'node',
        id: boneNode,
        property: 'rotation',
        ...(wasMuted ? { muted: true } : {}),
        keyframes: [{ time: controller.motionTime, value: rotation }],
      }];
      applyMotion({ ...nextMotion, tracks: nextTracks });
    });
  });

  const presetSelect = createElement(
    documentReference,
    'select',
    { attributes: { 'aria-label': 'Armature preset' } },
    ...rigPresets.map(preset => createElement(documentReference, 'option', { value: preset, textContent: preset })),
  );
  presetSelect.value = rigPresets[0];
  const fitPresetButton = createElement(documentReference, 'button', { type: 'button', textContent: 'Fit preset' });
  fitPresetButton.addEventListener('click', () => run(() => {
    const validNode = requireNodeId(controller.selectedNodeId, 'fitting an armature preset');
    const current = controller.exportRecipe();
    const oldBoneIds = new Set((armature.bones ?? []).map(bone => boneNodeId(armature, bone.name)));
    const nextTracks = (current.motion?.tracks ?? []).filter(track => !(track.kind === 'node' && oldBoneIds.has(track.id)));
    const operations = [];
    if (nextTracks.length !== (current.motion?.tracks?.length ?? 0)) {
      const nextMotion = { ...current.motion, tracks: nextTracks };
      const empty = !(nextMotion.tracks?.length || nextMotion.layers?.length || nextMotion.constraints?.length || nextMotion.ik?.length || nextMotion.drivers?.length || nextMotion.springs || nextMotion.face || nextMotion.drive);
      operations.push({ type: 'set-motion', motion: empty ? null : nextMotion });
    }
    operations.push({ type: 'set-armatures', armatures: [{ id: armature.id, preset: presetSelect.value, fit: { node: validNode } }] });
    applyOperations(operations);
  }));

  return cardShell(
    `Armature (${armature.id})`,
    'node',
    onRemoveArmature,
    ...(bones.length > 0 ? [fieldRow('Bone', boneSelect), fieldRow('Pose Y deg', rotYInput)] : []),
    createElement(documentReference, 'div', { className: 'crucible-studio-sim-actions' }, presetSelect, fitPresetButton),
    createArmatureToolsSection({ documentReference, createElement, controller, announce, applyOperations, run, armature, boneSelect }),
    renderPoseSection(armature),
  );
}
