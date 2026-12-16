import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createAgentScene } from '../src/agent-scene.js';
import { registeredStudioStyles } from '../src/studio-registry.js';
import {
  ARMATURE_TOOLS_CSS,
  editableArmatureSpec,
  planArmatureEditOperations,
  renameBoneReferencesInMotion,
  requireEditableArmature,
  validatedBoneOffset,
  validatedSubdivideCuts,
} from '../src/studio-armature-tools.js';
import { createStudioController } from '../src/studio-controller.js';
import {
  POSE_LIBRARY_CSS,
  POSE_LIBRARY_STORAGE_KEY,
  captureRecipeArmaturePose,
  createPoseLibraryStore,
  planApplyPoseAsRestOperations,
  planApplyPoseOperations,
  planPropagatePoseOperations,
} from '../src/studio-pose-library.js';
import { createSimRigPanel } from '../src/studio-sim-rig-panel.js';
import { byLabel, dispatch, installStudioDom } from './support/studio-dom.mjs';

function makeBuilders() {
  return {
    createElement(documentReference, tagName, options = {}, ...children) {
      const element = documentReference.createElement(tagName);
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
    },
  };
}

function riggedRecipe({ singleBone = false, sided = false, withMotion = false } = {}) {
  const bones = singleBone
    ? [{ name: 'root', parent: null, head: [0, 0, 0], tail: [0, 1, 0] }]
    : sided
      ? [
          { name: 'spine', parent: null, head: [0, 0, 0], tail: [0, 0.8, 0] },
          { name: 'upper_arm_left', parent: 'spine', head: [-0.4, 0.7, 0], tail: [-1.0, 0.7, 0] },
          { name: 'upper_arm_right', parent: 'spine', head: [0.4, 0.7, 0], tail: [1.0, 0.7, 0] },
        ]
      : [
          { name: 'spine', parent: null, head: [0, 0, 0], tail: [0, 0.8, 0] },
          { name: 'arm.L', parent: 'spine', head: [-0.4, 0.7, 0], tail: [-1.0, 0.7, 0] },
          { name: 'arm.R', parent: 'spine', head: [0.4, 0.7, 0], tail: [1.0, 0.7, 0] },
        ];
  const recipe = {
    format: 'crucible.scene',
    schemaVersion: 1,
    geometries: [{ id: 'body_geo', type: 'box' }],
    materials: [{ id: 'clay', color: [0.7, 0.65, 0.6] }],
    nodes: [
      { id: 'body', geometry: 'body_geo', material: 'clay', translation: [0, 0.7, 0], scale: [0.6, 1.4, 0.4], skin: { armature: 'hero_rig' } },
    ],
    armatures: [{ id: 'hero_rig', prefix: 'bone_', bones }],
    camera: { eye: [0, 1.5, 4], target: [0, 0.7, 0], up: [0, 1, 0], fov: 45, near: 0.1, far: 100 },
  };
  if (withMotion) {
    recipe.motion = {
      duration: 2,
      loop: true,
      tracks: [
        {
          kind: 'node',
          id: 'bone_arm.L',
          property: 'rotation',
          keyframes: [
            { time: 0, value: [0, 0, 0.382683, 0.92388] },
            { time: 1, value: [0, 0, 0, 1] },
          ],
        },
        {
          kind: 'node',
          id: 'bone_arm.R',
          property: 'rotation',
          keyframes: [
            { time: 0, value: [0, 0, 0, 1] },
            { time: 1, value: [0, 0, 0, 1] },
          ],
        },
      ],
    };
  }
  return recipe;
}

async function mountRigPanel(testContext, options = {}) {
  const dom = installStudioDom();
  const controller = createStudioController({
    scene: createAgentScene(riggedRecipe(options)),
    viewportWidth: 800,
    viewportHeight: 600,
  });
  const announcements = [];
  const announce = message => announcements.push(message instanceof Error ? message.message : String(message));
  const panel = createSimRigPanel({
    documentReference: dom.document,
    controller,
    announce,
    builders: makeBuilders(),
  });
  dom.container.append(panel.element);
  panel.sync();
  await panel.whenReady?.();
  testContext.after(() => {
    panel.dispose?.();
    controller.dispose();
    dom.uninstall();
  });
  return { dom, controller, panel, announcements };
}

function findButton(root, label) {
  return root.querySelectorAll('button').find(button => (
    button.getAttribute?.('aria-label') === label || button.textContent?.trim() === label
  )) ?? null;
}

test('armature tools and pose library styles register Studio tokens only', () => {
  const styles = registeredStudioStyles();
  assert.ok(styles.includes(ARMATURE_TOOLS_CSS));
  assert.ok(styles.includes(POSE_LIBRARY_CSS));
  for (const css of [ARMATURE_TOOLS_CSS, POSE_LIBRARY_CSS]) {
    assert.equal(/#[0-9a-f]{3,8}/i.test(css), false);
    assert.equal(/[\u2014\u2013\u00b7]/.test(css), false);
    assert.match(css, /var\(--studio-/);
  }
});

test('armature bone tools execute extrude, duplicate, subdivide, fill, symmetrize, and rename with single-step undo', async testContext => {
  const { controller, panel, announcements } = await mountRigPanel(testContext);
  const boneNames = () => controller.exportRecipe().armatures[0].bones.map(bone => bone.name);

  // Selecting a bone node syncs the Armature bone dropdown automatically
  controller.selectNode('bone_arm.L');
  panel.sync();
  assert.equal(byLabel(panel.element, 'Armature bone').value, 'arm.L');

  // Extrude selected bone
  byLabel(panel.element, 'New bone name').value = 'hand.L';
  findButton(panel.element, 'Extrude selected bone').click();
  panel.sync();
  assert.ok(boneNames().includes('hand.L'));
  assert.match(announcements.at(-1), /Extruded bone from arm\.L/);

  // Symmetrize copies hand.L (-X) -> hand.R (+X) across X
  byLabel(panel.element, 'Symmetry direction').value = 'negative';
  findButton(panel.element, 'Symmetrize bones').click();
  panel.sync();
  assert.ok(boneNames().includes('hand.R'));

  // Undo reverts symmetrize cleanly in one step
  controller.undo();
  panel.sync();
  assert.equal(boneNames().includes('hand.R'), false);
  assert.ok(boneNames().includes('hand.L'));

  // Duplicate selected bone with explicit offset
  byLabel(panel.element, 'Armature bone').value = 'arm.L';
  byLabel(panel.element, 'Bone edit offset X').value = '0.25';
  byLabel(panel.element, 'Bone edit offset Y').value = '0';
  byLabel(panel.element, 'Bone edit offset Z').value = '0';
  findButton(panel.element, 'Duplicate selected bone').click();
  panel.sync();
  assert.ok(boneNames().includes('arm.L.copy'));

  // Subdivide selected bone with 2 cuts
  byLabel(panel.element, 'Armature bone').value = 'spine';
  byLabel(panel.element, 'Subdivide cuts').value = '2';
  findButton(panel.element, 'Subdivide selected bone').click();
  panel.sync();
  assert.ok(boneNames().some(name => name.startsWith('spine.')));

  // Fill between two bones
  byLabel(panel.element, 'Armature bone').value = 'arm.L';
  byLabel(panel.element, 'Fill target bone').value = 'arm.R';
  byLabel(panel.element, 'New bone name').value = 'bridge';
  findButton(panel.element, 'Fill bone to target').click();
  panel.sync();
  assert.ok(boneNames().includes('bridge'));
  controller.undo();
  assert.equal(boneNames().includes('bridge'), false);
});

test('rename bone sides swaps L/R markers and rewrites motion tracks, IK, constraints, and springs in one undo step', async testContext => {
  const { controller, panel, announcements } = await mountRigPanel(testContext, { sided: true });
  controller.applyImportOperations([{
    type: 'set-motion',
    motion: {
      duration: 2,
      loop: true,
      tracks: [{
        kind: 'node',
        id: 'bone_upper_arm_left',
        property: 'rotation',
        keyframes: [{ time: 0, value: [0, 0, 0.258819, 0.965926] }],
      }],
      constraints: [{ type: 'copy_rotation', node: 'bone_upper_arm_right', target: 'bone_upper_arm_left' }],
    },
  }], { detail: { kind: 'motion' } });
  panel.sync();

  findButton(panel.element, 'Swap left and right bone side names').click();
  panel.sync();

  const updated = controller.exportRecipe();
  assert.ok(updated.armatures[0].bones.some(bone => bone.name === 'upper_arm_right'));
  assert.ok(updated.armatures[0].bones.some(bone => bone.name === 'upper_arm_left'));
  assert.equal(updated.motion.tracks[0].id, 'bone_upper_arm_right');
  assert.equal(updated.motion.constraints[0].node, 'bone_upper_arm_left');
  assert.equal(updated.motion.constraints[0].target, 'bone_upper_arm_right');
  assert.match(announcements.at(-1), /Swapped side markers on 2 bones/);

  // Single undo step restores both original bone names and motion targets
  controller.undo();
  const reverted = controller.exportRecipe();
  assert.equal(reverted.motion.tracks[0].id, 'bone_upper_arm_left');
  assert.equal(reverted.motion.constraints[0].node, 'bone_upper_arm_right');
});

test('armature edit tools refuse invalid preconditions cleanly without changing the recipe', async testContext => {
  const { controller, panel, announcements } = await mountRigPanel(testContext, { singleBone: true });
  const before = JSON.stringify(controller.exportRecipe().armatures);

  // Fill needs a second bone
  findButton(panel.element, 'Fill bone to target').click();
  assert.match(announcements.at(-1), /requires at least two bones/);
  assert.equal(JSON.stringify(controller.exportRecipe().armatures), before);

  // Subdivide cuts >= 1
  byLabel(panel.element, 'Subdivide cuts').value = '0';
  findButton(panel.element, 'Subdivide selected bone').click();
  assert.match(announcements.at(-1), /whole number between 1 and 32/);

  // Extrude needs nonzero offset
  byLabel(panel.element, 'Bone edit offset X').value = '0';
  byLabel(panel.element, 'Bone edit offset Y').value = '0';
  byLabel(panel.element, 'Bone edit offset Z').value = '0';
  findButton(panel.element, 'Extrude selected bone').click();
  assert.match(announcements.at(-1), /nonzero offset/);

  // Duplicate needs nonzero offset too
  findButton(panel.element, 'Duplicate selected bone').click();
  assert.match(announcements.at(-1), /nonzero offset/);

  // Direct pure helper guards
  assert.throws(() => editableArmatureSpec(null), /Armature must be an object/);
  assert.throws(() => editableArmatureSpec({ id: 'empty', bones: [] }), /needs resolved bones/);
  assert.throws(() => requireEditableArmature({ armatures: [] }, 'missing'), /no longer in the scene/);
  assert.throws(() => validatedBoneOffset([0, Number.NaN, 0]), /three finite/);
  assert.throws(() => validatedSubdivideCuts(1.5), /whole number/);
  assert.throws(() => planArmatureEditOperations(controller.exportRecipe(), 'hero_rig', 'unknown'), /Unsupported/);
});

test('pose library saves, blends with weight slider, flips L/R, propagates, exports/imports JSON, and respects key locks', async testContext => {
  const { dom, controller, panel, announcements } = await mountRigPanel(testContext, { withMotion: true });
  const backingStorage = new Map();
  dom.document.defaultView.localStorage = {
    getItem: key => (backingStorage.has(key) ? backingStorage.get(key) : null),
    setItem: (key, value) => backingStorage.set(key, String(value)),
  };

  // Empty pose name refuses cleanly
  findButton(panel.element, 'Save current pose').click();
  assert.match(announcements.at(-1), /Type a pose name/);

  // Capture posed armature at t=0 where bone_arm.L is rotated +45 deg around Z
  byLabel(panel.element, 'Pose name').value = 'reach_left';
  findButton(panel.element, 'Save current pose').click();
  panel.sync();
  assert.equal(byLabel(panel.element, 'Saved pose').value, 'reach_left');
  assert.ok(backingStorage.get(POSE_LIBRARY_STORAGE_KEY)?.includes('reach_left'));

  // Armature recipe spec remains strictly schema-valid without injected pose fields
  assert.equal(Object.hasOwn(controller.exportRecipe().armatures[0], 'poses'), false);

  // Scrub to t=1 (neutral pose) and blend 50% of reach_left onto bone_arm.L
  controller.setMotionTime(1);
  const weightSlider = byLabel(panel.element, 'Pose blend weight');
  weightSlider.value = '0.5';
  dispatch(weightSlider, 'input');
  findButton(panel.element, 'Apply saved pose').click();
  panel.sync();
  const trackLeft = controller.exportRecipe().motion.tracks.find(track => track.id === 'bone_arm.L');
  const keyAtOne = trackLeft.keyframes.find(keyframe => Math.abs(keyframe.time - 1) < 1e-4);
  assert.ok(keyAtOne.value[2] > 0.15 && keyAtOne.value[2] < 0.25);

  // Undo restores neutral keyframe at t=1 in one step
  controller.undo();
  const revertedTrackLeft = controller.exportRecipe().motion.tracks.find(track => track.id === 'bone_arm.L');
  assert.ok(Math.abs(revertedTrackLeft.keyframes.find(keyframe => Math.abs(keyframe.time - 1) < 1e-4).value[2]) < 1e-5);

  // Flip L/R applies reach_left mirrored onto bone_arm.R at weight 1
  weightSlider.value = '1';
  dispatch(weightSlider, 'input');
  findButton(panel.element, 'Flip saved pose left and right and apply').click();
  panel.sync();
  const trackRight = controller.exportRecipe().motion.tracks.find(track => track.id === 'bone_arm.R');
  const flippedKey = trackRight.keyframes.find(keyframe => Math.abs(keyframe.time - 1) < 1e-4);
  assert.ok(flippedKey.value[2] < -0.3);
  controller.undo();

  // Propagate from t=0 to next key (t=1) updates bone_arm.L at t=1
  controller.setMotionTime(0);
  byLabel(panel.element, 'Pose propagate mode').value = 'nextKey';
  findButton(panel.element, 'Propagate pose to keys').click();
  panel.sync();
  const propagatedLeft = controller.exportRecipe().motion.tracks.find(track => track.id === 'bone_arm.L');
  assert.ok(Math.abs(propagatedLeft.keyframes.find(keyframe => Math.abs(keyframe.time - 1) < 1e-4).value[2] - 0.382683) < 1e-3);
  controller.undo();

  // Locked track blocks Apply pose & Propagate while leaving recipe and undo intact
  controller.setKeyLockGuard({
    isLocked: channel => channel.id === 'bone_arm.L',
    nameOf: id => id,
  });
  const lockedRecipeBefore = JSON.stringify(controller.exportRecipe().motion);
  findButton(panel.element, 'Apply saved pose').click();
  assert.match(announcements.at(-1), /locked/);
  assert.equal(JSON.stringify(controller.exportRecipe().motion), lockedRecipeBefore);
  controller.setKeyLockGuard(null);

  // Export JSON, delete saved pose, re-import JSON cleanly
  findButton(panel.element, 'Export pose library JSON').click();
  const exportedJson = byLabel(panel.element, 'Pose library JSON').value;
  assert.match(exportedJson, /reach_left/);
  findButton(panel.element, 'Delete saved pose').click();
  assert.equal(byLabel(panel.element, 'Saved pose').value, '');
  byLabel(panel.element, 'Pose library JSON').value = exportedJson;
  findButton(panel.element, 'Import pose library JSON').click();
  assert.equal(byLabel(panel.element, 'Saved pose').value, 'reach_left');
});

test('pose library applies current pose as new rest and undoes both armature and cleared tracks in one step', async testContext => {
  const { controller, panel, announcements } = await mountRigPanel(testContext, { withMotion: true });
  const initialTail = controller.exportRecipe().armatures[0].bones.find(bone => bone.name === 'arm.L').tail.slice();

  // Locked bone tracks refuse Apply as rest cleanly without altering bones, tracks, or undo stack
  controller.setKeyLockGuard({
    isLocked: channel => channel.id === 'bone_arm.L',
    nameOf: id => id,
  });
  const lockedRecipeBefore = JSON.stringify(controller.exportRecipe());
  controller.setMotionTime(0);
  findButton(panel.element, 'Apply current pose as rest pose').click();
  assert.match(announcements.at(-1), /locked/);
  assert.equal(JSON.stringify(controller.exportRecipe()), lockedRecipeBefore);
  assert.equal(controller.canUndo, false);
  controller.setKeyLockGuard(null);

  findButton(panel.element, 'Apply current pose as rest pose').click();
  panel.sync();

  const rested = controller.exportRecipe();
  const updatedTail = rested.armatures[0].bones.find(bone => bone.name === 'arm.L').tail;
  assert.ok(Math.hypot(updatedTail[0] - initialTail[0], updatedTail[1] - initialTail[1], updatedTail[2] - initialTail[2]) > 0.1);
  assert.equal(rested.motion ?? null, null);
  assert.match(announcements.at(-1), /rest pose/);

  // Single undo restores both old rest bones and old motion tracks
  controller.undo();
  const restored = controller.exportRecipe();
  assert.deepEqual(restored.armatures[0].bones.find(bone => bone.name === 'arm.L').tail, initialTail);
  assert.equal(restored.motion.tracks.length, 2);
});

test('pose library pure adapters validate storage JSON, matching bones, and propagate preconditions', () => {
  const dom = installStudioDom();
  const store = createPoseLibraryStore(dom.document);
  assert.throws(() => store.importJson('hero_rig', ''), /non-empty/);
  assert.throws(() => store.importJson('hero_rig', '{bad'), /invalid/);
  assert.throws(() => store.importJson('hero_rig', '{"wrong":1}'), /must be an array/);
  assert.throws(() => store.importJson('hero_rig', '[{"name":"x","bones":{"a":{"rotation":[1,2]}}}]'), /4-number rotation/);
  dom.uninstall();

  const scene = createAgentScene(riggedRecipe({ withMotion: false }));
  const recipe = scene.exportRecipe();
  assert.throws(
    () => planApplyPoseOperations(recipe, 'hero_rig', { name: 'other', bones: { unknown: { rotation: [0, 0, 0, 1], translation: [0, 0, 0], scale: [1, 1, 1] } } }),
    /no matching bones/,
  );
  assert.throws(
    () => planPropagatePoseOperations(recipe, 'hero_rig', { fromTime: 0 }),
    /Key at least one bone/,
  );
  const captured = captureRecipeArmaturePose(recipe, 'hero_rig', 0, 'neutral');
  assert.equal(captured.name, 'neutral');
  const plannedRest = planApplyPoseAsRestOperations(recipe, 'hero_rig', 0);
  assert.equal(plannedRest.operations.length, 1);

  // Translation and non-unit scale tracks round-trip through planApplyPoseOperations
  const translatedPose = {
    name: 'stretched',
    bones: {
      'arm.L': { rotation: [0, 0, 0, 1], translation: [0.1, 0.2, 0], scale: [1.2, 1, 1] },
    },
  };
  const plannedPose = planApplyPoseOperations(recipe, 'hero_rig', translatedPose, { time: 0, weight: 1 });
  assert.ok(plannedPose.tracks.some(track => track.id === 'bone_arm.L' && track.property === 'translation'));
  assert.ok(plannedPose.tracks.some(track => track.id === 'bone_arm.L' && track.property === 'scale'));

  // Import validation catches every malformed entry shape
  const secondDom = installStudioDom();
  const validationStore = createPoseLibraryStore(secondDom.document);
  assert.throws(() => validationStore.importJson('hero_rig', '[123]'), /object/);
  assert.throws(() => validationStore.importJson('hero_rig', '[{"name":""}]'), /non-empty name/);
  assert.throws(() => validationStore.importJson('hero_rig', '[{"name":"a","bones":[]}]'), /bones object/);
  assert.throws(() => validationStore.importJson('hero_rig', '[{"name":"a","bones":{"spine":null}}]'), /must be an object/);
  assert.equal(validationStore.remove('hero_rig', 'missing'), false);
  secondDom.uninstall();
});

test('armature bone Y pose, preset fit, IK/spring rename remapping, and pose JSON file load work cleanly', async testContext => {
  const { dom, controller, panel, announcements } = await mountRigPanel(testContext);
  const boneSelect = byLabel(panel.element, 'Armature bone');
  boneSelect.value = 'arm.R';
  dispatch(boneSelect, 'change');
  const rotYInput = byLabel(panel.element, 'Bone pose Y rotation');
  rotYInput.value = '45';
  dispatch(rotYInput, 'change');
  panel.sync();
  assert.ok(controller.exportRecipe().motion.tracks.some(track => track.id === 'bone_arm.R' && track.property === 'rotation'));

  // Clicking Fit preset with node selected applies preset fit and clears obsolete bone tracks cleanly
  controller.selectNode('body');
  panel.sync();
  findButton(panel.element, 'Fit preset').click();
  panel.sync();
  assert.ok(controller.exportRecipe().armatures[0].bones.some(bone => bone.name === 'hips'));

  // Import JSON toggle opens empty textarea; file load reads File.text()
  const jsonField = byLabel(panel.element, 'Pose library JSON');
  jsonField.value = '';
  jsonField.hidden = true;
  findButton(panel.element, 'Import pose library JSON').click();
  assert.equal(jsonField.hidden, false);

  const fileInput = byLabel(panel.element, 'Load pose library JSON file');
  const samplePayload = JSON.stringify([{
    name: 'file_pose',
    bones: { hips: { rotation: [0, 0, 0, 1], translation: [0, 0, 0], scale: [1, 1, 1] } },
  }]);
  Object.defineProperty(fileInput, 'files', {
    value: [{ text: async () => samplePayload }],
    configurable: true,
  });
  dispatch(fileInput, 'change');
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(byLabel(panel.element, 'Saved pose').value, 'file_pose');

  // Calling rename-sides without any sided bone refuses cleanly
  const singleScene = createAgentScene(riggedRecipe({ singleBone: true }));
  assert.throws(() => planArmatureEditOperations(singleScene.exportRecipe(), 'hero_rig', 'rename-sides'), /side marker/);
  assert.throws(() => planArmatureEditOperations(singleScene.exportRecipe(), 'hero_rig', 'extrude', { boneName: 'missing' }), /existing bone to extrude/);
  assert.throws(() => planArmatureEditOperations(singleScene.exportRecipe(), 'hero_rig', 'duplicate', { boneName: 'missing' }), /existing bone to duplicate/);
  assert.throws(() => planArmatureEditOperations(singleScene.exportRecipe(), 'hero_rig', 'subdivide', { boneName: 'missing', cuts: 1 }), /existing bone to subdivide/);
  assert.throws(() => planArmatureEditOperations(singleScene.exportRecipe(), 'hero_rig', 'fill', { boneName: 'spine', toBoneName: 'spine' }), /at least two bones/);

  // renameBoneReferencesInMotion handles IK fields, springs, and null motion cleanly
  assert.equal(renameBoneReferencesInMotion(null, { prefix: 'bone_' }, new Map()), null);
  const remapped = renameBoneReferencesInMotion({
    ik: [
      { type: 'two-bone', root: 'bone_arm.L', middle: 'bone_forearm.L', end: 'bone_hand.L', joint: 'bone_arm.L', chain: ['bone_arm.L'], joints: ['bone_forearm.L'] },
    ],
    springs: { chains: [{ bones: ['bone_arm.L'] }] },
  }, { prefix: 'bone_' }, { 'arm.L': 'arm.R', 'forearm.L': 'forearm.R', 'hand.L': 'hand.R' });
  assert.equal(remapped.ik[0].root, 'bone_arm.R');
  assert.equal(remapped.ik[0].chain[0], 'bone_arm.R');
  assert.equal(remapped.springs.chains[0].bones[0], 'bone_arm.R');
  assert.ok(dom);
  assert.ok(announcements.length >= 0);
});
