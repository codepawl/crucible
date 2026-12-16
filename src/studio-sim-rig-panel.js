// Progressive-disclosure Simulation, Physics, Cloth, Particles, Rigging & Shape Keys inspector panel for Crucible Studio.
// Normal objects show only a quiet empty state and a single "Add component +" popover; component cards appear only when
// added or already present in the recipe. Every edit commits through controller operations as one undo step.
import { PHYSICS_BODY_SHAPES } from './agent-scene-capabilities.js';
import { FORCE_FIELD_TYPES } from './force-fields.js';
import { IK_SOLVER_TYPE_NAMES } from './motion-ik-solver-types.js';
import { RIG_PRESETS } from './rig-presets.js';
import { eulerDegreesToQuaternion, quaternionToEulerDegrees } from './studio-controller.js';
import { studioIconPath } from './studio-icons.js';
import { planOwnMesh } from './studio-own-mesh.js';
import { everyPropertyWorkspace } from './studio-property-tabs.js';
import { hasStudioTab, registerStudioTab } from './studio-registry.js';
import './studio-armature-pose-styles.js';
import { SIM_RIG_PANEL_CSS } from './studio-sim-rig-styles.js';

export const MAX_SHAPE_KEYS = 16;
export { SIM_RIG_PANEL_CSS };
export const RIGID_BODY_TYPES = Object.freeze(['dynamic', 'fixed', 'kinematic']);
export const RIGID_BODY_SHAPES = PHYSICS_BODY_SHAPES;
export const PHYSICS_JOINT_TYPES = Object.freeze(['spherical', 'revolute', 'prismatic', 'fixed', 'spring', 'generic']);
export const SIM_FORCE_FIELD_TYPES = FORCE_FIELD_TYPES;
export const CLOTH_PIN_PRESETS = Object.freeze(['top', 'bottom', 'left', 'right', 'none']);
export const CLOTH_BEND_MODELS = Object.freeze(['distance', 'dihedral']);
export const PARTICLE_SYSTEM_TYPES = Object.freeze(['emitter', 'hair', 'sparks', 'beam', 'trail']);
export const PARTICLE_EMITTER_SHAPES = Object.freeze(['point', 'box', 'sphere', 'disc', 'mesh']);
export const PARTICLE_EMITTER_PRESETS = Object.freeze(['none', 'smoke', 'fire', 'sparkles']);
export const SIM_IK_SOLVER_TYPES = IK_SOLVER_TYPE_NAMES;
export const SIM_RIG_PRESETS = RIG_PRESETS;
export const ARKIT_EXPRESSION_NAMES = Object.freeze(['neutral', 'smile', 'frown', 'sad', 'angry', 'surprised']);
export const VISEME_NAMES = Object.freeze(['sil', 'PP', 'FF', 'TH', 'DD', 'kk', 'CH', 'SS', 'nn', 'RR', 'aa', 'E', 'I', 'O', 'U']);

export const SIM_RIG_COMPONENT_GROUPS = Object.freeze([
  Object.freeze({
    title: 'Physics & Sim',
    icon: 'sphere',
    items: Object.freeze([
      Object.freeze({ id: 'rigid-body', label: 'Rigid Body', icon: 'box' }),
      Object.freeze({ id: 'force-field', label: 'Force Field', icon: 'speed' }),
      Object.freeze({ id: 'cloth', label: 'Cloth (PBD)', icon: 'plane' }),
      Object.freeze({ id: 'soft-body', label: 'Soft Body', icon: 'sphere' }),
      Object.freeze({ id: 'particles', label: 'Particles', icon: 'sparkle' }),
      Object.freeze({ id: 'gas', label: 'Gas / Smoke / Fire', icon: 'fog' }),
      Object.freeze({ id: 'ocean', label: 'Ocean', icon: 'modifierOcean' }),
    ]),
  }),
  Object.freeze({
    title: 'Physics Actions',
    icon: 'play',
    items: Object.freeze([
      Object.freeze({ id: 'settle', label: 'Settle Props', icon: 'play' }),
      Object.freeze({ id: 'fracture', label: 'Fracture Object', icon: 'modifiers' }),
    ]),
  }),
  Object.freeze({
    title: 'Rigging & Shape Keys',
    icon: 'handle',
    items: Object.freeze([
      Object.freeze({ id: 'armature', label: 'Armature & Bones', icon: 'node' }),
      Object.freeze({ id: 'ik', label: 'IK Solver', icon: 'handle' }),
      Object.freeze({ id: 'spring-bones', label: 'Spring Bones', icon: 'link' }),
      Object.freeze({ id: 'shape-keys', label: 'Shape Keys', icon: 'keyframe' }),
      Object.freeze({ id: 'face', label: 'Facial & Visemes', icon: 'account' }),
    ]),
  }),
]);

function requireNodeId(nodeId, actionName) {
  if (typeof nodeId !== 'string' || !nodeId.trim()) {
    throw new RangeError(`Select an object before ${actionName}.`);
  }
  return nodeId;
}

/** Builds a schema-valid rigid body entry for `physics.bodies`. */
export function createDefaultRigidBody(nodeId, { type = 'dynamic', shape = 'box', mass = 1, friction = 0.5, restitution = 0.2 } = {}) {
  const validNode = requireNodeId(nodeId, 'adding a rigid body');
  if (!RIGID_BODY_TYPES.includes(type)) {
    throw new RangeError(`Rigid body type must be one of ${RIGID_BODY_TYPES.join(', ')}, got ${JSON.stringify(type)}.`);
  }
  if (!RIGID_BODY_SHAPES.includes(shape)) {
    throw new RangeError(`Rigid body shape must be one of ${RIGID_BODY_SHAPES.join(', ')}, got ${JSON.stringify(shape)}.`);
  }
  const effectiveShape = type === 'dynamic' && shape === 'trimesh' ? 'convex' : shape;
  const body = { node: validNode, type, shape: effectiveShape, friction, restitution };
  if (type === 'dynamic') {
    body.mass = Math.max(0.01, mass);
  }
  return body;
}

/** Builds a schema-valid physics joint entry for any of the 6 engine joint types. */
export function createDefaultJoint(type, bodyA, bodyB) {
  if (!PHYSICS_JOINT_TYPES.includes(type)) {
    throw new RangeError(`Joint type must be one of ${PHYSICS_JOINT_TYPES.join(', ')}, got ${JSON.stringify(type)}.`);
  }
  if (!bodyA || !bodyB || bodyA === bodyB) {
    throw new RangeError('A physics joint requires two distinct rigid body nodes.');
  }
  const base = { type, bodyA, bodyB, anchorA: [0, 0, 0], anchorB: [0, 0, 0] };
  if (type === 'revolute' || type === 'prismatic') {
    base.axis = [0, 1, 0];
  }
  if (type === 'spring') {
    base.restLength = 1;
    base.stiffness = 20;
    base.damping = 2;
  }
  if (type === 'generic') {
    base.axis = [1, 0, 0];
    base.free = ['angY'];
  }
  return base;
}

/** Builds a schema-valid force field entry for any of the 5 engine field types. */
export function createDefaultForceField(type = 'wind') {
  if (!FORCE_FIELD_TYPES.includes(type)) {
    throw new RangeError(`Force field type must be one of ${FORCE_FIELD_TYPES.join(', ')}, got ${JSON.stringify(type)}.`);
  }
  const base = { type, strength: 4, position: [0, 0, 0], falloff: 0, radius: 0, seed: 1 };
  if (type === 'wind') {
    base.direction = [1, 0, 0];
  } else if (type === 'vortex') {
    base.axis = [0, 1, 0];
  } else if (type === 'turbulence') {
    base.scale = 1;
    base.rate = 0.5;
  }
  return base;
}

/** Builds a schema-valid PBD cloth sheet entry for `cloth.sheets`. */
export function createDefaultClothSheet(nodeId, { pin = ['top'], stiffness = 0.9, bend = 0.25, bendModel = 'distance', damping = 0.5, friction = 0.4, selfCollision = false } = {}) {
  const validNode = requireNodeId(nodeId, 'adding cloth');
  const sheet = { node: validNode, stiffness, bend, bendModel, damping, friction, selfCollision };
  if (Array.isArray(pin) && pin.length > 0) {
    sheet.pin = pin;
  }
  return sheet;
}

/** Builds a schema-valid soft body entry on `cloth.sheets`. */
export function createDefaultSoftBodySheet(nodeId, { shape = 0.6, pressure = 1, bounce = 0.2 } = {}) {
  const validNode = requireNodeId(nodeId, 'adding a soft body');
  return {
    node: validNode,
    stiffness: 0.7,
    bend: 0.2,
    softBody: { shape, pressure, bounce },
  };
}

/** Builds a schema-valid particle system entry for any of the 5 engine particle types. */
export function createDefaultParticleSystem(type, nodeId, { targetNodeId = null, preset = 'none' } = {}) {
  const validNode = requireNodeId(nodeId, 'adding particles');
  if (!PARTICLE_SYSTEM_TYPES.includes(type)) {
    throw new RangeError(`Particle type must be one of ${PARTICLE_SYSTEM_TYPES.join(', ')}, got ${JSON.stringify(type)}.`);
  }
  if (type === 'emitter') {
    const system = {
      type: 'emitter',
      node: validNode,
      count: 40,
      lifetime: 1.5,
      speed: 1,
      size: 0.08,
      spread: 30,
      emitter: { shape: 'point' },
    };
    if (preset && preset !== 'none' && PARTICLE_EMITTER_PRESETS.includes(preset)) {
      system.preset = preset;
    }
    return system;
  }
  if (type === 'sparks') {
    return { type: 'sparks', node: validNode, count: 160, lifetime: [0.5, 1.5], speed: [2, 6], spread: 60 };
  }
  if (!targetNodeId || targetNodeId === validNode) {
    throw new RangeError(`Particle type "${type}" requires a second scene node to reference.`);
  }
  if (type === 'hair') {
    return { type: 'hair', node: validNode, surface: targetNodeId, count: 120, length: 0.15, segments: 4, width: 0.004 };
  }
  if (type === 'beam') {
    return { type: 'beam', node: validNode, from: validNode, to: targetNodeId, width: 0.15, segments: 8 };
  }
  return { type: 'trail', node: validNode, follow: targetNodeId, lifetime: 0.5, width: [0.2, 0], segments: 24 };
}

/** Builds a schema-valid `environment.localVolumes` entry for 3D Gas/Smoke/Fire. */
export function createDefaultGasVolume(center = [0, 1, 0], { shape = 'box', density = 1.6, emissionStrength = 1.2, scatter = 0.5, noiseAmount = 0.5, steps = 16 } = {}) {
  const volume = {
    shape,
    center: Array.from(center),
    density,
    falloff: 0.6,
    emission: [1, 0.45, 0.12],
    emissionStrength,
    scatter,
    noiseAmount,
    noiseScale: 1.2,
    steps,
  };
  if (shape === 'sphere') {
    volume.radius = 1.2;
  } else {
    volume.size = [2, 2, 2];
  }
  return volume;
}

/** Builds an ocean modifier node for a mesh geometry's modifier stack. */
export function createDefaultOceanModifier({ windSpeed = 6, direction = 0, choppiness = 1, size = 10, resolution = 8 } = {}) {
  return { op: 'ocean', windSpeed, direction, choppiness, size, resolution };
}

/** Builds a schema-valid IK solver entry for any of the 4 engine IK solver types. */
export function createDefaultIkSolver(type, chain, target = [0, 1, 1], weight = 1) {
  if (!IK_SOLVER_TYPE_NAMES.includes(type)) {
    throw new RangeError(`IK solver type must be one of ${IK_SOLVER_TYPE_NAMES.join(', ')}, got ${JSON.stringify(type)}.`);
  }
  if (!Array.isArray(chain) || chain.length === 0) {
    throw new RangeError('An IK solver needs at least one bone or node ID in its chain.');
  }
  if (type === 'aim') {
    return { type: 'aim', joint: chain[0], target, weight };
  }
  if (type === 'two-bone') {
    if (chain.length < 3) {
      throw new RangeError('A two-bone IK solver needs 3 bone IDs [root, middle, end].');
    }
    return { type: 'two-bone', root: chain[0], middle: chain[1], end: chain[2], target, weight };
  }
  if (type === 'spline') {
    return { type: 'spline', chain: chain.slice(), curve: [[0, 0, 0], [0, 1, 0], [0, 2, 0.5]], weight };
  }
  return { type: 'chain', chain: chain.slice(), target, weight };
}

/** Builds a schema-valid spring bone chain entry for `motion.springs.chains`. */
export function createDefaultSpringChain(bones, { stiffness = 1, dragForce = 0.4, gravityPower = 0.2, hitRadius = 0.02, tipLength = 0.07 } = {}) {
  if (!Array.isArray(bones) || bones.length === 0) {
    throw new RangeError('A spring bone chain requires at least one bone or node ID.');
  }
  return { bones: bones.slice(0, 16), stiffness, dragForce, gravityPower, hitRadius, tipLength };
}

/** Builds a schema-valid mesh shape key entry. */
export function createDefaultShapeKey(name, offsetY = 0.15) {
  if (typeof name !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,47}$/.test(name)) {
    throw new RangeError('Shape key name must be 1 to 48 letters, digits, dots, dashes or underscores.');
  }
  return {
    name,
    value: 0,
    offsets: [{ select: { all: true }, offset: [0, offsetY, 0] }],
  };
}

/** Builds a schema-valid `fracture-node` operation for one-click Fracture. */
export function buildFractureOperation(nodeId, { cells = 12, strength = 5, seed = 1 } = {}) {
  const validNode = requireNodeId(nodeId, 'fracturing an object');
  return { type: 'fracture-node', node: validNode, cells, strength, seed };
}

/** Builds a schema-valid `settle` operation for one-click Prop Settle. */
export function buildSettleOperation(recipe, nodeId, { count = 8, seed = 1 } = {}) {
  const validNode = requireNodeId(nodeId, 'settling props');
  const node = recipe.nodes?.find(candidate => candidate.id === validNode);
  if (!node?.geometry) {
    throw new RangeError(`Node "${validNode}" needs a geometry to settle.`);
  }
  const nodeGeometry = recipe.geometries?.find(spec => spec.id === node.geometry);
  const settleGeometry = (nodeGeometry?.type === 'box' || nodeGeometry?.type === 'sphere')
    ? nodeGeometry
    : (recipe.geometries ?? []).find(spec => spec.type === 'box' || spec.type === 'sphere');
  if (!settleGeometry) {
    throw new RangeError('Settle needs a box or sphere geometry in the scene.');
  }
  const colliders = (recipe.nodes ?? [])
    .filter(candidate => candidate.id !== validNode && candidate.geometry)
    .filter(candidate => {
      const geometry = recipe.geometries?.find(spec => spec.id === candidate.geometry);
      return geometry?.type === 'box' || geometry?.type === 'sphere';
    })
    .map(candidate => candidate.id);
  if (colliders.length === 0) {
    throw new RangeError('Settle needs at least one other box or sphere collider node (such as a floor) in the scene.');
  }
  const existingIds = new Set((recipe.nodes ?? []).map(candidate => candidate.id));
  let groupId = `${validNode}_settled`;
  let suffix = 2;
  while (existingIds.has(groupId)) {
    groupId = `${validNode}_settled_${suffix}`;
    suffix += 1;
  }
  return {
    type: 'settle',
    settle: {
      id: groupId,
      geometry: settleGeometry.id,
      material: node.material ?? recipe.materials?.[0]?.id,
      colliders: colliders.slice(0, 4),
      area: { min: [-1, -1], max: [1, 1] },
      count,
      seed,
    },
  };
}

function isMotionEmpty(motion) {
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

function otherNodeIdOf(recipe, nodeId) {
  return (recipe.nodes ?? []).find(candidate => candidate.id !== nodeId && candidate.geometry)?.id
    ?? (recipe.nodes ?? []).find(candidate => candidate.id !== nodeId)?.id
    ?? null;
}

function findNodeGeometry(recipe, nodeId) {
  const node = (recipe.nodes ?? []).find(candidate => candidate.id === nodeId);
  const geometry = node?.geometry ? (recipe.geometries ?? []).find(spec => spec.id === node.geometry) : null;
  return { node, geometry };
}

/**
 * Progressive-disclosure Simulation, Physics, Cloth, Particles, Rigging & Shape Keys panel.
 * Exposes `{ element, sync, isPopoverOpen, setPopoverOpen }` for Studio tabs and standalone tests.
 */
export function createSimRigPanel({ documentReference, controller, announce, builders, getRenderer }) {
  const { createElement } = builders;
  let disposed = false;
  let armatureUi = null;
  let armatureUiLoading = null;
  let selectedBoneName = null;
  function ensureArmatureUi() {
    armatureUiLoading ??= Promise.all([import('./studio-armature-tools.js'), import('./studio-pose-library.js')]).then(([tools, poses]) => {
      armatureUi = { createArmatureCard: tools.createArmatureCard, createPoseLibrarySection: poses.createPoseLibrarySection, poseLibraryStore: poses.createPoseLibraryStore(documentReference) };
      if (!disposed) sync();
    }).catch(error => announce(`Armature tools failed to load (${error.message}).`));
    return armatureUiLoading;
  }
  // The groom brush pulls in the sculpt and paint picking code, so it loads the first time a hair card is drawn.
  let groom = null;
  let groomLoading = null;
  let groomLoadError = null;
  let hairCardShown = false;
  // The hair card counts as shown while it is drawn for the selected hair node and its panel is on screen.
  function groomCardIsShown() {
    return hairCardShown && element.isConnected !== false && !element.closest?.('[hidden]') && element.offsetParent !== null;
  }
  function ensureGroom() {
    groomLoading ??= Promise.all([import('./studio-groom-brush.js'), import('./studio-groom-controls.js')]).then(([brushModule, controlsModule]) => {
      groom = { brush: brushModule.createGroomBrush({ controller, announce, getRenderer, isActive: groomCardIsShown, onDisarm: () => sync() }), controls: controlsModule.createGroomControls };
      sync();
    }).catch(error => {
      groomLoadError = `The groom brush could not load (${error.message}). Reload Studio and try again.`;
      announce(groomLoadError);
      sync();
    });
    return groomLoading;
  }
  const createIcon = builders.createIcon ?? ((doc, iconName) => {
    const svg = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('class', 'crucible-studio-icon');
    svg.setAttribute('aria-hidden', 'true');
    const path = doc.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', studioIconPath(iconName));
    svg.append(path);
    return svg;
  });
  let popoverOpen = false;
  let expandedFaceCard = false;

  const element = createElement(documentReference, 'div', { className: 'crucible-studio-sim-rig' });
  const addButton = createElement(documentReference, 'button', {
    type: 'button',
    className: 'crucible-studio-sim-add',
    textContent: 'Add component +',
    attributes: { 'aria-expanded': 'false', 'aria-haspopup': 'menu' },
  });
  const popoverElement = createElement(documentReference, 'div', {
    className: 'crucible-studio-sim-popover',
    hidden: true,
    attributes: { role: 'menu', 'aria-label': 'Add simulation or rig component' },
  });
  const cardsElement = createElement(documentReference, 'div', { className: 'crucible-studio-sim-cards' });
  const emptyElement = createElement(documentReference, 'p', {
    className: 'crucible-studio-sim-empty',
    textContent: 'No simulation or rig components on this object. Use Add component + to attach physics, cloth, particles, or rigging.',
  });

  function run(action) {
    try {
      action();
    } catch (error) {
      announce(error);
    }
  }

  function applyOperations(operations, detail = { kind: 'look' }) {
    controller.applyImportOperations(operations, { detail });
  }

  function applyMotion(nextMotion) {
    applyOperations([{ type: 'set-motion', motion: isMotionEmpty(nextMotion) ? null : nextMotion }], { kind: 'motion' });
  }

  function baseMotion(recipe) {
    return {
      duration: recipe.motion?.duration ?? 4,
      loop: recipe.motion?.loop ?? true,
      tracks: recipe.motion?.tracks ?? [],
      ...recipe.motion,
    };
  }

  function placePopover() {
    const box = addButton.getBoundingClientRect?.();
    const viewportWidth = documentReference.defaultView?.innerWidth ?? 0;
    const viewportHeight = documentReference.defaultView?.innerHeight ?? 0;
    const margin = 12;
    if (box && viewportHeight && viewportHeight - box.bottom < 220 && box.top > 220) {
      popoverElement.dataset.placement = 'above';
    } else {
      delete popoverElement.dataset.placement;
    }
    if (box && (box.width > 0 || box.height > 0)) {
      const popBox = popoverElement.getBoundingClientRect?.();
      const width = popBox?.width > 0 ? popBox.width : Math.min(350, viewportWidth ? viewportWidth - margin * 2 : 350);
      const maxLeft = viewportWidth ? Math.max(margin, viewportWidth - width - margin) : Infinity;
      const left = Math.max(margin, Math.min(box.left, maxLeft));
      const popoverHeight = popBox?.height > 0 ? popBox.height : 260;
      const spaceBelow = viewportHeight ? viewportHeight - box.bottom - margin - 4 : Infinity;
      const spaceAbove = viewportHeight ? box.top - margin - 4 : Infinity;
      const placeAbove = Boolean(viewportHeight && spaceBelow < popoverHeight && spaceAbove > spaceBelow);
      const effectiveHeight = viewportHeight ? Math.min(popoverHeight, viewportHeight - margin * 2) : popoverHeight;
      const preferredTop = placeAbove ? box.top - effectiveHeight - 4 : box.bottom + 4;
      const maxTop = viewportHeight ? Math.max(margin, viewportHeight - effectiveHeight - margin) : Infinity;
      const top = Math.max(margin, Math.min(preferredTop, maxTop));
      if (placeAbove) popoverElement.dataset.placement = 'above';
      popoverElement.style.left = `${Math.round(left)}px`;
      popoverElement.style.top = `${Math.round(top)}px`;
      popoverElement.style.width = '';
      popoverElement.style.maxBlockSize = '';
    } else {
      popoverElement.style.left = '';
      popoverElement.style.top = '';
      popoverElement.style.width = '';
      popoverElement.style.maxBlockSize = '';
    }
  }

  function setPopoverOpen(open) {
    popoverOpen = Boolean(open);
    popoverElement.hidden = !popoverOpen;
    if (popoverOpen) {
      placePopover();
      popoverElement.scrollTop = 0;
    }
    addButton.setAttribute('aria-expanded', popoverOpen ? 'true' : 'false');
    return popoverOpen;
  }

  function addComponent(componentId) {
    setPopoverOpen(false);
    const recipe = controller.exportRecipe();
    const nodeId = controller.selectedNodeId;
    run(() => {
      if (componentId === 'rigid-body') {
        const bodies = recipe.physics?.bodies ?? [];
        if (bodies.some(body => body.node === nodeId)) {
          announce(`Node "${nodeId}" already has a rigid body.`);
          return;
        }
        const nextPhysics = { duration: recipe.physics?.duration ?? 3, ...recipe.physics, bodies: [...bodies, createDefaultRigidBody(nodeId)] };
        applyOperations([{ type: 'set-physics', physics: nextPhysics }]);
        announce(`Added Rigid Body to ${nodeId}`);
        return;
      }
      if (componentId === 'force-field') {
        const fields = recipe.physics?.fields ?? [];
        const bodies = recipe.physics?.bodies ?? [];
        const ensuredBodies = bodies.length > 0 ? bodies : (nodeId ? [createDefaultRigidBody(nodeId)] : []);
        const nextPhysics = { duration: recipe.physics?.duration ?? 3, ...recipe.physics, bodies: ensuredBodies, fields: [...fields, createDefaultForceField('wind')] };
        applyOperations([{ type: 'set-physics', physics: nextPhysics }]);
        announce('Added Force Field');
        return;
      }
      if (componentId === 'cloth') {
        const sheets = recipe.cloth?.sheets ?? [];
        const nextCloth = { duration: recipe.cloth?.duration ?? 3, ...recipe.cloth, sheets: [...sheets, createDefaultClothSheet(nodeId)] };
        applyOperations([{ type: 'set-cloth', cloth: nextCloth }]);
        announce(`Added Cloth to ${nodeId}`);
        return;
      }
      if (componentId === 'soft-body') {
        const sheets = recipe.cloth?.sheets ?? [];
        const nextCloth = { duration: recipe.cloth?.duration ?? 3, ...recipe.cloth, sheets: [...sheets, createDefaultSoftBodySheet(nodeId)] };
        applyOperations([{ type: 'set-cloth', cloth: nextCloth }]);
        announce(`Added Soft Body to ${nodeId}`);
        return;
      }
      if (componentId === 'particles') {
        const systems = recipe.particles?.systems ?? [];
        const nextParticles = { ...recipe.particles, systems: [...systems, createDefaultParticleSystem('emitter', nodeId)] };
        applyOperations([{ type: 'set-particles', particles: nextParticles }]);
        announce(`Added Particle Emitter to ${nodeId}`);
        return;
      }
      if (componentId === 'gas') {
        const node = (recipe.nodes ?? []).find(candidate => candidate.id === nodeId);
        const existingVolumes = recipe.environment?.localVolumes ?? [];
        const nextVolumes = [...existingVolumes, createDefaultGasVolume(node?.translation ?? [0, 1, 0])];
        applyOperations([{ type: 'set-environment', environment: { localVolumes: nextVolumes } }]);
        announce('Added Gas / Smoke / Fire volume');
        return;
      }
      if (componentId === 'ocean') {
        const validNode = requireNodeId(nodeId, 'adding Ocean');
        const own = planOwnMesh(recipe, validNode);
        const { geometry } = findNodeGeometry(recipe, validNode);
        const stack = geometry?.type === 'mesh' ? [...(geometry.stack ?? []), createDefaultOceanModifier()] : [createDefaultOceanModifier()];
        applyOperations([...own.operations, { type: 'set-mesh-stack', geometry: own.geometryId, stack }]);
        announce(`Added Ocean modifier to ${validNode}`);
        return;
      }
      if (componentId === 'settle') {
        applyOperations([buildSettleOperation(recipe, nodeId)]);
        announce(`Settled props for ${nodeId}`);
        return;
      }
      if (componentId === 'fracture') {
        applyOperations([buildFractureOperation(nodeId)]);
        announce(`Fractured ${nodeId}`);
        return;
      }
      if (componentId === 'armature') {
        const validNode = requireNodeId(nodeId, 'adding an Armature');
        const existing = recipe.armatures ?? [];
        const armatureId = `rig_${existing.length + 1}`;
        const nextArmatures = [...existing, { id: armatureId, preset: 'humanoid', fit: { node: validNode } }];
        applyOperations([{ type: 'set-armatures', armatures: nextArmatures }]);
        announce(`Added Humanoid Armature fitted to ${validNode}`);
        return;
      }
      if (componentId === 'ik') {
        const validNode = requireNodeId(nodeId, 'adding an IK solver');
        const nextMotion = baseMotion(recipe);
        const existingIk = nextMotion.ik ?? [];
        nextMotion.ik = [...existingIk, createDefaultIkSolver('aim', [validNode], [0, 1, 2], 1)];
        applyMotion(nextMotion);
        announce(`Added IK solver on ${validNode}`);
        return;
      }
      if (componentId === 'spring-bones') {
        const validNode = requireNodeId(nodeId, 'adding Spring Bones');
        const nextMotion = baseMotion(recipe);
        const chains = nextMotion.springs?.chains ?? [];
        nextMotion.springs = { ...nextMotion.springs, chains: [...chains, createDefaultSpringChain([validNode])] };
        applyMotion(nextMotion);
        announce(`Added Spring Bone chain on ${validNode}`);
        return;
      }
      if (componentId === 'shape-keys') {
        const validNode = requireNodeId(nodeId, 'adding a Shape Key');
        const nextRecipe = structuredClone(recipe);
        const node = nextRecipe.nodes.find(candidate => candidate.id === validNode);
        const geometry = nextRecipe.geometries.find(candidate => candidate.id === node?.geometry);
        if (!geometry || geometry.type !== 'mesh') {
          const own = planOwnMesh(recipe, validNode);
          applyOperations(own.operations);
          const converted = structuredClone(controller.exportRecipe());
          const ownNode = converted.nodes.find(candidate => candidate.id === validNode);
          const ownGeometry = converted.geometries.find(candidate => candidate.id === ownNode?.geometry);
          ownGeometry.shapeKeys = [createDefaultShapeKey('key_1')];
          controller.loadRecipe(converted, { label: 'Add shape key' });
          announce('Added shape key key_1');
          return;
        }
        const keys = geometry.shapeKeys ?? [];
        if (keys.length >= MAX_SHAPE_KEYS) {
          throw new RangeError(`A mesh supports at most ${MAX_SHAPE_KEYS} shape keys.`);
        }
        const keyName = `key_${keys.length + 1}`;
        geometry.shapeKeys = [...keys, createDefaultShapeKey(keyName)];
        controller.loadRecipe(nextRecipe, { label: `Add shape key ${keyName}` });
        announce(`Added shape key ${keyName}`);
        return;
      }
      if (componentId === 'face') {
        expandedFaceCard = true;
        sync();
      }
    });
  }

  for (const group of SIM_RIG_COMPONENT_GROUPS) {
    const itemButtons = group.items.map(item => {
      const itemIcon = createIcon(documentReference, item.icon);
      itemIcon.setAttribute('class', 'crucible-studio-icon crucible-studio-sim-item-icon');
      const button = createElement(
        documentReference,
        'button',
        {
          type: 'button',
          dataset: { component: item.id },
          attributes: { role: 'menuitem' },
        },
        itemIcon,
        createElement(documentReference, 'span', { textContent: item.label }),
      );
      button.addEventListener('click', () => addComponent(item.id));
      return button;
    });
    const groupIcon = createIcon(documentReference, group.icon);
    groupIcon.setAttribute('class', 'crucible-studio-icon crucible-studio-sim-group-icon');
    popoverElement.append(createElement(
      documentReference,
      'div',
      { className: 'crucible-studio-sim-popover-group' },
      createElement(
        documentReference,
        'div',
        { className: 'crucible-studio-sim-popover-title' },
        groupIcon,
        createElement(documentReference, 'span', { textContent: group.title }),
      ),
      createElement(documentReference, 'div', { className: 'crucible-studio-sim-popover-items' }, ...itemButtons),
    ));
  }

  addButton.addEventListener('click', () => setPopoverOpen(!popoverOpen));
  popoverElement.addEventListener('keydown', event => {
    if (event.key === 'Escape' && popoverOpen) {
      event.stopPropagation();
      setPopoverOpen(false);
      addButton.focus?.();
    }
  });

  element.append(
    createElement(documentReference, 'div', { className: 'crucible-studio-sim-rig-bar' }, addButton),
    popoverElement,
    emptyElement,
    cardsElement,
  );

  function fieldRow(labelText, control) {
    return createElement(
      documentReference,
      'label',
      { className: 'crucible-studio-sim-field' },
      createElement(documentReference, 'span', { className: 'crucible-studio-sim-field-label', textContent: labelText }),
      control,
    );
  }

  function cardShell(title, iconName, onRemove, ...children) {
    const removeButton = createElement(documentReference, 'button', {
      type: 'button',
      textContent: 'Remove',
      attributes: { 'aria-label': `Remove ${title}` },
    });
    removeButton.addEventListener('click', onRemove);
    const cardIcon = createIcon(documentReference, iconName);
    cardIcon.setAttribute('class', 'crucible-studio-icon crucible-studio-sim-card-icon');
    return createElement(
      documentReference,
      'section',
      { className: 'crucible-studio-sim-card', attributes: { 'aria-label': title } },
      createElement(documentReference, 'div', { className: 'crucible-studio-sim-card-head' },
        createElement(
          documentReference,
          'span',
          { className: 'crucible-studio-sim-card-title' },
          cardIcon,
          createElement(documentReference, 'span', { textContent: title }),
        ),
        removeButton,
      ),
      ...children,
    );
  }

  function renderRigidBodyCard(recipe, nodeId, bodyIndex) {
    const body = recipe.physics.bodies[bodyIndex];
    const typeSelect = createElement(
      documentReference,
      'select',
      { attributes: { 'aria-label': 'Rigid body type' } },
      ...RIGID_BODY_TYPES.map(type => createElement(documentReference, 'option', { value: type, textContent: type })),
    );
    typeSelect.value = body.type ?? 'dynamic';
    const shapeSelect = createElement(
      documentReference,
      'select',
      { attributes: { 'aria-label': 'Collider shape' } },
      ...RIGID_BODY_SHAPES.map(shape => createElement(documentReference, 'option', { value: shape, textContent: shape })),
    );
    shapeSelect.value = body.shape ?? 'box';
    const massInput = createElement(documentReference, 'input', { type: 'number', min: '0.01', step: '0.5', value: String(body.mass ?? 1), attributes: { 'aria-label': 'Rigid body mass' } });
    const frictionInput = createElement(documentReference, 'input', { type: 'number', min: '0', max: '10', step: '0.05', value: String(body.friction ?? 0.5), attributes: { 'aria-label': 'Rigid body friction' } });
    const restitutionInput = createElement(documentReference, 'input', { type: 'number', min: '0', max: '1', step: '0.05', value: String(body.restitution ?? 0.2), attributes: { 'aria-label': 'Rigid body restitution' } });

    function updateBody(patch) {
      run(() => {
        const current = controller.exportRecipe();
        const bodies = current.physics.bodies.map((candidate, index) => {
          if (index !== bodyIndex) {
            return candidate;
          }
          const merged = { ...candidate, ...patch };
          if (merged.type !== 'dynamic') {
            delete merged.mass;
            delete merged.velocity;
            delete merged.angularVelocity;
          } else if (merged.shape === 'trimesh') {
            merged.shape = 'convex';
          }
          return merged;
        });
        applyOperations([{ type: 'set-physics', physics: { ...current.physics, bodies } }]);
      });
    }

    typeSelect.addEventListener('change', () => updateBody({ type: typeSelect.value }));
    shapeSelect.addEventListener('change', () => updateBody({ shape: shapeSelect.value }));
    massInput.addEventListener('change', () => updateBody({ mass: Number(massInput.value) }));
    frictionInput.addEventListener('change', () => updateBody({ friction: Number(frictionInput.value) }));
    restitutionInput.addEventListener('change', () => updateBody({ restitution: Number(restitutionInput.value) }));

    const jointTypeSelect = createElement(
      documentReference,
      'select',
      { attributes: { 'aria-label': 'Joint type' } },
      ...PHYSICS_JOINT_TYPES.map(type => createElement(documentReference, 'option', { value: type, textContent: type })),
    );
    jointTypeSelect.value = PHYSICS_JOINT_TYPES[0];
    const addJointButton = createElement(documentReference, 'button', { type: 'button', textContent: 'Add joint' });
    addJointButton.addEventListener('click', () => {
      run(() => {
        const current = controller.exportRecipe();
        const otherBody = (current.physics?.bodies ?? []).find(candidate => candidate.node !== nodeId);
        const joint = createDefaultJoint(jointTypeSelect.value, nodeId, otherBody?.node);
        const joints = [...(current.physics.joints ?? []), joint];
        applyOperations([{ type: 'set-physics', physics: { ...current.physics, joints } }]);
        announce(`Added ${joint.type} joint`);
      });
    });

    const settleButton = createElement(documentReference, 'button', { type: 'button', textContent: 'Settle' });
    settleButton.addEventListener('click', () => run(() => applyOperations([buildSettleOperation(controller.exportRecipe(), nodeId)])));
    const fractureButton = createElement(documentReference, 'button', { type: 'button', textContent: 'Fracture' });
    fractureButton.addEventListener('click', () => run(() => {
      const current = controller.exportRecipe();
      const remainingBodies = (current.physics?.bodies ?? []).filter(candidate => candidate.node !== nodeId);
      const ops = [];
      if (remainingBodies.length !== (current.physics?.bodies ?? []).length) {
        ops.push({ type: 'set-physics', physics: remainingBodies.length > 0 ? { ...current.physics, bodies: remainingBodies } : null });
      }
      ops.push(buildFractureOperation(nodeId));
      applyOperations(ops);
      announce(`Fractured ${nodeId}`);
    }));

    const jointsList = (recipe.physics.joints ?? [])
      .map((joint, jointIndex) => ({ joint, jointIndex }))
      .filter(({ joint }) => joint.bodyA === nodeId || joint.bodyB === nodeId)
      .map(({ joint, jointIndex }) => {
        const removeJointButton = createElement(documentReference, 'button', {
          type: 'button',
          textContent: 'Remove',
          attributes: { 'aria-label': `Remove ${joint.type} joint` },
        });
        removeJointButton.addEventListener('click', () => {
          run(() => {
            const current = controller.exportRecipe();
            const nextJoints = (current.physics.joints ?? []).filter((_, candidateIndex) => candidateIndex !== jointIndex);
            const nextPhysics = { ...current.physics };
            if (nextJoints.length === 0) {
              delete nextPhysics.joints;
            } else {
              nextPhysics.joints = nextJoints;
            }
            applyOperations([{ type: 'set-physics', physics: nextPhysics }]);
          });
        });
        return createElement(
          documentReference,
          'div',
          { className: 'crucible-studio-sim-row' },
          createElement(documentReference, 'span', { textContent: `${joint.type}: ${joint.bodyA} -> ${joint.bodyB}` }),
          removeJointButton,
        );
      });

    return cardShell(
      'Rigid Body',
      'box',
      () => run(() => {
        const current = controller.exportRecipe();
        const bodies = current.physics.bodies.filter((_, index) => index !== bodyIndex);
        const remainingJoints = (current.physics.joints ?? []).filter(joint => joint.bodyA !== nodeId && joint.bodyB !== nodeId);
        if (bodies.length === 0) {
          applyOperations([{ type: 'set-physics', physics: null }]);
          return;
        }
        const nextPhysics = { ...current.physics, bodies };
        if (remainingJoints.length === 0) {
          delete nextPhysics.joints;
        } else {
          nextPhysics.joints = remainingJoints;
        }
        applyOperations([{ type: 'set-physics', physics: nextPhysics }]);
      }),
      fieldRow('Type', typeSelect),
      fieldRow('Shape', shapeSelect),
      fieldRow('Mass', massInput),
      fieldRow('Friction', frictionInput),
      fieldRow('Bounce', restitutionInput),
      createElement(documentReference, 'div', { className: 'crucible-studio-sim-actions' }, jointTypeSelect, addJointButton, settleButton, fractureButton),
      ...jointsList,
    );
  }

  function renderForceFieldsCard(recipe) {
    const fields = recipe.physics?.fields ?? [];
    const fieldTypeSelect = createElement(
      documentReference,
      'select',
      { attributes: { 'aria-label': 'Force field type' } },
      ...FORCE_FIELD_TYPES.map(type => createElement(documentReference, 'option', { value: type, textContent: type })),
    );
    fieldTypeSelect.value = FORCE_FIELD_TYPES[0];
    const addFieldButton = createElement(documentReference, 'button', { type: 'button', textContent: 'Add field' });
    addFieldButton.addEventListener('click', () => {
      run(() => {
        const current = controller.exportRecipe();
        const nextFields = [...(current.physics?.fields ?? []), createDefaultForceField(fieldTypeSelect.value)];
        applyOperations([{ type: 'set-physics', physics: { ...current.physics, fields: nextFields } }]);
      });
    });
    const rows = fields.map((field, index) => {
      const strengthInput = createElement(documentReference, 'input', {
        type: 'number',
        step: '0.5',
        value: String(field.strength ?? 1),
        attributes: { 'aria-label': `${field.type} field strength` },
      });
      strengthInput.addEventListener('change', () => {
        run(() => {
          const current = controller.exportRecipe();
          const nextFields = current.physics.fields.map((candidate, candidateIndex) => (
            candidateIndex === index ? { ...candidate, strength: Number(strengthInput.value) } : candidate
          ));
          applyOperations([{ type: 'set-physics', physics: { ...current.physics, fields: nextFields } }]);
        });
      });
      const removeButton = createElement(documentReference, 'button', {
        type: 'button',
        textContent: 'Remove',
        attributes: { 'aria-label': `Remove ${field.type} field` },
      });
      removeButton.addEventListener('click', () => {
        run(() => {
          const current = controller.exportRecipe();
          const nextFields = current.physics.fields.filter((_, candidateIndex) => candidateIndex !== index);
          const nextPhysics = { ...current.physics };
          if (nextFields.length === 0) {
            delete nextPhysics.fields;
          } else {
            nextPhysics.fields = nextFields;
          }
          applyOperations([{ type: 'set-physics', physics: nextPhysics }]);
        });
      });
      return createElement(
        documentReference,
        'div',
        { className: 'crucible-studio-sim-row' },
        createElement(documentReference, 'span', { textContent: field.type }),
        strengthInput,
        removeButton,
      );
    });
    return cardShell(
      'Force Fields',
      'speed',
      () => run(() => {
        const current = controller.exportRecipe();
        const nextPhysics = { ...current.physics };
        delete nextPhysics.fields;
        applyOperations([{ type: 'set-physics', physics: nextPhysics }]);
      }),
      createElement(documentReference, 'div', { className: 'crucible-studio-sim-sublist' }, ...rows),
      createElement(documentReference, 'div', { className: 'crucible-studio-sim-actions' }, fieldTypeSelect, addFieldButton),
    );
  }

  function renderClothOrSoftBodyCard(recipe, sheetIndex) {
    const sheet = recipe.cloth.sheets[sheetIndex];
    const isSoftBody = Boolean(sheet.softBody);
    const title = isSoftBody ? 'Soft Body' : 'Cloth (PBD)';
    const stiffnessInput = createElement(documentReference, 'input', { type: 'number', min: '0.01', max: '1', step: '0.05', value: String(sheet.stiffness ?? 0.9), attributes: { 'aria-label': `${title} stiffness` } });
    const bendInput = createElement(documentReference, 'input', { type: 'number', min: '0', max: '1', step: '0.05', value: String(sheet.bend ?? 0.25), attributes: { 'aria-label': `${title} bend` } });

    function updateSheet(patch) {
      run(() => {
        const current = controller.exportRecipe();
        const nextSheets = current.cloth.sheets.map((candidate, index) => (index === sheetIndex ? { ...candidate, ...patch } : candidate));
        applyOperations([{ type: 'set-cloth', cloth: { ...current.cloth, sheets: nextSheets } }]);
      });
    }

    stiffnessInput.addEventListener('change', () => updateSheet({ stiffness: Number(stiffnessInput.value) }));
    bendInput.addEventListener('change', () => updateSheet({ bend: Number(bendInput.value) }));

    const controls = [fieldRow('Stiffness', stiffnessInput), fieldRow('Bend', bendInput)];
    if (isSoftBody) {
      const pressureInput = createElement(documentReference, 'input', { type: 'number', min: '0', max: '3', step: '0.1', value: String(sheet.softBody.pressure ?? 1), attributes: { 'aria-label': 'Soft body pressure' } });
      pressureInput.addEventListener('change', () => updateSheet({ softBody: { ...sheet.softBody, pressure: Number(pressureInput.value) } }));
      controls.push(fieldRow('Pressure', pressureInput));
    } else {
      const pinSelect = createElement(
        documentReference,
        'select',
        { attributes: { 'aria-label': 'Cloth pin edge' } },
        ...CLOTH_PIN_PRESETS.map(edge => createElement(documentReference, 'option', { value: edge, textContent: edge })),
      );
      pinSelect.value = sheet.pin?.[0] ?? 'none';
      pinSelect.addEventListener('change', () => {
        run(() => {
          const current = controller.exportRecipe();
          const nextSheets = current.cloth.sheets.map((candidate, index) => {
            if (index !== sheetIndex) {
              return candidate;
            }
            const next = { ...candidate };
            if (pinSelect.value === 'none') {
              delete next.pin;
            } else {
              next.pin = [pinSelect.value];
            }
            return next;
          });
          applyOperations([{ type: 'set-cloth', cloth: { ...current.cloth, sheets: nextSheets } }]);
        });
      });
      const selfCollisionButton = createElement(documentReference, 'button', {
        type: 'button',
        textContent: sheet.selfCollision ? 'Self collision: On' : 'Self collision: Off',
        attributes: { 'aria-pressed': sheet.selfCollision ? 'true' : 'false' },
      });
      selfCollisionButton.addEventListener('click', () => updateSheet({ selfCollision: !sheet.selfCollision }));
      controls.push(fieldRow('Pin edge', pinSelect), selfCollisionButton);
    }

    return cardShell(
      title,
      isSoftBody ? 'sphere' : 'plane',
      () => run(() => {
        const current = controller.exportRecipe();
        const nextSheets = current.cloth.sheets.filter((_, index) => index !== sheetIndex);
        applyOperations([{ type: 'set-cloth', cloth: nextSheets.length > 0 ? { ...current.cloth, sheets: nextSheets } : null }]);
      }),
      ...controls,
    );
  }

  function groomControlsOf(onChange) {
    ensureGroom();
    if (groomLoadError) return [createElement(documentReference, 'p', { className: 'crucible-studio-sim-field-label', textContent: groomLoadError })];
    return groom ? groom.controls({ documentReference, builders, brush: groom.brush, onChange }) : [];
  }

  function renderParticlesCard(recipe, nodeId, systemIndex) {
    const system = recipe.particles.systems[systemIndex];
    const typeSelect = createElement(
      documentReference,
      'select',
      { attributes: { 'aria-label': 'Particle system type' } },
      ...PARTICLE_SYSTEM_TYPES.map(type => createElement(documentReference, 'option', { value: type, textContent: type })),
    );
    typeSelect.value = system.type ?? 'emitter';
    const presetSelect = createElement(
      documentReference,
      'select',
      { attributes: { 'aria-label': 'Particle preset' } },
      ...PARTICLE_EMITTER_PRESETS.map(preset => createElement(documentReference, 'option', { value: preset, textContent: preset })),
    );
    presetSelect.value = system.preset ?? 'none';
    const countInput = createElement(documentReference, 'input', { type: 'number', min: '1', max: '4000', step: '20', value: String(system.count ?? 120), attributes: { 'aria-label': 'Particle count' } });

    typeSelect.addEventListener('change', () => {
      run(() => {
        const current = controller.exportRecipe();
        const targetNodeId = otherNodeIdOf(current, nodeId);
        const replacement = createDefaultParticleSystem(typeSelect.value, nodeId, { targetNodeId });
        const nextSystems = current.particles.systems.map((candidate, index) => (index === systemIndex ? replacement : candidate));
        applyOperations([{ type: 'set-particles', particles: { ...current.particles, systems: nextSystems } }]);
      });
    });

    presetSelect.addEventListener('change', () => {
      run(() => {
        const current = controller.exportRecipe();
        const nextSystems = current.particles.systems.map((candidate, index) => {
          if (index !== systemIndex) {
            return candidate;
          }
          const next = { ...candidate };
          if (presetSelect.value === 'none') {
            delete next.preset;
          } else {
            next.preset = presetSelect.value;
          }
          return next;
        });
        applyOperations([{ type: 'set-particles', particles: { ...current.particles, systems: nextSystems } }]);
      });
    });

    countInput.addEventListener('change', () => {
      run(() => {
        const current = controller.exportRecipe();
        const nextSystems = current.particles.systems.map((candidate, index) => (
          index === systemIndex ? { ...candidate, count: Math.round(Number(countInput.value)) } : candidate
        ));
        applyOperations([{ type: 'set-particles', particles: { ...current.particles, systems: nextSystems } }]);
      });
    });

    return cardShell(
      'Particles',
      'agent',
      () => run(() => {
        const current = controller.exportRecipe();
        const nextSystems = current.particles.systems.filter((_, index) => index !== systemIndex);
        applyOperations([{ type: 'set-particles', particles: nextSystems.length > 0 ? { ...current.particles, systems: nextSystems } : null }]);
      }),
      fieldRow('Type', typeSelect),
      ...(system.type === 'emitter' ? [fieldRow('Preset', presetSelect), fieldRow('Count', countInput)] : []),
      ...(system.type === 'hair' ? groomControlsOf(sync) : []),
    );
  }

  function renderGasCard(recipe, volumeIndex) {
    const volume = recipe.environment.localVolumes[volumeIndex];
    const densityInput = createElement(documentReference, 'input', { type: 'number', min: '0', max: '100', step: '0.2', value: String(volume.density ?? 1), attributes: { 'aria-label': 'Gas density' } });
    const emissionInput = createElement(documentReference, 'input', { type: 'number', min: '0', max: '100', step: '0.2', value: String(volume.emissionStrength ?? 1), attributes: { 'aria-label': 'Gas emission strength' } });

    function updateVolume(patch) {
      run(() => {
        const current = controller.exportRecipe();
        const nextVolumes = current.environment.localVolumes.map((candidate, index) => (index === volumeIndex ? { ...candidate, ...patch } : candidate));
        applyOperations([{ type: 'set-environment', environment: { localVolumes: nextVolumes } }]);
      });
    }

    densityInput.addEventListener('change', () => updateVolume({ density: Number(densityInput.value) }));
    emissionInput.addEventListener('change', () => updateVolume({ emissionStrength: Number(emissionInput.value) }));

    return cardShell(
      'Gas / Smoke / Fire',
      'fog',
      () => run(() => {
        const current = controller.exportRecipe();
        const nextVolumes = current.environment.localVolumes.filter((_, index) => index !== volumeIndex);
        applyOperations([{ type: 'set-environment', environment: { localVolumes: nextVolumes.length > 0 ? nextVolumes : null } }]);
      }),
      fieldRow('Density', densityInput),
      fieldRow('Emission', emissionInput),
    );
  }

  function renderOceanCard(recipe, nodeId, geometry, oceanIndex) {
    const ocean = geometry.stack[oceanIndex];
    const windInput = createElement(documentReference, 'input', { type: 'number', min: '0.1', max: '40', step: '0.5', value: String(ocean.windSpeed ?? 6), attributes: { 'aria-label': 'Ocean wind speed' } });
    const choppinessInput = createElement(documentReference, 'input', { type: 'number', min: '0', max: '3', step: '0.1', value: String(ocean.choppiness ?? 1), attributes: { 'aria-label': 'Ocean choppiness' } });

    function updateOcean(patch) {
      run(() => {
        const current = controller.exportRecipe();
        const { geometry: currentGeometry } = findNodeGeometry(current, nodeId);
        const nextStack = currentGeometry.stack.map((candidate, index) => (index === oceanIndex ? { ...candidate, ...patch } : candidate));
        applyOperations([{ type: 'set-mesh-stack', geometry: currentGeometry.id, stack: nextStack }]);
      });
    }

    windInput.addEventListener('change', () => updateOcean({ windSpeed: Number(windInput.value) }));
    choppinessInput.addEventListener('change', () => updateOcean({ choppiness: Number(choppinessInput.value) }));

    return cardShell(
      'Ocean',
      'modifierOcean',
      () => run(() => {
        const current = controller.exportRecipe();
        const { geometry: currentGeometry } = findNodeGeometry(current, nodeId);
        const nextStack = currentGeometry.stack.filter((_, index) => index !== oceanIndex);
        applyOperations([{ type: 'set-mesh-stack', geometry: currentGeometry.id, stack: nextStack }]);
      }),
      fieldRow('Wind speed', windInput),
      fieldRow('Choppiness', choppinessInput),
    );
  }

  function renderArmatureCard(recipe) {
    const removeArmature = () => run(() => {
      const current = controller.exportRecipe();
      const boneNodeIds = new Set((current.armatures ?? []).flatMap(entry => (entry.bones ?? []).map(bone => `${entry.prefix ?? ''}${bone.name}`)));
      const nextTracks = (current.motion?.tracks ?? []).filter(track => !(track.kind === 'node' && boneNodeIds.has(track.id)));
      const operations = nextTracks.length === (current.motion?.tracks?.length ?? 0)
        ? [] : [{ type: 'set-motion', motion: isMotionEmpty({ ...current.motion, tracks: nextTracks }) ? null : { ...current.motion, tracks: nextTracks } }];
      applyOperations([...operations, { type: 'set-armatures', armatures: null }]);
    });
    if (armatureUi) {
      return armatureUi.createArmatureCard({
        documentReference, createElement, controller, announce, applyOperations, applyMotion, baseMotion,
        requireNodeId, fieldRow, cardShell, run, recipe, rigPresets: RIG_PRESETS, eulerDegreesToQuaternion,
        quaternionToEulerDegrees, selectedBoneName, onSelectBone: boneName => { selectedBoneName = boneName; },
        onRemoveArmature: removeArmature,
        renderPoseSection: armature => armatureUi.createPoseLibrarySection({
          documentReference, createElement, controller, announce, applyOperations, run, armature, store: armatureUi.poseLibraryStore,
        }),
      });
    }
    ensureArmatureUi();
    const armature = (recipe.armatures ?? [])[0];
    const bones = armature.bones ?? [];
    const prefix = armature.prefix ?? '';
    const boneSelect = createElement(documentReference, 'select', { attributes: { 'aria-label': 'Armature bone' } },
      ...bones.map(bone => createElement(documentReference, 'option', { value: bone.name, textContent: bone.name })));
    if (bones.length > 0) boneSelect.value = bones[0].name;
    const poseNode = bones[0]?.name ? (recipe.nodes ?? []).find(candidate => candidate.id === `${prefix}${bones[0].name}`) : null;
    const rotYInput = createElement(documentReference, 'input', { type: 'number', step: '5', value: String(quaternionToEulerDegrees(poseNode?.rotation ?? [0, 0, 0, 1])[1]), attributes: { 'aria-label': 'Bone pose Y rotation' } });
    rotYInput.addEventListener('change', () => run(() => {
      const boneNode = `${prefix}${boneSelect.value}`;
      const nextMotion = baseMotion(controller.exportRecipe());
      const nextTracks = [...(nextMotion.tracks ?? []).filter(track => !(track.kind === 'node' && track.id === boneNode && track.property === 'rotation')),
        { kind: 'node', id: boneNode, property: 'rotation', keyframes: [{ time: controller.motionTime, value: eulerDegreesToQuaternion([0, Number(rotYInput.value), 0]) }] }];
      applyMotion({ ...nextMotion, tracks: nextTracks });
    }));
    const presetSelect = createElement(documentReference, 'select', { attributes: { 'aria-label': 'Armature preset' } },
      ...RIG_PRESETS.map(preset => createElement(documentReference, 'option', { value: preset, textContent: preset })));
    presetSelect.value = RIG_PRESETS[0];
    const fitPresetButton = createElement(documentReference, 'button', { type: 'button', textContent: 'Fit preset' });
    fitPresetButton.addEventListener('click', () => run(() => {
      const validNode = requireNodeId(controller.selectedNodeId, 'fitting an armature preset');
      applyOperations([{ type: 'set-armatures', armatures: [{ id: armature.id, preset: presetSelect.value, fit: { node: validNode } }] }]);
    }));
    return cardShell(`Armature (${armature.id})`, 'node', removeArmature,
      ...(bones.length > 0 ? [fieldRow('Bone', boneSelect), fieldRow('Pose Y deg', rotYInput)] : []),
      createElement(documentReference, 'div', { className: 'crucible-studio-sim-actions' }, presetSelect, fitPresetButton));
  }

  function renderIkCard(recipe, nodeId) {
    const solvers = recipe.motion?.ik ?? [];
    const solverTypeSelect = createElement(
      documentReference,
      'select',
      { attributes: { 'aria-label': 'IK solver type' } },
      ...IK_SOLVER_TYPE_NAMES.map(type => createElement(documentReference, 'option', { value: type, textContent: type })),
    );
    solverTypeSelect.value = IK_SOLVER_TYPE_NAMES[0];
    const addSolverButton = createElement(documentReference, 'button', { type: 'button', textContent: 'Add IK' });
    addSolverButton.addEventListener('click', () => {
      run(() => {
        const current = controller.exportRecipe();
        const boneNodes = (current.nodes ?? []).map(candidate => candidate.id);
        const chain = solverTypeSelect.value === 'two-bone' ? boneNodes.slice(0, 3) : [nodeId ?? boneNodes[0]].filter(Boolean);
        const solver = createDefaultIkSolver(solverTypeSelect.value, chain, [0, 1, 2], 1);
        const nextMotion = baseMotion(current);
        nextMotion.ik = [...(nextMotion.ik ?? []), solver];
        applyMotion(nextMotion);
      });
    });

    const rows = solvers.map((solver, index) => {
      const enabled = (typeof solver.weight === 'number' ? solver.weight : 1) > 0;
      const toggleButton = createElement(documentReference, 'button', {
        type: 'button',
        textContent: enabled ? 'Active' : 'Muted',
        attributes: { 'aria-label': `Toggle ${solver.type} IK`, 'aria-pressed': enabled ? 'true' : 'false' },
      });
      toggleButton.addEventListener('click', () => {
        run(() => {
          const current = controller.exportRecipe();
          const nextMotion = baseMotion(current);
          nextMotion.ik = current.motion.ik.map((candidate, candidateIndex) => (
            candidateIndex === index ? { ...candidate, weight: enabled ? 0 : 1 } : candidate
          ));
          applyMotion(nextMotion);
        });
      });
      const removeButton = createElement(documentReference, 'button', {
        type: 'button',
        textContent: 'Remove',
        attributes: { 'aria-label': `Remove ${solver.type} IK` },
      });
      removeButton.addEventListener('click', () => {
        run(() => {
          const current = controller.exportRecipe();
          const nextMotion = baseMotion(current);
          const nextIk = current.motion.ik.filter((_, candidateIndex) => candidateIndex !== index);
          if (nextIk.length === 0) {
            delete nextMotion.ik;
          } else {
            nextMotion.ik = nextIk;
          }
          applyMotion(nextMotion);
        });
      });
      const solverTargets = solver.joints?.join(', ') ?? solver.joint ?? solver.chain?.join(', ') ?? [solver.root, solver.middle, solver.end].filter(Boolean).join(', ');
      return createElement(
        documentReference,
        'div',
        { className: 'crucible-studio-sim-row' },
        createElement(documentReference, 'span', { textContent: `${solver.type} (${solverTargets})` }),
        toggleButton,
        removeButton,
      );
    });

    return cardShell(
      'IK Solvers',
      'handle',
      () => run(() => {
        const nextMotion = baseMotion(controller.exportRecipe());
        delete nextMotion.ik;
        applyMotion(nextMotion);
      }),
      createElement(documentReference, 'div', { className: 'crucible-studio-sim-sublist' }, ...rows),
      createElement(documentReference, 'div', { className: 'crucible-studio-sim-actions' }, solverTypeSelect, addSolverButton),
    );
  }

  function renderSpringBonesCard(recipe) {
    const chains = recipe.motion?.springs?.chains ?? [];
    const rows = chains.map((chain, index) => {
      const stiffnessInput = createElement(documentReference, 'input', {
        type: 'number',
        min: '0',
        max: '4',
        step: '0.1',
        value: String(chain.stiffness ?? 1),
        attributes: { 'aria-label': `Spring chain ${index + 1} stiffness` },
      });
      stiffnessInput.addEventListener('change', () => {
        run(() => {
          const current = controller.exportRecipe();
          const nextMotion = baseMotion(current);
          nextMotion.springs = {
            ...current.motion.springs,
            chains: current.motion.springs.chains.map((candidate, candidateIndex) => (
              candidateIndex === index ? { ...candidate, stiffness: Number(stiffnessInput.value) } : candidate
            )),
          };
          applyMotion(nextMotion);
        });
      });
      return createElement(
        documentReference,
        'div',
        { className: 'crucible-studio-sim-row' },
        createElement(documentReference, 'span', { textContent: chain.bones.join(' > ') }),
        stiffnessInput,
      );
    });
    return cardShell(
      'Spring Bones',
      'link',
      () => run(() => {
        const nextMotion = baseMotion(controller.exportRecipe());
        delete nextMotion.springs;
        applyMotion(nextMotion);
      }),
      createElement(documentReference, 'div', { className: 'crucible-studio-sim-sublist' }, ...rows),
    );
  }

  function renderShapeKeysCard(recipe, nodeId, geometry) {
    const keys = geometry.shapeKeys ?? [];
    const sliderRows = keys.map((shapeKey, index) => {
      const value = shapeKey.value ?? 0;
      const slider = createElement(documentReference, 'input', {
        type: 'range',
        min: '0',
        max: '1',
        step: '0.01',
        value: String(value),
        attributes: { 'aria-label': `Shape key ${shapeKey.name}` },
      });
      const output = createElement(documentReference, 'output', { textContent: value.toFixed(2) });
      slider.addEventListener('input', () => {
        const weight = Number(slider.value);
        output.textContent = weight.toFixed(2);
        run(() => {
          const nextRecipe = structuredClone(controller.exportRecipe());
          const targetGeometry = nextRecipe.geometries.find(candidate => candidate.id === geometry.id);
          targetGeometry.shapeKeys[index].value = weight;
          controller.loadRecipe(nextRecipe, { label: `Shape key ${shapeKey.name}` });
        });
      });
      const keyButton = createElement(documentReference, 'button', {
        type: 'button',
        textContent: 'Key',
        attributes: { 'aria-label': `Key shape key ${shapeKey.name}` },
      });
      keyButton.addEventListener('click', () => {
        run(() => {
          controller.toggleChannelKeyframe({ kind: 'morph', id: shapeKey.name, property: 'weight' }, Number(slider.value));
          announce(`Toggled key for shape key ${shapeKey.name}`);
        });
      });
      return createElement(
        documentReference,
        'div',
        { className: 'crucible-studio-sim-slider-row' },
        createElement(documentReference, 'span', { textContent: shapeKey.name }),
        slider,
        output,
        keyButton,
      );
    });

    const addKeyButton = createElement(documentReference, 'button', {
      type: 'button',
      textContent: `Add shape key (${keys.length}/${MAX_SHAPE_KEYS})`,
      disabled: keys.length >= MAX_SHAPE_KEYS,
    });
    addKeyButton.addEventListener('click', () => addComponent('shape-keys'));

    return cardShell(
      'Shape Keys',
      'keyframe',
      () => run(() => {
        const nextRecipe = structuredClone(controller.exportRecipe());
        const targetGeometry = nextRecipe.geometries.find(candidate => candidate.id === geometry.id);
        delete targetGeometry.shapeKeys;
        controller.loadRecipe(nextRecipe, { label: 'Clear shape keys' });
      }),
      createElement(documentReference, 'div', { className: 'crucible-studio-sim-sublist' }, ...sliderRows),
      addKeyButton,
    );
  }

  function renderFacialCard() {
    const expressionSelect = createElement(
      documentReference,
      'select',
      { attributes: { 'aria-label': 'ARKit expression preset' } },
      ...ARKIT_EXPRESSION_NAMES.map(name => createElement(documentReference, 'option', { value: name, textContent: name })),
    );
    expressionSelect.value = ARKIT_EXPRESSION_NAMES[0];
    function applyFacePreset(facePatch, announcementText) {
      run(() => {
        const current = controller.exportRecipe();
        const nextMotion = baseMotion(current);
        nextMotion.tracks = (nextMotion.tracks ?? []).filter(track => track.kind !== 'morph');
        nextMotion.face = facePatch;
        applyMotion(nextMotion);
        announce(announcementText);
      });
    }

    const applyExpressionButton = createElement(documentReference, 'button', { type: 'button', textContent: 'Apply expression' });
    applyExpressionButton.addEventListener('click', () => {
      applyFacePreset(
        { expressions: [{ time: controller.motionTime, name: expressionSelect.value, weight: 0.8 }] },
        `Applied facial expression ${expressionSelect.value}`,
      );
    });

    const visemeSelect = createElement(
      documentReference,
      'select',
      { attributes: { 'aria-label': 'Viseme preset' } },
      ...VISEME_NAMES.map(name => createElement(documentReference, 'option', { value: name, textContent: name })),
    );
    visemeSelect.value = VISEME_NAMES[0];
    const applyVisemeButton = createElement(documentReference, 'button', { type: 'button', textContent: 'Trigger viseme' });
    applyVisemeButton.addEventListener('click', () => {
      applyFacePreset(
        { visemes: { phonemes: [{ time: controller.motionTime, phoneme: visemeSelect.value }] } },
        `Triggered viseme ${visemeSelect.value}`,
      );
    });

    const blinkButton = createElement(documentReference, 'button', { type: 'button', textContent: 'Add auto-blink' });
    blinkButton.addEventListener('click', () => {
      applyFacePreset(
        { blink: { interval: 3.5, jitter: 0.4, seed: 7 } },
        'Added auto-blink track',
      );
    });

    return cardShell(
      'Facial & Visemes',
      'account',
      () => {
        expandedFaceCard = false;
        sync();
      },
      fieldRow('Expression', expressionSelect),
      fieldRow('Viseme', visemeSelect),
      createElement(documentReference, 'div', { className: 'crucible-studio-sim-actions' }, applyExpressionButton, applyVisemeButton, blinkButton),
    );
  }

  function sync() {
    const recipe = controller.exportRecipe();
    const nodeId = controller.selectedNodeId;
    const { geometry } = nodeId ? findNodeGeometry(recipe, nodeId) : { geometry: null };
    const cards = [];

    const bodyIndex = nodeId ? (recipe.physics?.bodies ?? []).findIndex(body => body.node === nodeId) : -1;
    if (bodyIndex >= 0) {
      cards.push(renderRigidBodyCard(recipe, nodeId, bodyIndex));
    }
    if ((recipe.physics?.fields?.length ?? 0) > 0) {
      cards.push(renderForceFieldsCard(recipe));
    }
    const sheetIndex = nodeId ? (recipe.cloth?.sheets ?? []).findIndex(sheet => sheet.node === nodeId) : -1;
    if (sheetIndex >= 0) {
      cards.push(renderClothOrSoftBodyCard(recipe, sheetIndex));
    }
    const particleIndex = nodeId ? (recipe.particles?.systems ?? []).findIndex(system => system.node === nodeId) : -1;
    if (particleIndex >= 0) {
      cards.push(renderParticlesCard(recipe, nodeId, particleIndex));
    }
    const volumeIndex = (recipe.environment?.localVolumes?.length ?? 0) > 0 ? 0 : -1;
    if (volumeIndex >= 0) {
      cards.push(renderGasCard(recipe, volumeIndex));
    }
    const oceanIndex = geometry?.type === 'mesh' ? (geometry.stack ?? []).findIndex(step => step.op === 'ocean') : -1;
    if (oceanIndex >= 0) {
      cards.push(renderOceanCard(recipe, nodeId, geometry, oceanIndex));
    }
    if ((recipe.armatures?.length ?? 0) > 0) {
      cards.push(renderArmatureCard(recipe));
    }
    if ((recipe.motion?.ik?.length ?? 0) > 0) {
      cards.push(renderIkCard(recipe, nodeId));
    }
    if ((recipe.motion?.springs?.chains?.length ?? 0) > 0) {
      cards.push(renderSpringBonesCard(recipe));
    }
    if (geometry?.type === 'mesh' && (geometry.shapeKeys?.length ?? 0) > 0) {
      cards.push(renderShapeKeysCard(recipe, nodeId, geometry));
    }
    if (expandedFaceCard) {
      cards.push(renderFacialCard());
    }

    hairCardShown = particleIndex >= 0 && recipe.particles.systems[particleIndex].type === 'hair';
    if (!hairCardShown) groom?.brush.disarm();
    else if (groom?.brush.state.armed) groom.brush.attach(element, sync);
    emptyElement.hidden = cards.length > 0;
    cardsElement.hidden = cards.length === 0;
    cardsElement.replaceChildren(...cards);
  }

  return {
    element,
    sync,
    dispose: () => {
      disposed = true;
      groom?.brush.dispose();
    },
    whenReady: () => armatureUiLoading,
    isPopoverOpen: () => popoverOpen,
    setPopoverOpen,
  };
}

if (!hasStudioTab('sim-rig')) {
  registerStudioTab({
    id: 'sim-rig',
    label: 'Physics & Rig',
    icon: 'settings',
    order: 38,
    workspaces: everyPropertyWorkspace('sim-rig', 38),
    bodyClassName: 'crucible-studio-panel-body crucible-studio-sim-rig-body',
    createPanel: ({ documentReference, controller, announce, builders, getRenderer }) => createSimRigPanel({
      documentReference,
      controller,
      announce,
      builders,
      getRenderer,
    }),
  });
}
