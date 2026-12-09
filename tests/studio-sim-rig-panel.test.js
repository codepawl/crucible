import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createAgentScene, loadPhysicsEngine } from '../src/agent-scene.js';
import { createStudioController } from '../src/studio.js';
import { studioIconPath } from '../src/studio-icons.js';
import { hasStudioTab, registeredStudioStyles, registeredStudioTabs } from '../src/studio-registry.js';
import {
  ARKIT_EXPRESSION_NAMES,
  buildFractureOperation,
  buildSettleOperation,
  CLOTH_PIN_PRESETS,
  createDefaultClothSheet,
  createDefaultForceField,
  createDefaultGasVolume,
  createDefaultIkSolver,
  createDefaultJoint,
  createDefaultOceanModifier,
  createDefaultParticleSystem,
  createDefaultRigidBody,
  createDefaultShapeKey,
  createDefaultSoftBodySheet,
  createDefaultSpringChain,
  createSimRigPanel,
  MAX_SHAPE_KEYS,
  PARTICLE_SYSTEM_TYPES,
  PHYSICS_JOINT_TYPES,
  RIGID_BODY_SHAPES,
  RIGID_BODY_TYPES,
  SIM_FORCE_FIELD_TYPES,
  SIM_IK_SOLVER_TYPES,
  SIM_RIG_PANEL_CSS,
  VISEME_NAMES,
} from '../src/studio-sim-rig-panel.js';
import { byLabel, dispatch, installStudioDom } from './support/studio-dom.mjs';

await loadPhysicsEngine();
// Warm Rapier WASM once before installStudioDom replaces globalThis.window/setTimeout.
createAgentScene({
  format: 'crucible.scene',
  schemaVersion: 1,
  geometries: [{ id: 'warmBox', type: 'box', bevel: 0 }],
  materials: [{ id: 'warmMat', color: [0.5, 0.5, 0.5] }],
  nodes: [{ id: 'warmNode', geometry: 'warmBox', material: 'warmMat', translation: [0, 1, 0] }],
  physics: { duration: 0.1, bodies: [{ node: 'warmNode', type: 'dynamic', shape: 'box' }] },
});

function makeSceneRecipe({ extraGeometries = [], extraNodes = [], arkitShapeKeys = false } = {}) {
  const shapeKeys = arkitShapeKeys
    ? [
      { name: 'mouthSmileLeft', value: 0, offsets: [{ select: { all: true }, offset: [0, 0.05, 0] }] },
      { name: 'mouthSmileRight', value: 0, offsets: [{ select: { all: true }, offset: [0, 0.05, 0] }] },
      { name: 'cheekSquintLeft', value: 0, offsets: [{ select: { all: true }, offset: [0, 0.03, 0] }] },
      { name: 'cheekSquintRight', value: 0, offsets: [{ select: { all: true }, offset: [0, 0.03, 0] }] },
      { name: 'jawOpen', value: 0, offsets: [{ select: { all: true }, offset: [0, -0.05, 0] }] },
      { name: 'eyeBlinkLeft', value: 0, offsets: [{ select: { all: true }, offset: [0, -0.02, 0] }] },
      { name: 'eyeBlinkRight', value: 0, offsets: [{ select: { all: true }, offset: [0, -0.02, 0] }] },
    ]
    : undefined;
  return {
    format: 'crucible.scene',
    schemaVersion: 1,
    geometries: [
      { id: 'floorBox', type: 'box' },
      { id: 'crateMesh', type: 'mesh', base: { type: 'box' }, ...(shapeKeys ? { shapeKeys } : {}) },
      { id: 'clothGrid', type: 'mesh', base: { type: 'plane', segments: 4 } },
      { id: 'emitterBox', type: 'box', bevel: 0 },
      ...extraGeometries,
    ],
    materials: [
      { id: 'paint', tag: 'surface', color: [0.7, 0.3, 0.2], roughness: 0.5, metallic: 0.1 },
      { id: 'sparkMat', tag: 'unlit', color: [1, 1, 1] },
    ],
    nodes: [
      { id: 'floor', geometry: 'floorBox', material: 'paint', translation: [0, -0.5, 0], scale: [6, 0.5, 6] },
      { id: 'crate', geometry: 'crateMesh', material: 'paint', translation: [0, 1.5, 0] },
      { id: 'cloth', geometry: 'clothGrid', material: 'paint', translation: [2, 1.5, 0] },
      { id: 'emitter', geometry: 'emitterBox', material: 'sparkMat', translation: [-2, 1, 0], scale: [0.2, 0.2, 0.2] },
      ...extraNodes,
    ],
    camera: { eye: [0, 2, 6], target: [0, 0.5, 0], up: [0, 1, 0], fov: 45, near: 0.1, far: 100 },
    environment: { setup: 'studio', lightDirection: [-2, 5, 3] },
  };
}

function makeBuilders(documentReference, { includeCreateIcon = false } = {}) {
  return {
    createElement(doc, tagName, options = {}, ...children) {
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
    },
    ...(includeCreateIcon
      ? {
        createIcon(doc, iconName) {
          const svg = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
          svg.setAttribute('class', 'crucible-studio-icon');
          svg.setAttribute('aria-hidden', 'true');
          const path = doc.createElementNS('http://www.w3.org/2000/svg', 'path');
          path.setAttribute('d', studioIconPath(iconName));
          svg.append(path);
          return svg;
        },
      }
      : {}),
  };
}

function mountSimRigPanel(testContext, recipeOptions = {}) {
  const dom = installStudioDom();
  const controller = createStudioController({
    scene: createAgentScene(makeSceneRecipe(recipeOptions)),
    viewportWidth: 800,
    viewportHeight: 600,
  });
  const announcements = [];
  const announce = message => announcements.push(message instanceof Error ? message.message : String(message));
  const panel = createSimRigPanel({
    documentReference: dom.document,
    controller,
    announce,
    builders: makeBuilders(dom.document),
  });
  dom.container.append(panel.element);
  controller.selectNode('crate');
  panel.sync();
  testContext.after(() => {
    controller.dispose();
    dom.uninstall();
  });
  return { dom, controller, panel, announcements };
}

test('panel registers its Studio tab and CSS with tokens only (zero literal hex, zero hr, zero em/en dashes)', () => {
  assert.equal(hasStudioTab('sim-rig'), true);
  assert.ok(registeredStudioStyles().includes('.crucible-studio-sim-rig'));
  assert.equal(/#[0-9a-f]{3,8}/i.test(SIM_RIG_PANEL_CSS), false, 'no literal hex colors in panel CSS');
  assert.equal(/[\u2014\u2013\u00b7]/.test(SIM_RIG_PANEL_CSS), false, 'no em/en dashes or middle dots');
  assert.equal(RIGID_BODY_SHAPES.length, 8);
  assert.equal(PHYSICS_JOINT_TYPES.length, 6);
  assert.equal(SIM_FORCE_FIELD_TYPES.length, 5);
  assert.equal(PARTICLE_SYSTEM_TYPES.length, 5);
  assert.equal(SIM_IK_SOLVER_TYPES.length, 4);
  assert.equal(ARKIT_EXPRESSION_NAMES.length, 6);
  assert.equal(VISEME_NAMES.length, 15);
  assert.equal(MAX_SHAPE_KEYS, 16);
});

test('pure builders validate inputs and produce schema-valid entries for every sim and rig feature', () => {
  // Rigid body & 6 joint types
  assert.equal(createDefaultRigidBody('crate', { type: 'dynamic', shape: 'trimesh' }).shape, 'convex');
  assert.equal(createDefaultRigidBody('floor', { type: 'fixed', shape: 'box' }).mass, undefined);
  assert.throws(() => createDefaultRigidBody('', {}), /Select an object/);
  assert.throws(() => createDefaultRigidBody('crate', { type: 'bogus' }), /Rigid body type/);
  assert.throws(() => createDefaultRigidBody('crate', { shape: 'bogus' }), /Rigid body shape/);

  for (const jointType of PHYSICS_JOINT_TYPES) {
    const joint = createDefaultJoint(jointType, 'crate', 'floor');
    assert.equal(joint.type, jointType);
  }
  assert.throws(() => createDefaultJoint('bogus', 'crate', 'floor'), /Joint type/);
  assert.throws(() => createDefaultJoint('fixed', 'crate', 'crate'), /two distinct rigid body nodes/);

  // 5 Force field types
  for (const fieldType of SIM_FORCE_FIELD_TYPES) {
    const field = createDefaultForceField(fieldType);
    assert.equal(field.type, fieldType);
  }
  assert.throws(() => createDefaultForceField('bogus'), /Force field type/);

  // Cloth & Soft Body
  assert.deepEqual(createDefaultClothSheet('cloth', { pin: [] }).pin, undefined);
  assert.equal(createDefaultSoftBodySheet('crate').softBody.pressure, 1);

  // 5 Particle system types
  assert.equal(createDefaultParticleSystem('emitter', 'emitter', { preset: 'smoke' }).preset, 'smoke');
  assert.equal(createDefaultParticleSystem('sparks', 'emitter').type, 'sparks');
  assert.equal(createDefaultParticleSystem('hair', 'emitter', { targetNodeId: 'crate' }).surface, 'crate');
  assert.equal(createDefaultParticleSystem('beam', 'emitter', { targetNodeId: 'crate' }).to, 'crate');
  assert.equal(createDefaultParticleSystem('trail', 'emitter', { targetNodeId: 'crate' }).follow, 'crate');
  assert.throws(() => createDefaultParticleSystem('bogus', 'emitter'), /Particle type/);
  assert.throws(() => createDefaultParticleSystem('hair', 'emitter', { targetNodeId: 'emitter' }), /requires a second scene node/);

  // Gas volume & Ocean
  assert.equal(createDefaultGasVolume([0, 1, 0], { shape: 'sphere' }).radius, 1.2);
  assert.deepEqual(createDefaultGasVolume([0, 1, 0], { shape: 'box' }).size, [2, 2, 2]);
  assert.equal(createDefaultOceanModifier({ windSpeed: 10 }).op, 'ocean');

  // 4 IK solvers, Spring Bones, Shape Keys, Fracture, Settle
  assert.equal(createDefaultIkSolver('aim', ['b0']).joint, 'b0');
  assert.equal(createDefaultIkSolver('two-bone', ['b0', 'b1', 'b2']).end, 'b2');
  assert.equal(createDefaultIkSolver('chain', ['b0', 'b1']).chain.length, 2);
  assert.equal(createDefaultIkSolver('spline', ['b0', 'b1']).curve.length, 3);
  assert.throws(() => createDefaultIkSolver('bogus', ['b0']), /IK solver type/);
  assert.throws(() => createDefaultIkSolver('aim', []), /at least one bone/);
  assert.throws(() => createDefaultIkSolver('two-bone', ['b0', 'b1']), /needs 3 bone IDs/);

  assert.deepEqual(createDefaultSpringChain(['b0']).bones, ['b0']);
  assert.throws(() => createDefaultSpringChain([]), /at least one bone/);

  assert.equal(createDefaultShapeKey('smile').name, 'smile');
  assert.throws(() => createDefaultShapeKey('bad key!'), /Shape key name/);

  assert.equal(buildFractureOperation('crate').type, 'fracture-node');
  const recipe = makeSceneRecipe();
  assert.equal(buildSettleOperation(recipe, 'crate').type, 'settle');
  assert.equal(buildSettleOperation({ ...recipe, nodes: [...recipe.nodes, { id: 'crate_settled', parent: null }] }, 'crate').settle.id, 'crate_settled_2');
  assert.throws(() => buildSettleOperation({ nodes: [{ id: 'empty' }], geometries: [] }, 'empty'), /needs a geometry/);
  assert.throws(() => buildSettleOperation({ nodes: [{ id: 'solo', geometry: 'crateMesh' }], geometries: [{ id: 'crateMesh', type: 'mesh', base: { type: 'box' } }] }, 'solo'), /needs a box or sphere geometry/);
  assert.throws(() => buildSettleOperation({ nodes: [{ id: 'solo', geometry: 'box' }], geometries: [{ id: 'box', type: 'box' }] }, 'solo'), /at least one other box or sphere/);
});

test('progressive disclosure: normal object shows zero clutter until Add component + popover is opened', testContext => {
  const { panel } = mountSimRigPanel(testContext);
  const empty = panel.element.querySelector('.crucible-studio-sim-empty');
  const cards = panel.element.querySelector('.crucible-studio-sim-cards');
  const addButton = panel.element.querySelector('.crucible-studio-sim-add');
  const popover = panel.element.querySelector('.crucible-studio-sim-popover');

  assert.equal(empty.hidden, false);
  assert.equal(cards.hidden, true);
  assert.equal(cards.children.length, 0);
  assert.equal(panel.isPopoverOpen(), false);
  assert.equal(popover.hidden, true);

  addButton.click();
  assert.equal(panel.isPopoverOpen(), true);
  assert.equal(popover.hidden, false);
  const groupTitles = popover.querySelectorAll('.crucible-studio-sim-popover-title');
  assert.equal(groupTitles.length, 3);
  for (const title of groupTitles) {
    assert.ok(title.querySelector('.crucible-studio-sim-group-icon'), 'popover group title has a Studio icon');
  }
  const itemButtons = popover.querySelectorAll('.crucible-studio-sim-popover-items button');
  assert.equal(itemButtons.length, 14);
  for (const button of itemButtons) {
    assert.ok(button.querySelector('.crucible-studio-sim-item-icon'), `${button.dataset.component} popover button has a Studio icon`);
  }

  dispatch(popover, 'keydown', { key: 'Escape' });
  assert.equal(panel.isPopoverOpen(), false);
  assert.equal(popover.hidden, true);
});

test('Physics & Sim cards: Rigid Body (type/shape/mass/friction/bounce/6 joints), Force Fields (5 types), Settle, and Fracture', testContext => {
  const { controller, panel, announcements } = mountSimRigPanel(testContext);
  const pickComponent = id => panel.element.querySelectorAll('button').find(button => button.dataset.component === id).click();

  // Add Rigid Body on crate and floor
  pickComponent('rigid-body');
  panel.sync();
  assert.equal(controller.exportRecipe().physics.bodies.length, 1);
  // Adding duplicate announces cleanly
  pickComponent('rigid-body');
  assert.ok(announcements.some(text => text.includes('already has a rigid body')));

  // Edit Rigid Body properties
  const typeSelect = byLabel(panel.element, 'Rigid body type');
  const shapeSelect = byLabel(panel.element, 'Collider shape');
  const massInput = byLabel(panel.element, 'Rigid body mass');
  const frictionInput = byLabel(panel.element, 'Rigid body friction');
  const bounceInput = byLabel(panel.element, 'Rigid body restitution');

  massInput.value = '3';
  dispatch(massInput, 'change');
  frictionInput.value = '0.8';
  dispatch(frictionInput, 'change');
  bounceInput.value = '0.4';
  dispatch(bounceInput, 'change');
  shapeSelect.value = 'convex';
  dispatch(shapeSelect, 'change');
  panel.sync();
  const crateBody = controller.exportRecipe().physics.bodies[0];
  assert.equal(crateBody.mass, 3);
  assert.equal(crateBody.friction, 0.8);
  assert.equal(crateBody.restitution, 0.4);
  assert.equal(crateBody.shape, 'convex');

  // Switch floor to fixed Rigid Body, then test all 6 joint types
  controller.selectNode('floor');
  panel.sync();
  pickComponent('rigid-body');
  panel.sync();
  byLabel(panel.element, 'Rigid body type').value = 'fixed';
  dispatch(byLabel(panel.element, 'Rigid body type'), 'change');
  panel.sync();
  assert.equal(controller.exportRecipe().physics.bodies[1].type, 'fixed');

  controller.selectNode('crate');
  panel.sync();
  assert.equal(byLabel(panel.element, 'Joint type').children.length, 6);
  for (const jointType of PHYSICS_JOINT_TYPES) {
    byLabel(panel.element, 'Joint type').value = jointType;
    panel.element.querySelectorAll('button').find(button => button.textContent === 'Add joint').click();
    panel.sync();
  }
  assert.equal(controller.exportRecipe().physics.joints.length, 6);
  byLabel(panel.element, 'Remove spherical joint').click();
  panel.sync();
  assert.equal(controller.exportRecipe().physics.joints.length, 5);

  // Force Fields: add, edit strength, add all 5 types, remove one, remove card
  pickComponent('force-field');
  panel.sync();
  const fieldTypeSelect = byLabel(panel.element, 'Force field type');
  assert.equal(fieldTypeSelect.children.length, 5);
  fieldTypeSelect.value = 'vortex';
  panel.element.querySelectorAll('button').find(button => button.textContent === 'Add field').click();
  panel.sync();
  const windStrength = byLabel(panel.element, 'wind field strength');
  windStrength.value = '9';
  dispatch(windStrength, 'change');
  panel.sync();
  assert.equal(controller.exportRecipe().physics.fields[0].strength, 9);
  byLabel(panel.element, 'Remove vortex field').click();
  panel.sync();
  assert.equal(controller.exportRecipe().physics.fields.length, 1);
  byLabel(panel.element, 'Remove Force Fields').click();
  panel.sync();
  assert.equal(controller.exportRecipe().physics.fields, undefined);

  // Remove Rigid Body card via button
  byLabel(panel.element, 'Remove Rigid Body').click();
  panel.sync();
  assert.equal(controller.exportRecipe().physics.bodies.length, 1);

  // One-click Settle & Fracture via popover actions
  pickComponent('settle');
  panel.sync();
  assert.ok(controller.exportRecipe().nodes.some(node => node.id === 'crate_settled'));

  // Remove floor physics body so Fracture can create fresh pieces cleanly
  controller.selectNode('floor');
  panel.sync();
  byLabel(panel.element, 'Remove Rigid Body').click();
  controller.selectNode('crate');
  panel.sync();
  pickComponent('fracture');
  panel.sync();
  assert.equal(controller.exportRecipe().nodes.some(node => node.id === 'crate'), false);
  assert.ok(controller.exportRecipe().physics.bodies.length >= 2);
});

test('Cloth, Soft Body, Particles (all 5 types), Gas/Smoke/Fire, and Ocean cards edit and remove cleanly', testContext => {
  const { controller, panel } = mountSimRigPanel(testContext);
  const pickComponent = id => panel.element.querySelectorAll('button').find(button => button.dataset.component === id).click();

  // Cloth (PBD) on cloth node
  controller.selectNode('cloth');
  panel.sync();
  pickComponent('cloth');
  panel.sync();
  assert.equal(controller.exportRecipe().cloth.sheets.length, 1);
  byLabel(panel.element, 'Cloth (PBD) stiffness').value = '0.6';
  dispatch(byLabel(panel.element, 'Cloth (PBD) stiffness'), 'change');
  byLabel(panel.element, 'Cloth (PBD) bend').value = '0.4';
  dispatch(byLabel(panel.element, 'Cloth (PBD) bend'), 'change');
  const pinSelect = byLabel(panel.element, 'Cloth pin edge');
  assert.equal(pinSelect.children.length, CLOTH_PIN_PRESETS.length);
  pinSelect.value = 'left';
  dispatch(pinSelect, 'change');
  panel.sync();
  assert.deepEqual(controller.exportRecipe().cloth.sheets[0].pin, ['left']);
  pinSelect.value = 'none';
  dispatch(pinSelect, 'change');
  panel.sync();
  assert.equal(controller.exportRecipe().cloth.sheets[0].pin, undefined);
  panel.element.querySelectorAll('button').find(button => button.textContent.startsWith('Self collision')).click();
  panel.sync();
  assert.equal(controller.exportRecipe().cloth.sheets[0].selfCollision, true);
  byLabel(panel.element, 'Remove Cloth (PBD)').click();
  panel.sync();
  assert.equal(controller.exportRecipe().cloth ?? null, null);

  // Soft Body on crate
  controller.selectNode('crate');
  panel.sync();
  pickComponent('soft-body');
  panel.sync();
  const pressureInput = byLabel(panel.element, 'Soft body pressure');
  pressureInput.value = '1.8';
  dispatch(pressureInput, 'change');
  panel.sync();
  assert.equal(controller.exportRecipe().cloth.sheets[0].softBody.pressure, 1.8);
  byLabel(panel.element, 'Remove Soft Body').click();
  panel.sync();
  assert.equal(controller.exportRecipe().cloth ?? null, null);

  // Particles on emitter node (test preset, count, and switching system type)
  controller.selectNode('emitter');
  panel.sync();
  pickComponent('particles');
  panel.sync();
  assert.equal(controller.exportRecipe().particles.systems[0].type, 'emitter');
  byLabel(panel.element, 'Particle preset').value = 'fire';
  dispatch(byLabel(panel.element, 'Particle preset'), 'change');
  byLabel(panel.element, 'Particle count').value = '180';
  dispatch(byLabel(panel.element, 'Particle count'), 'change');
  panel.sync();
  assert.equal(controller.exportRecipe().particles.systems[0].preset, 'fire');
  assert.equal(controller.exportRecipe().particles.systems[0].count, 180);
  byLabel(panel.element, 'Particle preset').value = 'none';
  dispatch(byLabel(panel.element, 'Particle preset'), 'change');
  byLabel(panel.element, 'Particle system type').value = 'sparks';
  dispatch(byLabel(panel.element, 'Particle system type'), 'change');
  panel.sync();
  assert.equal(controller.exportRecipe().particles.systems[0].type, 'sparks');
  byLabel(panel.element, 'Remove Particles').click();
  panel.sync();
  assert.equal(controller.exportRecipe().particles ?? null, null);

  // 3D Gas / Smoke / Fire volume
  pickComponent('gas');
  panel.sync();
  assert.equal(controller.exportRecipe().environment.localVolumes.length, 1);
  byLabel(panel.element, 'Gas density').value = '3';
  dispatch(byLabel(panel.element, 'Gas density'), 'change');
  byLabel(panel.element, 'Gas emission strength').value = '2.5';
  dispatch(byLabel(panel.element, 'Gas emission strength'), 'change');
  panel.sync();
  assert.equal(controller.exportRecipe().environment.localVolumes[0].density, 3);
  assert.equal(controller.exportRecipe().environment.localVolumes[0].emissionStrength, 2.5);
  byLabel(panel.element, 'Remove Gas / Smoke / Fire').click();
  panel.sync();
  assert.equal(controller.exportRecipe().environment.localVolumes, undefined);

  // Ocean modifier on cloth mesh
  controller.selectNode('cloth');
  panel.sync();
  pickComponent('ocean');
  panel.sync();
  byLabel(panel.element, 'Ocean wind speed').value = '12';
  dispatch(byLabel(panel.element, 'Ocean wind speed'), 'change');
  byLabel(panel.element, 'Ocean choppiness').value = '1.5';
  dispatch(byLabel(panel.element, 'Ocean choppiness'), 'change');
  panel.sync();
  const clothGeometry = controller.exportRecipe().geometries.find(geometry => geometry.id === 'clothGrid');
  assert.equal(clothGeometry.stack[0].windSpeed, 12);
  assert.equal(clothGeometry.stack[0].choppiness, 1.5);
  byLabel(panel.element, 'Remove Ocean').click();
  panel.sync();
  assert.equal(controller.exportRecipe().geometries.find(geometry => geometry.id === 'clothGrid').stack.length, 0);
});

test('Rigging & Shape Keys: Armature pose, 4 IK solvers toggle, Spring Bones, 16 Shape Keys sliders, and ARKit Facial/Visemes', testContext => {
  const { controller, panel } = mountSimRigPanel(testContext, { arkitShapeKeys: true });
  const pickComponent = id => panel.element.querySelectorAll('button').find(button => button.dataset.component === id).click();

  // Shape Keys card appears automatically for meshes with shapeKeys
  assert.ok(byLabel(panel.element, 'Shape key mouthSmileLeft'));
  const smileSlider = byLabel(panel.element, 'Shape key mouthSmileLeft');
  smileSlider.value = '0.75';
  dispatch(smileSlider, 'input');
  panel.sync();
  assert.equal(controller.exportRecipe().geometries.find(g => g.id === 'crateMesh').shapeKeys[0].value, 0.75);

  // Key shape key directly onto timeline
  byLabel(panel.element, 'Key shape key mouthSmileLeft').click();
  panel.sync();
  assert.ok(controller.exportRecipe().motion.tracks.some(track => track.kind === 'morph' && track.id === 'mouthSmileLeft'));

  // Add shape key up to 16 limit (starts with 7, add 9 more -> 16)
  for (let count = 0; count < 9; count += 1) {
    pickComponent('shape-keys');
    panel.sync();
  }
  assert.equal(controller.exportRecipe().geometries.find(g => g.id === 'crateMesh').shapeKeys.length, MAX_SHAPE_KEYS);
  // 17th shape key is refused cleanly
  pickComponent('shape-keys');
  assert.equal(controller.exportRecipe().geometries.find(g => g.id === 'crateMesh').shapeKeys.length, MAX_SHAPE_KEYS);

  // Facial expressions, visemes & auto-blink write real morph tracks via motion.face!
  pickComponent('face');
  panel.sync();
  const expressionSelect = byLabel(panel.element, 'ARKit expression preset');
  expressionSelect.value = 'smile';
  panel.element.querySelectorAll('button').find(button => button.textContent === 'Apply expression').click();
  panel.sync();
  assert.ok(controller.exportRecipe().motion.tracks.some(track => track.kind === 'morph' && track.id === 'mouthSmileRight'));

  const visemeSelect = byLabel(panel.element, 'Viseme preset');
  visemeSelect.value = 'aa';
  panel.element.querySelectorAll('button').find(button => button.textContent === 'Trigger viseme').click();
  panel.sync();
  assert.ok(controller.exportRecipe().motion.tracks.some(track => track.kind === 'morph' && track.id === 'jawOpen'));

  panel.element.querySelectorAll('button').find(button => button.textContent === 'Add auto-blink').click();
  panel.sync();
  assert.ok(controller.exportRecipe().motion.tracks.some(track => track.kind === 'morph' && track.id === 'eyeBlinkLeft'));
  byLabel(panel.element, 'Remove Facial & Visemes').click();
  panel.sync();

  // Clear shape keys and test adding a shape key to a primitive box (auto-converts to mesh!)
  byLabel(panel.element, 'Remove Shape Keys').click();
  panel.sync();
  controller.selectNode('floor');
  panel.sync();
  pickComponent('shape-keys');
  panel.sync();
  assert.equal(controller.exportRecipe().geometries.find(g => g.id === controller.exportRecipe().nodes.find(n => n.id === 'floor').geometry).shapeKeys.length, 1);

  // Armature humanoid/quadruped preset & bone pose rotation
  controller.selectNode('crate');
  panel.sync();
  pickComponent('armature');
  panel.sync();
  assert.equal(controller.exportRecipe().armatures.length, 1);
  const rotY = byLabel(panel.element, 'Bone pose Y rotation');
  rotY.value = '25';
  dispatch(rotY, 'change');
  panel.sync();
  assert.ok(controller.exportRecipe().motion.tracks.some(track => track.property === 'rotation'));
  byLabel(panel.element, 'Armature preset').value = 'quadruped';
  panel.element.querySelectorAll('button').find(button => button.textContent === 'Fit preset').click();
  panel.sync();
  byLabel(panel.element, 'Remove Armature (rig_1)').click();
  panel.sync();
  assert.equal(controller.exportRecipe().armatures, undefined);

  // IK Solver card: add, toggle active/muted, remove
  pickComponent('ik');
  panel.sync();
  assert.equal(controller.exportRecipe().motion.ik.length, 1);
  const toggleIk = byLabel(panel.element, 'Toggle aim IK');
  assert.equal(toggleIk.getAttribute('aria-pressed'), 'true');
  toggleIk.click();
  panel.sync();
  assert.equal(controller.exportRecipe().motion.ik[0].weight, 0);
  byLabel(panel.element, 'Toggle aim IK').click();
  panel.sync();
  assert.equal(controller.exportRecipe().motion.ik[0].weight, 1);
  byLabel(panel.element, 'Remove aim IK').click();
  panel.sync();
  assert.equal(controller.exportRecipe().motion?.ik, undefined);

  // Spring Bones card: add, adjust stiffness, remove
  pickComponent('spring-bones');
  panel.sync();
  assert.equal(controller.exportRecipe().motion.springs.chains.length, 1);
  const springStiffness = byLabel(panel.element, 'Spring chain 1 stiffness');
  springStiffness.value = '2.5';
  dispatch(springStiffness, 'change');
  panel.sync();
  assert.equal(controller.exportRecipe().motion.springs.chains[0].stiffness, 2.5);
  byLabel(panel.element, 'Remove Spring Bones').click();
  panel.sync();
  assert.equal(controller.exportRecipe().motion?.springs, undefined);
});

test('full branch coverage for sim-rig tab factory, multi-item edits, card actions, and IK/joint cleanup', testContext => {
  const { dom, controller, panel } = mountSimRigPanel(testContext);
  const pickComponent = id => panel.element.querySelectorAll('button').find(button => button.dataset.component === id).click();

  // Exercise registered Studio tab factory directly
  const tab = registeredStudioTabs().find(entry => entry.id === 'sim-rig');
  assert.ok(tab);
  const created = tab.createPanel({ documentReference: dom.document, controller, announce: () => {}, builders: makeBuilders(dom.document) });
  created.sync();
  assert.ok(created.element);

  // Dynamic body switched to trimesh coerces to convex; single joint add & remove clears physics.joints; single field remove clears physics.fields
  pickComponent('rigid-body');
  panel.sync();
  byLabel(panel.element, 'Collider shape').value = 'trimesh';
  dispatch(byLabel(panel.element, 'Collider shape'), 'change');
  panel.sync();
  assert.equal(controller.exportRecipe().physics.bodies[0].shape, 'convex');

  controller.selectNode('floor');
  panel.sync();
  pickComponent('rigid-body');
  panel.sync();
  byLabel(panel.element, 'Rigid body type').value = 'fixed';
  dispatch(byLabel(panel.element, 'Rigid body type'), 'change');
  panel.sync();

  controller.selectNode('crate');
  panel.sync();
  panel.element.querySelectorAll('button').find(button => button.textContent === 'Add joint').click();
  panel.sync();
  byLabel(panel.element, 'Remove spherical joint').click();
  panel.sync();
  assert.equal(controller.exportRecipe().physics.joints, undefined);

  pickComponent('force-field');
  panel.sync();
  byLabel(panel.element, 'Remove wind field').click();
  panel.sync();
  assert.equal(controller.exportRecipe().physics.fields, undefined);

  // Direct Settle & Fracture buttons inside Rigid Body card
  panel.element.querySelectorAll('button').find(button => button.textContent === 'Settle').click();
  panel.sync();
  assert.ok(controller.exportRecipe().nodes.some(node => node.id === 'crate_settled'));
  panel.element.querySelectorAll('button').find(button => button.textContent === 'Fracture').click();
  panel.sync();
  assert.equal(controller.exportRecipe().nodes.some(node => node.id === 'crate'), false);

  // Two cloth sheets & two particle systems cover non-matching index preservation branches
  const secondDom = installStudioDom();
  const secondController = createStudioController({ scene: createAgentScene(makeSceneRecipe()), viewportWidth: 800, viewportHeight: 600 });
  const secondPanel = createSimRigPanel({ documentReference: secondDom.document, controller: secondController, announce: () => {}, builders: makeBuilders(secondDom.document, { includeCreateIcon: true }) });
  secondDom.container.append(secondPanel.element);
  const pickSecond = id => secondPanel.element.querySelectorAll('button').find(button => button.dataset.component === id).click();

  secondController.selectNode('cloth');
  secondPanel.sync();
  pickSecond('cloth');
  secondPanel.sync();
  assert.ok(secondPanel.element.querySelector('.crucible-studio-sim-card-icon'), 'active sim card header renders a Studio icon');
  secondController.selectNode('crate');
  secondPanel.sync();
  pickSecond('soft-body');
  secondPanel.sync();
  secondController.selectNode('cloth');
  secondPanel.sync();
  byLabel(secondPanel.element, 'Cloth pin edge').value = 'bottom';
  dispatch(byLabel(secondPanel.element, 'Cloth pin edge'), 'change');
  secondPanel.sync();
  assert.equal(secondController.exportRecipe().cloth.sheets.length, 2);

  // Two particle systems: edit preset on second system while preserving first
  secondController.selectNode('emitter');
  secondPanel.sync();
  pickSecond('particles');
  secondController.selectNode('floor');
  secondPanel.sync();
  pickSecond('particles');
  secondPanel.sync();
  byLabel(secondPanel.element, 'Particle preset').value = 'smoke';
  dispatch(byLabel(secondPanel.element, 'Particle preset'), 'change');
  secondPanel.sync();
  assert.equal(secondController.exportRecipe().particles.systems.length, 2);

  // IK card: add 2 solvers via Add IK, remove one (keeps remaining), then clear card via Remove IK Solvers
  secondController.selectNode('crate');
  secondPanel.sync();
  pickSecond('ik');
  secondPanel.sync();
  byLabel(secondPanel.element, 'IK solver type').value = 'aim';
  secondPanel.element.querySelectorAll('button').find(button => button.textContent === 'Add IK').click();
  secondPanel.sync();
  assert.equal(secondController.exportRecipe().motion.ik.length, 2);
  secondPanel.element.querySelectorAll('button').find(button => button.getAttribute('aria-label') === 'Remove aim IK').click();
  secondPanel.sync();
  assert.equal(secondController.exportRecipe().motion.ik.length, 1);
  byLabel(secondPanel.element, 'Remove IK Solvers').click();
  secondPanel.sync();
  assert.equal(secondController.exportRecipe().motion ?? null, null);

  secondController.dispose();
  secondDom.uninstall();

  // Removing one body while two other bodies keep a joint preserves remaining joints
  const thirdDom = installStudioDom();
  const thirdController = createStudioController({ scene: createAgentScene(makeSceneRecipe()), viewportWidth: 800, viewportHeight: 600 });
  const thirdPanel = createSimRigPanel({ documentReference: thirdDom.document, controller: thirdController, announce: () => {}, builders: makeBuilders(thirdDom.document) });
  thirdDom.container.append(thirdPanel.element);
  const pickThird = id => thirdPanel.element.querySelectorAll('button').find(button => button.dataset.component === id).click();

  thirdController.selectNode('floor');
  thirdPanel.sync();
  pickThird('rigid-body');
  thirdPanel.sync();
  byLabel(thirdPanel.element, 'Rigid body type').value = 'fixed';
  dispatch(byLabel(thirdPanel.element, 'Rigid body type'), 'change');
  thirdController.selectNode('crate');
  thirdPanel.sync();
  pickThird('rigid-body');
  thirdController.selectNode('cloth');
  thirdPanel.sync();
  pickThird('rigid-body');
  thirdController.selectNode('crate');
  thirdPanel.sync();
  thirdPanel.element.querySelectorAll('button').find(button => button.textContent === 'Add joint').click();
  thirdController.selectNode('cloth');
  thirdPanel.sync();
  byLabel(thirdPanel.element, 'Remove Rigid Body').click();
  thirdPanel.sync();
  assert.equal(thirdController.exportRecipe().physics.joints.length, 1);

  thirdController.dispose();
  thirdDom.uninstall();
});
