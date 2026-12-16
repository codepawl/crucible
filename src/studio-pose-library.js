// Pose Library panel and recipe pose adapters for the Physics & Rig Armature card in Crucible Studio.
// Stores named pose records per armature in Studio storage with JSON import/export so recipe armature schemas stay untouched.
import { stripKeyHandleTypes } from './animation-key-handles.js';
import {
  applyPoseAsRest,
  applyPoseRecord,
  capturePose,
  flipPoseRecord,
  propagatePose,
} from './pose-library.js';
import { armatureNodes, boneNodeId } from './rig.js';
import { editableArmatureSpec, requireEditableArmature } from './studio-armature-tools.js';
import { browserStorage } from './studio-movable-bar.js';
import { sampledNodePose, validatedKeyTime } from './studio-node-poses.js';
import { POSE_LIBRARY_CSS } from './studio-armature-pose-styles.js';
import { KEYFRAME_TIME_TOLERANCE } from './studio-property-keys.js';
import { roundValue, roundVector } from './studio-rounding.js';

export { POSE_LIBRARY_CSS };
export const POSE_LIBRARY_STORAGE_KEY = 'crucible.studio.pose-library.v1';

export const POSE_PROPAGATE_MODES = Object.freeze([
  Object.freeze({ value: 'nextKey', label: 'Next key' }),
  Object.freeze({ value: 'allKeys', label: 'All later keys' }),
]);

const NODE_PROPERTIES = new Set(['translation', 'rotation', 'scale']);

function unitQuaternion(quaternion) {
  if (!Array.isArray(quaternion) || quaternion.length !== 4) {
    return [0, 0, 0, 1];
  }
  const length = Math.hypot(quaternion[0], quaternion[1], quaternion[2], quaternion[3]);
  if (!Number.isFinite(length) || length <= 1e-8) {
    return [0, 0, 0, 1];
  }
  return quaternion.map(component => roundValue(component / length));
}

function restTranslationsFor(armature) {
  const map = new Map();
  for (const node of armatureNodes(armature)) {
    if (node.id !== armature.id) {
      map.set(node.id, node.translation.slice());
    }
  }
  return map;
}

function isNonZeroVector(vector, epsilon = 1e-6) {
  return Math.hypot(vector[0], vector[1], vector[2]) > epsilon;
}

function isNonUnitScale(scale, epsilon = 1e-6) {
  return Math.max(Math.abs(scale[0] - 1), Math.abs(scale[1] - 1), Math.abs(scale[2] - 1)) > epsilon;
}

function upsertNodeTrackKeyframe(tracks, nodeId, property, time, value) {
  const keyTime = roundValue(time);
  const index = tracks.findIndex(track => (
    (track.kind === undefined || track.kind === 'node') && track.id === nodeId && track.property === property
  ));
  if (index < 0) {
    return [
      ...tracks,
      {
        kind: 'node',
        id: nodeId,
        property,
        keyframes: [{ time: keyTime, value }],
      },
    ];
  }
  const existing = tracks[index];
  const filtered = (existing.keyframes ?? []).filter(keyframe => Math.abs(keyframe.time - keyTime) > KEYFRAME_TIME_TOLERANCE);
  const nextKeyframes = [...filtered, { time: keyTime, value }].sort((left, right) => left.time - right.time);
  const nextTracks = tracks.slice();
  nextTracks[index] = { ...existing, keyframes: nextKeyframes };
  return nextTracks;
}

function isMotionSpecEmpty(motion) {
  return !(
    motion.tracks?.length ||
    motion.layers?.length ||
    motion.constraints?.length ||
    motion.ik?.length ||
    motion.drivers?.length ||
    motion.springs ||
    motion.face ||
    motion.drive
  );
}

/** Captures the evaluated armature pose at `time` into a named `{ name, bones }` record. */
export function captureRecipeArmaturePose(recipe, armatureId, time, poseName) {
  const armature = requireEditableArmature(recipe, armatureId);
  const keyTime = validatedKeyTime(time, 'time');
  const trimmedName = typeof poseName === 'string' ? poseName.trim() : '';
  if (!trimmedName) {
    throw new RangeError('Type a pose name before saving.');
  }
  const nodesById = new Map((recipe.nodes ?? []).map(node => [node.id, node]));
  const restByNodeId = restTranslationsFor(armature);
  const rawPose = {};
  for (const bone of armature.bones) {
    const nodeId = boneNodeId(armature, bone.name);
    const restTranslation = restByNodeId.get(nodeId) ?? [0, 0, 0];
    const fallbackNode = {
      id: nodeId,
      translation: restTranslation,
      rotation: [0, 0, 0, 1],
      scale: [1, 1, 1],
    };
    const sampled = sampledNodePose(recipe, nodesById.get(nodeId) ?? fallbackNode, keyTime);
    rawPose[bone.name] = {
      translation: roundVector([
        sampled.translation[0] - restTranslation[0],
        sampled.translation[1] - restTranslation[1],
        sampled.translation[2] - restTranslation[2],
      ]),
      rotation: unitQuaternion(sampled.rotation),
      scale: roundVector(sampled.scale ?? [1, 1, 1]),
    };
  }
  return capturePose(armature, rawPose, { name: trimmedName });
}

/** Builds motion tracks applying (or mirroring) a pose record with weight `0..1` at `time`. */
export function planApplyPoseOperations(recipe, armatureId, record, { time = 0, weight = 1, flip = false } = {}) {
  const armature = requireEditableArmature(recipe, armatureId);
  const keyTime = validatedKeyTime(time, 'time');
  const effectiveRecord = flip ? flipPoseRecord(record) : record;
  const boneNames = armature.bones
    .map(bone => bone.name)
    .filter(name => Object.hasOwn(effectiveRecord?.bones ?? {}, name));
  if (boneNames.length === 0) {
    throw new RangeError(`Saved pose ${JSON.stringify(record?.name ?? '')} has no matching bones on armature ${armatureId}.`);
  }
  const current = captureRecipeArmaturePose(recipe, armatureId, keyTime, '__current__');
  const blended = applyPoseRecord(current.bones, effectiveRecord, { weight, bones: boneNames });
  const restByNodeId = restTranslationsFor(armature);
  let nextTracks = structuredClone(recipe.motion?.tracks ?? []);
  for (const boneName of boneNames) {
    const entry = blended[boneName];
    const nodeId = boneNodeId(armature, boneName);
    const restTranslation = restByNodeId.get(nodeId) ?? [0, 0, 0];
    const hasTrack = property => nextTracks.some(track => (
      (track.kind === undefined || track.kind === 'node') && track.id === nodeId && track.property === property
    ));
    nextTracks = upsertNodeTrackKeyframe(nextTracks, nodeId, 'rotation', keyTime, unitQuaternion(entry.rotation));
    if (isNonZeroVector(entry.translation) || hasTrack('translation')) {
      const targetTranslation = roundVector([
        restTranslation[0] + entry.translation[0],
        restTranslation[1] + entry.translation[1],
        restTranslation[2] + entry.translation[2],
      ]);
      nextTracks = upsertNodeTrackKeyframe(nextTracks, nodeId, 'translation', keyTime, targetTranslation);
    }
    if (isNonUnitScale(entry.scale) || hasTrack('scale')) {
      nextTracks = upsertNodeTrackKeyframe(nextTracks, nodeId, 'scale', keyTime, roundVector(entry.scale));
    }
  }
  const nextMotion = {
    duration: Math.max(recipe.motion?.duration ?? 4, keyTime),
    loop: recipe.motion?.loop ?? true,
    ...recipe.motion,
    tracks: stripKeyHandleTypes(nextTracks),
  };
  return {
    operations: [{ type: 'set-motion', motion: nextMotion }],
    tracks: nextMotion.tracks,
    message: `${flip ? 'Applied flipped' : 'Applied'} pose ${effectiveRecord.name} (${Math.round(weight * 100)}%)`,
  };
}

/** Propagates keyed armature bone channels from `fromTime` to `nextKey`, `allKeys`, or `toTime`. */
export function planPropagatePoseOperations(recipe, armatureId, { fromTime = 0, mode = 'nextKey', toTime, boneName } = {}) {
  const armature = requireEditableArmature(recipe, armatureId);
  const time = validatedKeyTime(fromTime, 'fromTime');
  const tracks = recipe.motion?.tracks ?? [];
  const candidateNodeIds = boneName
    ? [boneNodeId(armature, boneName)]
    : armature.bones.map(bone => boneNodeId(armature, bone.name));
  const keyedNodeIds = candidateNodeIds.filter(nodeId => tracks.some(track => (
    (track.kind === undefined || track.kind === 'node') && track.id === nodeId && NODE_PROPERTIES.has(track.property)
  )));
  if (keyedNodeIds.length === 0) {
    throw new RangeError('Key at least one bone before propagating a pose.');
  }
  const nextTracks = stripKeyHandleTypes(propagatePose(tracks, {
    bones: keyedNodeIds,
    fromTime: time,
    mode,
    ...(mode === 'toTime' ? { toTime } : {}),
  }));
  const nextMotion = {
    duration: recipe.motion?.duration ?? 4,
    loop: recipe.motion?.loop ?? true,
    ...recipe.motion,
    tracks: nextTracks,
  };
  return {
    operations: [{ type: 'set-motion', motion: nextMotion }],
    tracks: nextMotion.tracks,
    message: `Propagated pose for ${keyedNodeIds.length} bone${keyedNodeIds.length === 1 ? '' : 's'} (${mode})`,
  };
}

/** Applies the evaluated pose at `time` as the new armature rest pose and resets animated bone transforms in one undo step. */
export function planApplyPoseAsRestOperations(recipe, armatureId, time = 0) {
  const armature = requireEditableArmature(recipe, armatureId);
  const current = captureRecipeArmaturePose(recipe, armatureId, time, '__rest__');
  const applied = applyPoseAsRest(armature, current.bones);
  const cleanArmature = editableArmatureSpec(applied.armature);
  const nextArmatures = (recipe.armatures ?? []).map(candidate => (
    candidate.id === armatureId ? cleanArmature : candidate
  ));
  const operations = [{ type: 'set-armatures', armatures: nextArmatures }];
  const armatureBoneNodeIds = new Set(armature.bones.map(bone => boneNodeId(armature, bone.name)));
  const existingTracks = recipe.motion?.tracks ?? [];
  const remainingTracks = existingTracks.filter(track => !(
    (track.kind === undefined || track.kind === 'node') && armatureBoneNodeIds.has(track.id)
  ));
  if (remainingTracks.length !== existingTracks.length) {
    const nextMotion = { ...recipe.motion, tracks: remainingTracks };
    operations.push({
      type: 'set-motion',
      motion: isMotionSpecEmpty(nextMotion) ? null : nextMotion,
    });
  }
  return {
    operations,
    tracks: remainingTracks,
    message: `Applied current pose as rest pose on ${armatureId}`,
  };
}

function normalizedImportedPose(rawPose) {
  if (!rawPose || typeof rawPose !== 'object' || Array.isArray(rawPose)) {
    throw new TypeError('Each imported pose must be a { name, bones } object.');
  }
  const name = typeof rawPose.name === 'string' ? rawPose.name.trim() : '';
  if (!name) {
    throw new TypeError('Imported pose must include a non-empty name.');
  }
  if (!rawPose.bones || typeof rawPose.bones !== 'object' || Array.isArray(rawPose.bones)) {
    throw new TypeError(`Imported pose ${JSON.stringify(name)} must include a bones object.`);
  }
  const bones = {};
  for (const [boneName, entry] of Object.entries(rawPose.bones)) {
    if (!entry || typeof entry !== 'object') {
      throw new TypeError(`Pose ${JSON.stringify(name)} bone ${JSON.stringify(boneName)} must be an object.`);
    }
    const rotation = Array.isArray(entry.rotation) && entry.rotation.length === 4 && entry.rotation.every(Number.isFinite)
      ? unitQuaternion(entry.rotation)
      : (() => { throw new TypeError(`Pose ${JSON.stringify(name)} bone ${JSON.stringify(boneName)} needs a 4-number rotation.`); })();
    const translation = Array.isArray(entry.translation) && entry.translation.length === 3 && entry.translation.every(Number.isFinite)
      ? roundVector(entry.translation)
      : [0, 0, 0];
    const scale = Array.isArray(entry.scale) && entry.scale.length === 3 && entry.scale.every(Number.isFinite)
      ? roundVector(entry.scale)
      : [1, 1, 1];
    bones[boneName] = { rotation, translation, scale };
  }
  return { name, bones };
}

/** Persistent per-armature pose library store backed by Studio localStorage with an in-memory fallback and JSON save/load. */
export function createPoseLibraryStore(documentReference) {
  const memoryFallback = new Map();

  function readAll() {
    const storage = browserStorage(documentReference);
    if (storage) {
      try {
        const raw = storage.getItem(POSE_LIBRARY_STORAGE_KEY);
        if (!raw) {
          return {};
        }
        const parsed = JSON.parse(raw);
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
      } catch {
        return {};
      }
    }
    return Object.fromEntries(memoryFallback.entries());
  }

  function writeAll(data) {
    const storage = browserStorage(documentReference);
    if (storage) {
      try {
        storage.setItem(POSE_LIBRARY_STORAGE_KEY, JSON.stringify(data));
        return;
      } catch {
        // Fall through to memory storage when localStorage quota is unavailable.
      }
    }
    memoryFallback.clear();
    for (const [key, list] of Object.entries(data)) {
      memoryFallback.set(key, structuredClone(list));
    }
  }

  return {
    list(armatureId) {
      const data = readAll();
      const records = data[armatureId];
      return Array.isArray(records) ? structuredClone(records) : [];
    },
    get(armatureId, name) {
      return this.list(armatureId).find(record => record.name === name) ?? null;
    },
    save(armatureId, record) {
      const clean = normalizedImportedPose(record);
      const data = readAll();
      const existing = Array.isArray(data[armatureId]) ? data[armatureId] : [];
      const next = [...existing.filter(candidate => candidate.name !== clean.name), clean];
      writeAll({ ...data, [armatureId]: next });
      return clean;
    },
    remove(armatureId, name) {
      const data = readAll();
      const existing = Array.isArray(data[armatureId]) ? data[armatureId] : [];
      const next = existing.filter(candidate => candidate.name !== name);
      if (next.length === existing.length) {
        return false;
      }
      writeAll({ ...data, [armatureId]: next });
      return true;
    },
    exportJson(armatureId) {
      return JSON.stringify({
        version: 1,
        armatureId,
        poses: this.list(armatureId),
      }, null, 2);
    },
    importJson(armatureId, jsonText) {
      if (typeof jsonText !== 'string' || !jsonText.trim()) {
        throw new RangeError('Paste or select non-empty pose library JSON before importing.');
      }
      let parsed;
      try {
        parsed = JSON.parse(jsonText);
      } catch (error) {
        throw new SyntaxError(`Pose library JSON is invalid: ${error.message}`);
      }
      const rawList = Array.isArray(parsed)
        ? parsed
        : Array.isArray(parsed?.poses)
          ? parsed.poses
          : parsed && typeof parsed === 'object' && typeof parsed.name === 'string'
            ? [parsed]
            : null;
      if (!rawList) {
        throw new TypeError('Pose library JSON must be an array of poses or a { poses: [...] } object.');
      }
      let count = 0;
      for (const candidate of rawList) {
        this.save(armatureId, candidate);
        count += 1;
      }
      return count;
    },
  };
}

/** Renders Pose Library controls inside the Physics & Rig Armature card. */
export function createPoseLibrarySection({
  documentReference,
  createElement,
  controller,
  announce,
  applyOperations,
  run,
  armature,
  store,
}) {
  const fieldRow = (labelText, control) => createElement(
    documentReference,
    'label',
    { className: 'crucible-studio-sim-field' },
    createElement(documentReference, 'span', { className: 'crucible-studio-sim-field-label', textContent: labelText }),
    control,
  );

  const poseNameInput = createElement(documentReference, 'input', {
    type: 'text',
    value: '',
    placeholder: 'e.g. walk_contact_L',
    attributes: { 'aria-label': 'Pose name' },
  });

  const poseSelect = createElement(documentReference, 'select', {
    attributes: { 'aria-label': 'Saved pose' },
  });

  const weightSlider = createElement(documentReference, 'input', {
    type: 'range',
    min: '0',
    max: '1',
    step: '0.05',
    value: '1',
    attributes: { 'aria-label': 'Pose blend weight' },
  });

  const weightOutput = createElement(documentReference, 'output', {
    textContent: '100%',
  });

  const propagateModeSelect = createElement(
    documentReference,
    'select',
    { attributes: { 'aria-label': 'Pose propagate mode' } },
    ...POSE_PROPAGATE_MODES.map(entry => createElement(documentReference, 'option', { value: entry.value, textContent: entry.label })),
  );
  propagateModeSelect.value = 'nextKey';

  const jsonTextarea = createElement(documentReference, 'textarea', {
    className: 'crucible-studio-pose-json',
    placeholder: 'Pose library JSON...',
    hidden: true,
    attributes: { 'aria-label': 'Pose library JSON' },
  });

  const fileInput = createElement(documentReference, 'input', {
    type: 'file',
    className: 'crucible-studio-pose-file-input',
    attributes: { accept: '.json,application/json', 'aria-label': 'Load pose library JSON file' },
  });

  let saveButton = null;
  let applyButton = null;
  let flipButton = null;
  let deleteButton = null;

  function refreshSavedPoses(selectedName) {
    const records = store.list(armature.id);
    const options = records.length === 0
      ? [createElement(documentReference, 'option', { value: '', textContent: 'No saved poses' })]
      : records.map(record => createElement(documentReference, 'option', { value: record.name, textContent: record.name }));
    poseSelect.replaceChildren(...options);
    if (records.length > 0) {
      const preferred = selectedName && records.some(record => record.name === selectedName)
        ? selectedName
        : records[0].name;
      poseSelect.value = preferred;
    } else {
      poseSelect.value = '';
    }
    const empty = records.length === 0;
    if (applyButton) {
      applyButton.disabled = empty;
    }
    if (flipButton) {
      flipButton.disabled = empty;
    }
    if (deleteButton) {
      deleteButton.disabled = empty;
    }
  }

  weightSlider.addEventListener('input', () => {
    const weight = Number(weightSlider.value);
    weightOutput.textContent = `${Math.round((Number.isFinite(weight) ? weight : 1) * 100)}%`;
  });

  saveButton = createElement(documentReference, 'button', {
    type: 'button',
    textContent: 'Save pose',
    attributes: { 'aria-label': 'Save current pose' },
  });
  saveButton.addEventListener('click', () => {
    run(() => {
      const recipe = controller.exportRecipe();
      const record = captureRecipeArmaturePose(recipe, armature.id, controller.motionTime, poseNameInput.value);
      store.save(armature.id, record);
      refreshSavedPoses(record.name);
      poseNameInput.value = '';
      announce(`Saved pose ${record.name}`);
    });
  });

  function applySelectedPose(flip) {
    run(() => {
      const record = store.get(armature.id, poseSelect.value);
      if (!record) {
        throw new RangeError('Save or select a pose before applying.');
      }
      const weight = Number(weightSlider.value);
      if (!Number.isFinite(weight) || weight < 0 || weight > 1) {
        throw new RangeError('Pose blend weight must be between 0 and 1.');
      }
      const recipe = controller.exportRecipe();
      const planned = planApplyPoseOperations(recipe, armature.id, record, {
        time: controller.motionTime,
        weight,
        flip,
      });
      controller.assertKeyTracksUnlocked?.(recipe.motion?.tracks, planned.tracks);
      applyOperations(planned.operations, { kind: 'motion' });
      announce(planned.message);
    });
  }

  applyButton = createElement(documentReference, 'button', {
    type: 'button',
    textContent: 'Apply pose',
    attributes: { 'aria-label': 'Apply saved pose' },
  });
  applyButton.addEventListener('click', () => applySelectedPose(false));

  flipButton = createElement(documentReference, 'button', {
    type: 'button',
    textContent: 'Flip L/R',
    attributes: { 'aria-label': 'Flip saved pose left and right and apply' },
  });
  flipButton.addEventListener('click', () => applySelectedPose(true));

  deleteButton = createElement(documentReference, 'button', {
    type: 'button',
    textContent: 'Delete',
    attributes: { 'aria-label': 'Delete saved pose' },
  });
  deleteButton.addEventListener('click', () => {
    run(() => {
      const name = poseSelect.value;
      if (!name || !store.remove(armature.id, name)) {
        throw new RangeError('Select a saved pose to delete.');
      }
      refreshSavedPoses();
      announce(`Deleted pose ${name}`);
    });
  });

  const propagateButton = createElement(documentReference, 'button', {
    type: 'button',
    textContent: 'Propagate',
    attributes: { 'aria-label': 'Propagate pose to keys' },
  });
  propagateButton.addEventListener('click', () => {
    run(() => {
      const recipe = controller.exportRecipe();
      const planned = planPropagatePoseOperations(recipe, armature.id, {
        fromTime: controller.motionTime,
        mode: propagateModeSelect.value,
      });
      controller.assertKeyTracksUnlocked?.(recipe.motion?.tracks, planned.tracks);
      applyOperations(planned.operations, { kind: 'motion' });
      announce(planned.message);
    });
  });

  const restButton = createElement(documentReference, 'button', {
    type: 'button',
    textContent: 'Apply as rest',
    attributes: { 'aria-label': 'Apply current pose as rest pose' },
  });
  restButton.addEventListener('click', () => {
    run(() => {
      const recipe = controller.exportRecipe();
      const planned = planApplyPoseAsRestOperations(recipe, armature.id, controller.motionTime);
      controller.assertKeyTracksUnlocked?.(recipe.motion?.tracks, planned.tracks);
      applyOperations(planned.operations);
      announce(planned.message);
    });
  });

  const exportJsonButton = createElement(documentReference, 'button', {
    type: 'button',
    textContent: 'Export JSON',
    attributes: { 'aria-label': 'Export pose library JSON' },
  });
  exportJsonButton.addEventListener('click', () => {
    run(() => {
      const jsonText = store.exportJson(armature.id);
      jsonTextarea.value = jsonText;
      jsonTextarea.hidden = false;
      const view = documentReference.defaultView;
      if (view && typeof Blob === 'function' && typeof URL?.createObjectURL === 'function') {
        const blob = new Blob([jsonText], { type: 'application/json' });
        const href = URL.createObjectURL(blob);
        const link = createElement(documentReference, 'a', {
          attributes: { href, download: `${armature.id}-poses.json` },
        });
        link.click?.();
        setTimeout(() => URL.revokeObjectURL?.(href), 500);
      }
      announce(`Exported pose library JSON for ${armature.id}`);
    });
  });

  const importJsonButton = createElement(documentReference, 'button', {
    type: 'button',
    textContent: 'Import JSON',
    attributes: { 'aria-label': 'Import pose library JSON' },
  });
  importJsonButton.addEventListener('click', () => {
    if (jsonTextarea.hidden && !jsonTextarea.value.trim()) {
      jsonTextarea.hidden = false;
      jsonTextarea.focus?.();
      return;
    }
    run(() => {
      const count = store.importJson(armature.id, jsonTextarea.value);
      refreshSavedPoses();
      jsonTextarea.hidden = true;
      announce(`Imported ${count} pose${count === 1 ? '' : 's'} into ${armature.id}`);
    });
  });

  const loadFileButton = createElement(documentReference, 'button', {
    type: 'button',
    textContent: 'Load file',
    attributes: { 'aria-label': 'Choose pose library JSON file' },
  });
  loadFileButton.addEventListener('click', () => fileInput.click?.());
  fileInput.addEventListener('change', () => {
    const file = fileInput.files?.[0];
    if (!file || typeof file.text !== 'function') {
      return;
    }
    file.text().then(content => {
      run(() => {
        const count = store.importJson(armature.id, content);
        jsonTextarea.value = content;
        refreshSavedPoses();
        announce(`Loaded ${count} pose${count === 1 ? '' : 's'} from file`);
      });
    }).catch(error => announce(error));
  });

  refreshSavedPoses();

  return createElement(
    documentReference,
    'div',
    { className: 'crucible-studio-pose-section', attributes: { 'aria-label': 'Pose library' } },
    createElement(documentReference, 'span', { className: 'crucible-studio-pose-heading', textContent: 'Pose library' }),
    fieldRow('Pose name', poseNameInput),
    fieldRow('Saved pose', poseSelect),
    fieldRow(
      'Blend weight',
      createElement(documentReference, 'div', { className: 'crucible-studio-pose-slider-row' }, weightSlider, weightOutput),
    ),
    createElement(
      documentReference,
      'div',
      { className: 'crucible-studio-pose-buttons' },
      saveButton,
      applyButton,
      flipButton,
      deleteButton,
    ),
    fieldRow('Propagate', propagateModeSelect),
    createElement(
      documentReference,
      'div',
      { className: 'crucible-studio-pose-buttons' },
      propagateButton,
      restButton,
      exportJsonButton,
      importJsonButton,
      loadFileButton,
    ),
    fileInput,
    jsonTextarea,
  );
}
