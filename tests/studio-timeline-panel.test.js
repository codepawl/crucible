import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createAgentScene } from '../src/agent-scene.js';
import { CONSTRAINT_TYPE_NAMES } from '../src/motion-constraint-types.js';
import { createStudioController } from '../src/studio.js';
import { createPropertyKeyButtons } from '../src/studio-property-key-buttons.js';
import {
  addTrackModifier,
  allAnimatedEntries,
  channelKeyAt,
  createDefaultFCurveModifier,
  editChannelKey,
  F_CURVE_MODIFIER_TYPES,
  findChannelTrack,
  normalizeChannelTarget,
  readChannelValue,
  removeChannelKey,
  removeTrackModifier,
  setTrackInterpolation,
  TRACK_INTERPOLATIONS,
  upsertChannelKeyframeTrack,
} from '../src/studio-property-keys.js';
import { frameStepFromFps, snapTimeToFrame } from '../src/studio-timeline-keys.js';
import { buildDefaultConstraint, buildNlaClipLayer, createTimelinePanel } from '../src/studio-timeline-panel.js';
import { createTimelineRows, keyValueForEditor, keyValueFromEditor } from '../src/studio-timeline-rows.js';
import { byLabel, dispatch, installStudioDom } from './support/studio-dom.mjs';

function makeRichRecipe({ withLight = true, withShapeKeys = true } = {}) {
  const geometries = [
    {
      id: 'cube',
      type: 'mesh',
      base: { type: 'box' },
      ...(withShapeKeys ? { shapeKeys: [{ name: 'blink', value: 0.25, offsets: [{ select: { all: true }, offset: [0, 0.1, 0] }] }] } : {}),
    },
    { id: 'orbMesh', type: 'box' },
  ];
  return {
    format: 'crucible.scene',
    schemaVersion: 1,
    geometries,
    materials: [{ id: 'paint', tag: 'surface', color: [0.8, 0.25, 0.2], roughness: 0.4, metallic: 0.1 }],
    nodes: [
      { id: 'hero', geometry: 'cube', material: 'paint', translation: [0, 0.5, 0] },
      { id: 'orb', geometry: 'orbMesh', material: 'paint', translation: [2, 0.5, 0] },
    ],
    camera: { eye: [0, 2, 6], target: [0, 0.5, 0], up: [0, 1, 0], fov: 45, near: 0.1, far: 100 },
    environment: {
      setup: 'studio',
      lightDirection: [-2, 5, 3],
      ...(withLight ? { pointLights: [{ position: [1, 3, 2], color: [1, 0.9, 0.8], intensity: 2 }] } : {}),
    },
  };
}

function makeDomHelpers(documentReference) {
  function createElement(doc, tagName, options = {}, ...children) {
    const element = doc.createElement(tagName);
    for (const [key, value] of Object.entries(options)) {
      if (key === 'attributes') {
        for (const [attribute, attributeValue] of Object.entries(value)) {
          element.setAttribute(attribute, attributeValue);
        }
      } else if (key === 'dataset') {
        Object.assign(element.dataset, value);
      } else {
        element[key] = value;
      }
    }
    element.append(...children);
    return element;
  }

  function createIcon(doc, name) {
    const icon = doc.createElement('span');
    icon.className = 'crucible-studio-icon';
    icon.dataset.icon = name;
    return icon;
  }

  function createIconButton(iconName, label, options = {}) {
    return createElement(documentReference, 'button', {
      type: 'button',
      ...options,
      attributes: { ...(options.attributes ?? {}), 'aria-label': label },
    }, createIcon(documentReference, iconName));
  }

  return { createElement, createIcon, createIconButton };
}

function mountStandaloneTimeline(testContext, recipeOptions = {}) {
  const dom = installStudioDom();
  const documentReference = dom.document;
  const helpers = makeDomHelpers(documentReference);
  const controller = createStudioController({
    scene: createAgentScene(makeRichRecipe(recipeOptions)),
    viewportWidth: 800,
    viewportHeight: 600,
  });
  const announcements = [];
  const announce = message => announcements.push(message instanceof Error ? message.message : String(message));
  const keysElement = helpers.createElement(documentReference, 'div', { className: 'crucible-studio-keys' });
  const trackElement = helpers.createElement(documentReference, 'div', { className: 'crucible-studio-track' }, keysElement);
  trackElement.box = { left: 100, top: 0, width: 414, height: 32, right: 514, bottom: 32 };
  const fallbackFocus = helpers.createElement(documentReference, 'button', { type: 'button', textContent: 'Key' });
  const makeRow = () => {
    const head = helpers.createElement(documentReference, 'div', { className: 'crucible-studio-field-head' });
    const container = helpers.createElement(documentReference, 'div', {}, head);
    return { container };
  };
  const propertyRows = {
    translation: makeRow(),
    rotation: makeRow(),
    scale: makeRow(),
    visible: makeRow(),
    camera: makeRow(),
    material: makeRow(),
    light: makeRow(),
    morph: makeRow(),
  };
  const panel = createTimelinePanel({
    documentReference,
    ...helpers,
    controller,
    announce,
    isDeleteKey: event => event.key === 'Delete' || event.key === 'Backspace',
    keysElement,
    trackElement,
    fallbackFocus,
    propertyRows,
  });
  const root = helpers.createElement(
    documentReference,
    'div',
    {},
    panel.controlsElement,
    panel.loopButton,
    panel.drawerElement,
    panel.rowsElement,
    panel.editorElement,
    trackElement,
    ...Object.values(propertyRows).map(row => row.container),
  );
  dom.container.append(root);
  const syncPanel = () => panel.sync(controller.exportRecipe().motion?.duration ?? 4);
  controller.selectNode('hero');
  syncPanel();
  testContext.after(() => {
    controller.dispose();
    dom.uninstall();
  });
  return { dom, documentReference, controller, panel, root, announcements, syncPanel, helpers };
}

test('pure channel key helpers validate targets, support multi-channel tracks, interpolation, and all 6 F-curve modifiers', () => {
  assert.throws(() => normalizeChannelTarget(null), /Track target must be an object/);
  assert.throws(() => normalizeChannelTarget({ kind: 'unknown', property: 'x' }), /Track kind must be one of/);
  assert.throws(() => normalizeChannelTarget({ kind: 'camera', property: 'zoom' }), /Property for camera/);
  assert.throws(() => normalizeChannelTarget({ kind: 'node', id: '', property: 'visible' }), /requires a non-empty id/);
  assert.deepEqual(normalizeChannelTarget({ kind: 'camera', property: 'fov' }), { kind: 'camera', id: null, property: 'fov' });

  let tracks = [];
  tracks = upsertChannelKeyframeTrack(tracks, { kind: 'node', id: 'hero', property: 'visible' }, 0, 1);
  assert.equal(findChannelTrack(tracks, { kind: 'node', id: 'hero', property: 'visible' }).interpolation, 'STEP');
  assert.equal(channelKeyAt(tracks, { kind: 'node', id: 'hero', property: 'visible' }, 0).value, 1);
  assert.throws(() => upsertChannelKeyframeTrack(tracks, { kind: 'node', id: 'hero', property: 'visible' }, 1, 2), /must be 0 or 1/);
  assert.throws(() => upsertChannelKeyframeTrack(tracks, { kind: 'camera', property: 'fov' }, 0, 'bad'), /1 finite number/);
  assert.throws(() => upsertChannelKeyframeTrack(tracks, { kind: 'camera', property: 'eye' }, 0, [1, 2]), /3 finite numbers/);

  tracks = upsertChannelKeyframeTrack(tracks, { kind: 'camera', property: 'fov' }, 0, 45);
  tracks = upsertChannelKeyframeTrack(tracks, { kind: 'camera', property: 'fov' }, 2, 60);
  tracks = upsertChannelKeyframeTrack(tracks, { kind: 'camera', property: 'fov' }, 1, 50);
  assert.deepEqual(findChannelTrack(tracks, { kind: 'camera', property: 'fov' }).keyframes.map(key => key.time), [0, 1, 2]);
  tracks = upsertChannelKeyframeTrack(tracks, { kind: 'camera', property: 'fov' }, 1, 52);
  assert.equal(channelKeyAt(tracks, { kind: 'camera', property: 'fov' }, 1).value, 52);

  // Interpolation transitions: LINEAR -> CUBICSPLINE -> SMOOTH -> STEP
  for (const mode of TRACK_INTERPOLATIONS) {
    tracks = setTrackInterpolation(tracks, { kind: 'camera', property: 'fov' }, mode);
    const fovTrack = findChannelTrack(tracks, { kind: 'camera', property: 'fov' });
    assert.equal(fovTrack.interpolation, mode);
    if (mode === 'CUBICSPLINE') {
      assert.equal(fovTrack.keyframes[0].inTangent, 0);
      assert.equal(fovTrack.keyframes[0].outTangent, 0);
    }
  }
  tracks = setTrackInterpolation(tracks, { kind: 'camera', property: 'fov' }, 'CUBICSPLINE');
  tracks = upsertChannelKeyframeTrack(tracks, { kind: 'camera', property: 'fov' }, 3, 70);
  assert.equal(channelKeyAt(tracks, { kind: 'camera', property: 'fov' }, 3).inTangent, 0);
  tracks = editChannelKey(tracks, { kind: 'camera', property: 'fov' }, 3, { value: 72 });
  assert.equal(channelKeyAt(tracks, { kind: 'camera', property: 'fov' }, 3).value, 72);
  assert.throws(() => editChannelKey(tracks, { kind: 'camera', property: 'fov' }, 3, { easing: 'easeInQuad' }), /LINEAR or SMOOTH/);
  assert.throws(() => editChannelKey(tracks, { kind: 'camera', property: 'fov' }, 9, { value: 50 }), /has no key at 9 s/);
  assert.throws(() => setTrackInterpolation(tracks, { kind: 'camera', property: 'fov' }, 'BAD'), /Track interpolation must be one of/);
  assert.throws(() => setTrackInterpolation(tracks, { kind: 'camera', property: 'roll' }, 'STEP'), /No motion track found/);

  // All 6 F-curve modifiers
  tracks = setTrackInterpolation(tracks, { kind: 'camera', property: 'fov' }, 'LINEAR');
  for (const modifierType of F_CURVE_MODIFIER_TYPES) {
    const modifier = createDefaultFCurveModifier(modifierType);
    tracks = addTrackModifier(tracks, { kind: 'camera', property: 'fov' }, modifier);
  }
  assert.equal(findChannelTrack(tracks, { kind: 'camera', property: 'fov' }).modifiers.length, 6);
  tracks = addTrackModifier(tracks, { kind: 'camera', property: 'fov' }, createDefaultFCurveModifier('noise'));
  tracks = addTrackModifier(tracks, { kind: 'camera', property: 'fov' }, createDefaultFCurveModifier('limits'));
  assert.throws(() => addTrackModifier(tracks, { kind: 'camera', property: 'fov' }, createDefaultFCurveModifier('noise')), /maximum of 8/);
  assert.throws(() => createDefaultFCurveModifier('unknown'), /F-curve modifier type/);
  assert.throws(() => addTrackModifier(tracks, { kind: 'camera', property: 'fov' }, null), /F-curve modifier must have type/);
  assert.throws(() => addTrackModifier(tracks, { kind: 'camera', property: 'roll' }, createDefaultFCurveModifier('noise')), /No motion track found/);
  tracks = upsertChannelKeyframeTrack(tracks, { kind: 'node', id: 'hero', property: 'rotation' }, 0, [0, 0, 0, 1]);
  assert.throws(() => addTrackModifier(tracks, { kind: 'node', id: 'hero', property: 'rotation' }, createDefaultFCurveModifier('noise')), /Rotation tracks accept only/);
  tracks = addTrackModifier(tracks, { kind: 'node', id: 'hero', property: 'rotation' }, createDefaultFCurveModifier('cycles'));
  tracks = removeTrackModifier(tracks, { kind: 'node', id: 'hero', property: 'rotation' }, 0);
  assert.equal(findChannelTrack(tracks, { kind: 'node', id: 'hero', property: 'rotation' }).modifiers, undefined);
  assert.throws(() => removeTrackModifier(tracks, { kind: 'node', id: 'hero', property: 'rotation' }, 0), /Modifier index must be/);
  assert.throws(() => removeTrackModifier(tracks, { kind: 'camera', property: 'roll' }, 0), /No motion track found/);

  // Keep 1 modifier when removing from multi-modifier track
  tracks = removeTrackModifier(tracks, { kind: 'camera', property: 'fov' }, 0);
  assert.equal(findChannelTrack(tracks, { kind: 'camera', property: 'fov' }).modifiers.length, 7);

  // Ordering & removal
  tracks = upsertChannelKeyframeTrack(tracks, { kind: 'node', id: 'orb', property: 'translation' }, 0, [1, 2, 3]);
  tracks = upsertChannelKeyframeTrack(tracks, { kind: 'node', id: 'hero', property: 'translation' }, 0, [0, 0, 0]);
  const entries = allAnimatedEntries(tracks);
  assert.equal(entries[0].id, 'hero');
  assert.equal(entries[0].property, 'translation');
  assert.ok(entries.some(entry => entry.kind === 'camera' && entry.property === 'fov'));
  tracks = removeChannelKey(tracks, { kind: 'node', id: 'orb', property: 'translation' }, 0);
  assert.equal(findChannelTrack(tracks, { kind: 'node', id: 'orb', property: 'translation' }), undefined);
});

test('readChannelValue reads defaults and authored values for node, camera, light, material, and morph channels', () => {
  const recipe = makeRichRecipe();
  assert.equal(readChannelValue(recipe, { kind: 'node', id: 'hero', property: 'visible' }), 1);
  assert.equal(readChannelValue({ ...recipe, nodes: [{ ...recipe.nodes[0], visible: false }] }, { kind: 'node', id: 'hero', property: 'visible' }), 0);
  assert.equal(readChannelValue(recipe, { kind: 'node', id: 'hero', property: 'opacity' }), 1);
  assert.deepEqual(readChannelValue(recipe, { kind: 'node', id: 'hero', property: 'translation' }), [0, 0.5, 0]);
  assert.deepEqual(readChannelValue(recipe, { kind: 'node', id: 'hero', property: 'scale' }), [1, 1, 1]);
  assert.equal(readChannelValue(recipe, { kind: 'camera', property: 'fov' }), 45);
  assert.equal(readChannelValue(recipe, { kind: 'light', id: 'point:0', property: 'intensity' }), 2);
  assert.deepEqual(readChannelValue(recipe, { kind: 'material', id: 'paint', property: 'color' }), [0.8, 0.25, 0.2]);
  assert.equal(readChannelValue(recipe, { kind: 'morph', id: 'blink', property: 'weight' }), 0.25);
  assert.equal(readChannelValue(recipe, { kind: 'morph', id: 'missingMorph', property: 'weight' }), 0);
  assert.throws(() => readChannelValue(recipe, { kind: 'node', id: 'nope', property: 'visible' }), /Unknown node/);
  assert.throws(() => readChannelValue(recipe, { kind: 'light', id: 'point:9', property: 'intensity' }), /Unknown light/);
  assert.throws(() => readChannelValue(recipe, { kind: 'material', id: 'nope', property: 'color' }), /Unknown material/);
  assert.throws(() => readChannelValue(recipe, { kind: 'effects', property: 'exposure' }), /Pass an explicit value/);
});

test('frameStepFromFps and snapTimeToFrame convert frame rates cleanly and validate FPS', () => {
  assert.equal(frameStepFromFps(25), 0.04);
  assert.equal(snapTimeToFrame(0.05, 4, 25), 0.04);
  assert.equal(snapTimeToFrame(-1, 4, 24), 0);
  assert.equal(snapTimeToFrame(10, 4, 24), 4);
  assert.throws(() => frameStepFromFps(0), /FPS must be a positive finite number/);
  assert.throws(() => frameStepFromFps(Number.NaN), /FPS must be a positive finite number/);
});

test('timeline panel controls update Duration, FPS, Loop, Interpolation, All animated scope, and extra channels', testContext => {
  const { controller, panel, root, announcements, syncPanel } = mountStandaloneTimeline(testContext);
  const durationInput = byLabel(root, 'Duration in seconds');
  const fpsInput = byLabel(root, 'Frames per second');
  const loopButton = byLabel(root, 'Loop playback');
  const interpolationSelect = byLabel(root, 'Track interpolation');
  const scopeButton = byLabel(root, 'Show all animated tracks');
  const channelSelect = byLabel(root, 'Channel to key');
  const keyChannelButton = byLabel(root, 'Key selected channel');

  // Pending settings before any motion exists
  durationInput.value = '6';
  dispatch(durationInput, 'change');
  assert.equal(durationInput.value, '6');
  loopButton.click();
  assert.equal(loopButton.getAttribute('aria-pressed'), 'false');
  assert.throws(() => controller.updateMotionSettings({ duration: 5 }), /Add a keyframe or motion layer/);
  assert.throws(() => controller.updateMotionSettings(null), /expects an object/);

  // FPS writes straight to scene output
  fpsInput.value = '60';
  dispatch(fpsInput, 'change');
  assert.equal(controller.exportRecipe().output.fps, 60);

  // Add keys across two objects + extra channels (visible, camera, material, light, morph)
  controller.insertNodeKeyframe('hero');
  controller.setMotionTime(2);
  controller.insertNodeKeyframe('hero');
  controller.setMotionTime(0);
  controller.selectNode('orb');
  controller.insertNodeKeyframe('orb');
  controller.selectNode('hero');
  syncPanel();

  // Duration & Loop now mutate recipe.motion
  durationInput.value = '8';
  dispatch(durationInput, 'change');
  assert.equal(controller.exportRecipe().motion.duration, 8);
  assert.throws(() => controller.updateMotionSettings({ duration: 0 }), /above 0/);
  assert.throws(() => controller.updateMotionSettings({ loop: 'yes' }), /true or false/);

  loopButton.click();
  assert.equal(controller.exportRecipe().motion.loop, false);
  syncPanel();
  assert.equal(loopButton.getAttribute('aria-pressed'), 'false');

  // Interpolation mode switcher across all 4 modes
  for (const mode of TRACK_INTERPOLATIONS) {
    interpolationSelect.value = mode;
    dispatch(interpolationSelect, 'change');
    syncPanel();
    const translationTrack = controller.exportRecipe().motion.tracks.find(track => track.id === 'hero' && track.property === 'translation');
    assert.equal(translationTrack.interpolation, mode);
  }
  interpolationSelect.value = 'LINEAR';
  dispatch(interpolationSelect, 'change');

  // Key extra channels via quick channel selector and inspector buttons
  for (const channelId of ['node:visible', 'camera:fov', 'material:color', 'light:intensity', 'morph:weight']) {
    channelSelect.value = channelId;
    keyChannelButton.click();
  }
  syncPanel();
  const tracks = controller.exportRecipe().motion.tracks;
  assert.ok(tracks.some(track => track.kind === 'node' && track.property === 'visible'));
  assert.ok(tracks.some(track => track.kind === 'camera' && track.property === 'fov'));
  assert.ok(tracks.some(track => track.kind === 'material' && track.property === 'color'));
  assert.ok(tracks.some(track => track.kind === 'light' && track.property === 'intensity'));
  assert.ok(tracks.some(track => track.kind === 'morph' && track.property === 'weight'));

  // Toggle dope sheet scope: Selected vs All animated
  assert.equal(panel.getScope(), 'selected');
  assert.equal(root.querySelectorAll('.crucible-studio-keyrow').length, 5, 'one group header for the part plus its four channel rows');
  scopeButton.click();
  assert.equal(panel.getScope(), 'all');
  assert.equal(scopeButton.getAttribute('aria-pressed'), 'true');
  assert.ok(root.querySelectorAll('.crucible-studio-keyrow').length >= 10);

  // Select a scalar channel key in All animated mode and edit/delete it
  const fovRow = root.querySelectorAll('.crucible-studio-keyrow').find(row => row.dataset.kind === 'camera' && row.dataset.property === 'fov');
  assert.ok(fovRow);
  const fovMarker = fovRow.querySelector('.crucible-studio-lane-key');
  fovMarker.click();
  assert.equal(byLabel(root, 'Key Y').hidden, true);
  assert.equal(byLabel(root, 'Key Z').hidden, true);
  const xInput = byLabel(root, 'Key X');
  xInput.value = '55';
  dispatch(xInput, 'change');
  assert.equal(controller.exportRecipe().motion.tracks.find(track => track.kind === 'camera' && track.property === 'fov').keyframes[0].value, 55);
  byLabel(root, 'Delete key').click();
  syncPanel();
  assert.equal(controller.exportRecipe().motion.tracks.some(track => track.kind === 'camera' && track.property === 'fov'), false);

  // Toggle back to selected scope via API
  panel.setScope('selected');
  assert.equal(panel.setScope('selected'), 'selected');
  assert.throws(() => panel.setScope('invalid'), /must be "selected" or "all"/);
  assert.ok(announcements.length > 0);
});

test('property key buttons support light, camera, material, morph, visible, custom channelRows, and error handling', testContext => {
  const { controller, root, syncPanel, documentReference, helpers } = mountStandaloneTimeline(testContext);
  byLabel(root, 'Key visibility').click();
  syncPanel();
  assert.equal(byLabel(root, 'Key visibility').getAttribute('aria-pressed'), 'true');
  byLabel(root, 'Key visibility').click();
  syncPanel();
  assert.equal(byLabel(root, 'Key visibility').getAttribute('aria-pressed'), 'false');

  byLabel(root, 'Key camera FOV').click();
  syncPanel();
  assert.equal(byLabel(root, 'Key camera FOV').getAttribute('aria-pressed'), 'true');

  byLabel(root, 'Key material color').click();
  syncPanel();
  assert.equal(byLabel(root, 'Key material color').getAttribute('aria-pressed'), 'true');

  byLabel(root, 'Key shape key weight').click();
  syncPanel();
  assert.equal(byLabel(root, 'Key shape key weight').getAttribute('aria-pressed'), 'true');

  // Light button enables when light is selected
  assert.equal(byLabel(root, 'Key light intensity').disabled, true);
  controller.selectSceneObject('point:0');
  syncPanel();
  assert.equal(byLabel(root, 'Key light intensity').disabled, false);
  byLabel(root, 'Key light intensity').click();
  syncPanel();
  assert.equal(byLabel(root, 'Key light intensity').getAttribute('aria-pressed'), 'true');

  // Custom channelRows and unsupported row validation
  const customContainer = helpers.createElement(documentReference, 'div', {});
  const customMessages = [];
  const custom = createPropertyKeyButtons({
    controller,
    rows: {},
    channelRows: [{
      key: 'camRoll',
      label: 'camera roll',
      container: customContainer,
      resolveTarget: () => ({ kind: 'camera', property: 'roll' }),
      resolveValue: () => 0.1,
    }],
    createIconButton: helpers.createIconButton,
    announce: message => customMessages.push(String(message)),
  });
  custom.sync();
  customContainer.querySelector('button').click();
  custom.sync();
  assert.equal(customContainer.querySelector('button').getAttribute('aria-pressed'), 'true');
  assert.throws(() => createPropertyKeyButtons({
    controller,
    rows: { bogus: { container: customContainer } },
    createIconButton: helpers.createIconButton,
    announce: () => {},
  }), /Unsupported key button row/);
});

test('Motion & Constraints drawer exposes all 23 node constraint types, all 6 F-curve modifiers, and NLA clip layers', testContext => {
  const { controller, panel, root, announcements, syncPanel } = mountStandaloneTimeline(testContext);
  const drawerToggle = root.querySelector('button[aria-expanded]');
  assert.equal(panel.isDrawerOpen(), false);
  assert.equal(panel.drawerElement.hidden, true);
  drawerToggle.click();
  assert.equal(panel.isDrawerOpen(), true);
  assert.equal(panel.drawerElement.hidden, false);

  // All 23 engine constraint types appear in the dropdown and build schema-valid constraints accepted by createAgentScene!
  const constraintSelect = byLabel(root, 'Constraint type');
  assert.equal(constraintSelect.children.length, 23);
  assert.deepEqual(constraintSelect.children.map(option => option.value), [...CONSTRAINT_TYPE_NAMES]);
  for (const type of CONSTRAINT_TYPE_NAMES) {
    const built = buildDefaultConstraint(type, 'hero', 'orb', 0.75);
    assert.equal(built.type, type);
    assert.equal(built.node, 'hero');
    const scene = createAgentScene({
      ...makeRichRecipe(),
      motion: { duration: 4, loop: true, tracks: [], constraints: [built] },
    });
    assert.equal(scene.exportRecipe().motion.constraints[0].type, type);
  }
  assert.throws(() => buildDefaultConstraint('bogus', 'hero', 'orb'), /Constraint type must be one of/);
  assert.throws(() => buildDefaultConstraint('copy_location', '', 'orb'), /Select a node/);
  assert.throws(() => buildDefaultConstraint('copy_location', 'hero', 'hero'), /needs a target node other than/);

  // Add & remove constraint through the drawer UI
  constraintSelect.value = 'track_to';
  byLabel(root, 'Constraint influence').value = '0.8';
  const addConstraintButton = root.querySelectorAll('button').find(button => button.textContent === 'Add constraint');
  addConstraintButton.click();
  syncPanel();
  assert.equal(controller.exportRecipe().motion.constraints.length, 1);
  assert.equal(controller.exportRecipe().motion.constraints[0].type, 'track_to');
  byLabel(root, 'Remove constraint 1').click();
  syncPanel();
  assert.equal(controller.exportRecipe().motion ?? null, null);

  // F-curve modifiers: add all 6 types via drawer UI and remove them
  const modifierSelect = byLabel(root, 'F-curve modifier type');
  assert.equal(modifierSelect.children.length, 6);
  const addModifierButton = root.querySelectorAll('button').find(button => button.textContent === 'Add modifier');
  addModifierButton.click(); // no track yet -> announces cleanly
  assert.ok(announcements.some(text => text.includes('Add a keyframe track')));
  controller.togglePropertyKeyframe('hero', 'translation');
  syncPanel();
  for (const modifierType of F_CURVE_MODIFIER_TYPES) {
    modifierSelect.value = modifierType;
    addModifierButton.click();
    syncPanel();
  }
  assert.equal(controller.exportRecipe().motion.tracks[0].modifiers.length, 6);
  byLabel(root, 'Remove cycles modifier').click();
  syncPanel();
  assert.equal(controller.exportRecipe().motion.tracks[0].modifiers.length, 5);

  // NLA clip layer builder validation & drawer UI interaction
  const layer = buildNlaClipLayer({ clip: 0, weight: 0.8, blend: 'add', start: 0.5, scale: 1.5, repeat: 2 });
  assert.deepEqual(layer, { clip: 0, weight: 0.8, strip: { start: 0.5, scale: 1.5, repeat: 2, blend: 'add' } });
  assert.throws(() => buildNlaClipLayer({ clip: -1 }), /Clip index/);
  assert.throws(() => buildNlaClipLayer({ weight: 2 }), /Layer weight/);
  assert.throws(() => buildNlaClipLayer({ blend: 'multiply' }), /Layer blend/);
  assert.throws(() => buildNlaClipLayer({ start: -1 }), /Strip start/);
  assert.throws(() => buildNlaClipLayer({ scale: 0 }), /Strip scale/);
  assert.throws(() => buildNlaClipLayer({ repeat: 0 }), /Strip repeat/);

  // Adding a layer on a scene without imported clips cleanly catches & announces engine error
  const addLayerButton = root.querySelectorAll('button').find(button => button.textContent === 'Add layer');
  addLayerButton.click();
  assert.ok(announcements.length > 0);

  // Render & remove an existing NLA layer cleanly using a mock controller
  const mockState = {
    recipe: { ...makeRichRecipe(), motion: { duration: 4, loop: true, tracks: [], layers: [layer] } },
  };
  const mockController = {
    selectedNodeId: 'hero',
    selectedObjectKey: null,
    motionTime: 0,
    exportRecipe: () => mockState.recipe,
    nodeKeyframeTimes: () => [],
    nodePropertyKeys: () => [],
    allPropertyKeys: () => [],
    applyImportOperations: operations => {
      mockState.recipe = { ...mockState.recipe, motion: operations[0].motion };
    },
  };
  const mockKeys = root.ownerDocument.createElement('div');
  const mockTrack = root.ownerDocument.createElement('div');
  const mockPanel = createTimelinePanel({
    documentReference: root.ownerDocument,
    ...makeDomHelpers(root.ownerDocument),
    controller: mockController,
    announce: () => {},
    isDeleteKey: () => false,
    keysElement: mockKeys,
    trackElement: mockTrack,
    fallbackFocus: mockKeys,
  });
  mockPanel.setDrawerOpen(true);
  mockPanel.sync(4);
  const removeLayerButton = byLabel(mockPanel.drawerElement, 'Remove NLA layer 1');
  removeLayerButton.click();
  mockPanel.sync(4);
  assert.equal(mockState.recipe.motion, null);
});

test('timeline rows handle scalar helpers, key dragging, nudging, delete, Escape cancel, and channel edge cases', testContext => {
  const { controller, root, syncPanel } = mountStandaloneTimeline(testContext, { withLight: false, withShapeKeys: false });
  assert.deepEqual(keyValueForEditor('fov', 45), [45]);
  assert.equal(keyValueFromEditor('fov', [55, 0, 0], true), 55);

  // Quick channel gracefully announces when no light/morph exists
  const channelSelect = byLabel(root, 'Channel to key');
  const keyChannelButton = byLabel(root, 'Key selected channel');
  channelSelect.value = 'light:intensity';
  keyChannelButton.click();
  channelSelect.value = 'morph:weight';
  keyChannelButton.click();

  controller.togglePropertyKeyframe('hero', 'translation');
  controller.setMotionTime(2);
  controller.togglePropertyKeyframe('hero', 'translation');
  controller.setMotionTime(0);
  syncPanel();

  const lane = root.querySelectorAll('.crucible-studio-keylane')[1];
  lane.box = { left: 100, top: 0, width: 414, height: 28, right: 514, bottom: 28 };
  const secondKey = root.querySelectorAll('.crucible-studio-lane-key')[1];

  // Pointer drag + Escape cancel
  dispatch(secondKey, 'pointerdown', { button: 2, clientX: 300 });
  dispatch(secondKey, 'pointerdown', { button: 0, clientX: 300 });
  dispatch(secondKey, 'pointermove', { clientX: 301 });
  dispatch(secondKey, 'pointermove', { clientX: 250 });
  dispatch(secondKey, 'keydown', { key: 'Escape' });
  assert.deepEqual(controller.nodePropertyKeys('hero')[0].keys.map(key => key.time), [0, 2]);

  // Pointer drag + commit
  const freshKey = root.querySelectorAll('.crucible-studio-lane-key')[1];
  const freshLane = root.querySelectorAll('.crucible-studio-keylane')[1];
  freshLane.box = { left: 100, top: 0, width: 414, height: 28, right: 514, bottom: 28 };
  dispatch(freshKey, 'pointerdown', { button: 0, clientX: 300 });
  dispatch(freshKey, 'pointermove', { clientX: 250 });
  dispatch(freshKey, 'pointerup', { clientX: 250 });
  syncPanel();
  assert.notEqual(controller.nodePropertyKeys('hero')[0].keys[1].time, 2);

  // Keyboard nudge & Delete on row marker
  const nudgedKey = root.querySelectorAll('.crucible-studio-lane-key')[1];
  const beforeNudge = controller.nodePropertyKeys('hero')[0].keys[1].time;
  dispatch(nudgedKey, 'keydown', { key: 'ArrowRight', shiftKey: true });
  syncPanel();
  assert.ok(controller.nodePropertyKeys('hero')[0].keys[1].time > beforeNudge);
  dispatch(root.querySelectorAll('.crucible-studio-lane-key')[1], 'keydown', { key: 'Enter' });
  dispatch(root.querySelectorAll('.crucible-studio-lane-key')[1], 'keydown', { key: 'Delete' });
  syncPanel();
  assert.equal(controller.nodePropertyKeys('hero')[0].keys.length, 1);

  // createTimelineRows invalid initialScope falls back cleanly to selected
  const rows = createTimelineRows({
    documentReference: root.ownerDocument,
    ...makeDomHelpers(root.ownerDocument),
    controller,
    announce: () => {},
    isDeleteKey: () => false,
    initialScope: 'unknown',
  });
  assert.equal(rows.getScope(), 'selected');
});

test('full branch coverage for property-keys, key-buttons, timeline-rows, and timeline-panel edge cases', testContext => {
  const { dom, controller, panel, root, announcements, syncPanel, documentReference, helpers } = mountStandaloneTimeline(testContext);

  // readChannelValue with host.nodePose, updateChannelKeyframe & deleteChannelKeyframe on node target with patch.time
  const poseVal = readChannelValue(controller.exportRecipe(), { kind: 'node', id: 'hero', property: 'translation' }, { nodePose: () => ({ translation: [9, 8, 7] }) });
  assert.deepEqual(poseVal, [9, 8, 7]);
  controller.toggleChannelKeyframe({ kind: 'node', id: 'hero', property: 'visible' }, 1);
  controller.updateChannelKeyframe({ kind: 'node', id: 'hero', property: 'visible' }, 0, { time: 1.5, value: 0 });
  assert.equal(controller.exportRecipe().motion.tracks.find(track => track.property === 'visible').keyframes[0].time, 1.5);
  controller.deleteChannelKeyframe({ kind: 'node', id: 'hero', property: 'visible' }, 1.5);
  assert.equal(controller.exportRecipe().motion ?? null, null);

  // Interpolation select change with no tracks does nothing cleanly
  const interpolationSelect = byLabel(root, 'Track interpolation');
  interpolationSelect.value = 'STEP';
  dispatch(interpolationSelect, 'change');

  // Spot light & area light fallback resolution + unknown quick channel option
  const channelSelect = byLabel(root, 'Channel to key');
  const keyChannelButton = byLabel(root, 'Key selected channel');
  channelSelect.value = 'unknown:channel';
  keyChannelButton.click();
  controller.selectSceneObject('point:0');
  channelSelect.value = 'light:intensity';
  keyChannelButton.click();
  controller.selectNode('hero');

  const spotController = createStudioController({
    scene: createAgentScene({
      ...makeRichRecipe({ withLight: false }),
      environment: { setup: 'studio', lightDirection: [-2, 5, 3], spotLights: [{ position: [0, 3, 0], direction: [0, -1, 0], color: [1, 1, 1], intensity: 2 }] },
    }),
    viewportWidth: 800,
    viewportHeight: 600,
  });
  const areaController = createStudioController({
    scene: createAgentScene({
      ...makeRichRecipe({ withLight: false }),
      environment: { setup: 'studio', lightDirection: [-2, 5, 3], areaLights: [{ position: [0, 3, 0], direction: [0, -1, 0], color: [1, 1, 1], intensity: 2, width: 1, height: 1 }] },
    }),
    viewportWidth: 800,
    viewportHeight: 600,
  });
  for (const extraController of [spotController, areaController]) {
    const keysContainer = helpers.createElement(documentReference, 'div', {});
    const trackContainer = helpers.createElement(documentReference, 'div', {}, keysContainer);
    const extraPanel = createTimelinePanel({
      documentReference, ...helpers, controller: extraController, announce: () => {}, isDeleteKey: () => false,
      keysElement: keysContainer, trackElement: trackContainer, fallbackFocus: keysContainer,
    });
    extraPanel.sync(4);
    byLabel(extraPanel.controlsElement, 'Channel to key').value = 'light:intensity';
    byLabel(extraPanel.controlsElement, 'Key selected channel').click();
    assert.equal(extraController.exportRecipe().motion.tracks[0].kind, 'light');
    extraController.dispose();
  }

  // Two constraints -> remove one keeps the other; two NLA layers -> remove one keeps the other
  panel.setDrawerOpen(true);
  syncPanel();
  const constraintSelect = byLabel(root, 'Constraint type');
  const addConstraintButton = root.querySelectorAll('button').find(button => button.textContent === 'Add constraint');
  constraintSelect.value = 'limit_location';
  addConstraintButton.click();
  constraintSelect.value = 'limit_scale';
  addConstraintButton.click();
  syncPanel();
  assert.equal(controller.exportRecipe().motion.constraints.length, 2);
  byLabel(root, 'Remove constraint 1').click();
  syncPanel();
  assert.equal(controller.exportRecipe().motion.constraints.length, 1);

  const mockLayersState = {
    recipe: {
      ...makeRichRecipe(),
      motion: {
        duration: 4,
        loop: true,
        tracks: [],
        layers: [buildNlaClipLayer({ clip: 0 }), buildNlaClipLayer({ clip: 1 })],
      },
    },
  };
  const mockLayersController = {
    selectedNodeId: 'hero',
    selectedObjectKey: null,
    motionTime: 0,
    exportRecipe: () => mockLayersState.recipe,
    nodeKeyframeTimes: () => [],
    nodePropertyKeys: () => [],
    allPropertyKeys: () => [],
    applyImportOperations: ops => { mockLayersState.recipe = { ...mockLayersState.recipe, motion: ops[0].motion }; },
  };
  const mlKeys = helpers.createElement(documentReference, 'div', {});
  const mlPanel = createTimelinePanel({
    documentReference, ...helpers, controller: mockLayersController, announce: () => {}, isDeleteKey: () => false,
    keysElement: mlKeys, trackElement: mlKeys, fallbackFocus: mlKeys,
  });
  mlPanel.setDrawerOpen(true);
  mlPanel.sync(4);
  byLabel(mlPanel.drawerElement, 'Remove NLA layer 1').click();
  assert.equal(mockLayersState.recipe.motion.layers.length, 1);

  // Property key buttons: no selection guard, null target guard, and catch/announce error paths
  const btnErrors = [];
  const errContainerA = helpers.createElement(documentReference, 'div', {});
  const errContainerB = helpers.createElement(documentReference, 'div', {});
  const throwingController = {
    selectedNodeId: null,
    selectedObjectKey: null,
    motionTime: 0,
    exportRecipe: () => makeRichRecipe(),
    togglePropertyKeyframe() { throw new Error('pose boom'); },
    toggleChannelKeyframe() { throw new Error('channel boom'); },
  };
  const errButtons = createPropertyKeyButtons({
    controller: throwingController,
    rows: { translation: { container: errContainerA } },
    channelRows: [{
      key: 'custom',
      label: 'custom',
      container: errContainerB,
      resolveTarget: candidateController => (candidateController.selectedNodeId ? { kind: 'camera', property: 'fov' } : null),
    }],
    createIconButton: helpers.createIconButton,
    announce: err => btnErrors.push(err instanceof Error ? err.message : String(err)),
  });
  errButtons.sync();
  errContainerA.querySelector('button').click();
  errContainerB.querySelector('button').click();
  throwingController.selectedNodeId = 'hero';
  errContainerA.querySelector('button').click();
  errContainerB.querySelector('button').click();
  assert.deepEqual(btnErrors, ['pose boom', 'channel boom']);

  // Timeline rows: custom cubic-bezier easing, focus preservation, drag guard, pointercancel/lostpointercapture, and run error catch
  controller.togglePropertyKeyframe('hero', 'translation');
  controller.updatePropertyKeyframe('hero', 'translation', 0, { easing: 'cubic-bezier(0.2, 0, 0.2, 1)' });
  syncPanel();
  const rowKey = root.querySelector('.crucible-studio-lane-key');
  rowKey.focus();
  rowKey.click();
  assert.equal(byLabel(root, 'Key easing').value, 'cubic-bezier(0.2, 0, 0.2, 1)');
  // Re-sync while dragging returns early, pointercancel & lostpointercapture finish cleanly
  const lane = root.querySelectorAll('.crucible-studio-keylane')[1];
  lane.box = { left: 100, top: 0, width: 414, height: 28, right: 514, bottom: 28 };
  const focusedKey = root.querySelector('.crucible-studio-lane-key');
  dispatch(focusedKey, 'pointerup');
  dispatch(focusedKey, 'pointerdown', { button: 0, clientX: 107 });
  syncPanel();
  dispatch(focusedKey, 'pointermove', { clientX: 250 });
  dispatch(focusedKey, 'pointercancel');
  dom.runTimers();
  dispatch(focusedKey, 'pointerdown', { button: 0, clientX: 107 });
  dispatch(focusedKey, 'lostpointercapture');
  // ArrowLeft at t=0 hits sameTime early return cleanly
  dispatch(root.querySelector('.crucible-studio-lane-key'), 'keydown', { key: 'ArrowLeft' });
  // Time input change with invalid negative / NaN triggers run error path cleanly
  const timeInput = byLabel(root, 'Key time in seconds');
  timeInput.value = 'NaN';
  dispatch(timeInput, 'change');
  // Delete key then fire timeInput change while selection is null to hit editSelectedKey guard
  byLabel(root, 'Delete key').click();
  dispatch(timeInput, 'change');
  assert.ok(announcements.length > 0);
});

test('Animation timeline drawer stays centered in a multi-column grid with inset focus rings', async () => {
  const { registeredStudioStyles } = await import('../src/studio-registry.js');
  const styles = registeredStudioStyles();
  assert.match(styles, /\.crucible-studio-motion-drawer[\s\S]*grid-template-columns:\s*repeat\(auto-fit,\s*minmax\(220px,\s*1fr\)\)/);
  assert.match(styles, /\.crucible-studio-timeline-dock :is\(button, input, select\):focus-visible[\s\S]*outline-offset:\s*-2px;/);
  assert.doesNotMatch(styles, /\.crucible-studio\[data-workspace="animate"\]:has\(\.crucible-studio-motion-drawer:not\(\[hidden\]\)\)\s*\.crucible-studio-bottombar[\s\S]*inset-inline-start:\s*max\(244px/);
});
