// The Jolt engine adapter for the live physics runtime (physics-runtime.js). Jolt is JoltPhysics built to wasm by the
// `jolt-physics` package, an optional peer dependency: nothing in the core imports it. The adapter has the same shape as
// `rapierAdapter` and passes the same runtime tests, so a game picks an engine with `createPhysicsSystem(definition,
// { adapter: joltAdapter })`. See docs/physics-runtime.md for what it supports.
import { evaluateForceFields } from './force-fields.js';
import { GENERIC_JOINT_AXES, principalAxisIndex } from './physics-joint-axes.js';

export const JOLT_ADAPTER_LIMITS = Object.freeze({
  maximumCollisionLayers: 256,
  maximumOverlaps: 1024,
});

const MAX_CONVEX_RADIUS = 0.05;
const SUPPORTED_SHAPES = ['ball', 'cuboid', 'capsule', 'cylinder', 'cone', 'convexHull'];
// A compound body is several colliders on one body; the baked path allows the same number.
const MAX_COMPOUND_COLLIDERS = 16;
const INSTALL_HINT = 'Install it with `npm install jolt-physics`, or build the system with rapierAdapter.';

let joltPromise;
let joltModule;

/**
 * Load the Jolt wasm module once. A page that ships its own copy passes `moduleUrl`, the absolute URL of
 * jolt-physics.wasm.js; that file fetches the .wasm file next to it, so nothing loads from another origin.
 */
export function loadJoltEngine({ moduleUrl } = {}) {
  joltPromise ??= (moduleUrl === undefined ? import('jolt-physics') : import(/* @vite-ignore */ moduleUrl)).then(async module => {
    joltModule = await (module.default ?? module)();
    return joltModule;
  }, error => {
    joltPromise = undefined;
    throw new Error(`The jolt adapter needs the "jolt-physics" package, which failed to load: ${error.message}. ${INSTALL_HINT}`);
  });
  return joltPromise;
}

function requireJolt() {
  if (!joltModule) throw new Error('The jolt engine is not loaded. Await loadJoltEngine(), or create the system with createPhysicsSystem, which does it.');
  return joltModule;
}

// Rapier and Jolt both collide two colliders when each one's group is in the other's mask. Jolt keys that on an
// object layer, so every distinct (groups, mask, sensor) triple becomes one layer.
function collectCollisionLayers(prepared) {
  const layers = [];
  const layerOfCollider = prepared.colliders.map(collider => {
    const sensor = collider.sensor === true;
    let index = layers.findIndex(layer => layer.groups === collider.groups && layer.mask === collider.mask && layer.sensor === sensor);
    if (index < 0) {
      index = layers.length;
      layers.push({ groups: collider.groups, mask: collider.mask, sensor });
    }
    return index;
  });
  if (layers.length > JOLT_ADAPTER_LIMITS.maximumCollisionLayers) {
    throw new RangeError(`The jolt adapter supports at most ${JOLT_ADAPTER_LIMITS.maximumCollisionLayers} distinct collision group and mask combinations, got ${layers.length}. Reuse the same groups and mask values across colliders.`);
  }
  return { layers, layerOfCollider };
}

function validateSupported(prepared) {
  const colliderCount = new Array(prepared.bodies.length).fill(0);
  for (const collider of prepared.colliders) {
    if (!SUPPORTED_SHAPES.includes(collider.shape)) {
      throw new TypeError(`The jolt adapter supports ${SUPPORTED_SHAPES.join(', ')} colliders; collider "${collider.name}" is ${collider.shape}. Use one of those shapes or rapierAdapter.`);
    }
    colliderCount[collider.body] += 1;
  }
  colliderCount.forEach((count, bodyIndex) => {
    const body = prepared.bodies[bodyIndex];
    if (body.enabled === false) {
      throw new TypeError(`The jolt adapter cannot start a body disabled; body "${body.name}" has enabled: false. Leave enabled out so the body starts active, or create the system with rapierAdapter.`);
    }
    if (count > MAX_COMPOUND_COLLIDERS) {
      throw new RangeError(`The jolt adapter takes at most ${MAX_COMPOUND_COLLIDERS} colliders per body; body "${body.name}" has ${count}. Merge colliders or split the body.`);
    }
    if (count === 0 && body.type === 'dynamic') {
      throw new TypeError(`A dynamic body needs a collider for the jolt adapter; body "${body.name}" has none.`);
    }
  });
}

const X_AXIS = [1, 0, 0];
const Y_AXIS = [0, 1, 0];
const IDENTITY_ROTATION = [0, 0, 0, 1];

// The frame a revolute, prismatic or generic joint shares on both bodies: +X is the joint axis, and +Y follows the
// shortest turn from the X axis onto it (the frame Rapier builds), so both engines free the same lines and planes.
// The same shortest-turn rule as gl-matrix quat.rotationTo, written out so this entry does not bundle gl-matrix.
function axisFrame(axis) {
  const [x, y, z] = axis;
  const dot = x;
  if (dot > 0.999999) return [0, 0, 0, 1];
  if (dot < -0.999999) {
    const turnAround = Math.hypot(z, y) > 1e-6 ? normalizeVector([0, -z, y]) : [0, 0, 1];
    return [...turnAround, 0];
  }
  return normalizeVector([0, -z, y, 1 + dot]);
}

function normalizeVector(vector) {
  const length = Math.hypot(...vector);
  return vector.map(component => component / length);
}


function multiplyQuaternions(a, b) {
  const [ax, ay, az, aw] = a;
  const [bx, by, bz, bw] = b;
  return [
    ax * bw + aw * bx + ay * bz - az * by,
    ay * bw + aw * by + az * bx - ax * bz,
    az * bw + aw * bz + ax * by - ay * bx,
    aw * bw - ax * bx - ay * by - az * bz,
  ];
}

function rotateByQuaternion(vector, rotation) {
  const [x, y, z] = vector;
  const [qx, qy, qz, qw] = rotation;
  const crossX = qy * z - qz * y;
  const crossY = qz * x - qx * z;
  const crossZ = qx * y - qy * x;
  const doubleCrossX = qy * crossZ - qz * crossY;
  const doubleCrossY = qz * crossX - qx * crossZ;
  const doubleCrossZ = qx * crossY - qy * crossX;
  return [
    x + 2 * (qw * crossX + doubleCrossX),
    y + 2 * (qw * crossY + doubleCrossY),
    z + 2 * (qw * crossZ + doubleCrossZ),
  ];
}

function createJoltWorld(prepared) {
  const Jolt = requireJolt();
  validateSupported(prepared);
  const { layers, layerOfCollider } = collectCollisionLayers(prepared);
  const owned = [];
  const own = object => {
    owned.push(object);
    return object;
  };

  const layerCount = Math.max(1, layers.length);
  const pairFilter = new Jolt.ObjectLayerPairFilterTable(layerCount);
  layers.forEach((first, firstIndex) => {
    layers.forEach((second, secondIndex) => {
      if ((first.groups & second.mask) !== 0 && (second.groups & first.mask) !== 0) pairFilter.EnableCollision(firstIndex, secondIndex);
    });
  });
  const broadPhaseLayers = new Jolt.BroadPhaseLayerInterfaceTable(layerCount, 1);
  const broadPhaseLayer = own(new Jolt.BroadPhaseLayer(0));
  for (let layerIndex = 0; layerIndex < layerCount; layerIndex++) broadPhaseLayers.MapObjectToBroadPhaseLayer(layerIndex, broadPhaseLayer);
  // The Jolt interface takes over the three layer objects above; destroying them again crashes the module.
  const settings = own(new Jolt.JoltSettings());
  settings.mObjectLayerPairFilter = pairFilter;
  settings.mBroadPhaseLayerInterface = broadPhaseLayers;
  settings.mObjectVsBroadPhaseLayerFilter = new Jolt.ObjectVsBroadPhaseLayerFilterTable(broadPhaseLayers, 1, pairFilter, layerCount);
  settings.mMaxBodies = Math.max(1024, prepared.bodies.length);

  if (prepared.substeps !== 1) {
    throw new TypeError(`substeps ${prepared.substeps}: the Jolt adapter steps once per tick; use the Rapier adapter, or leave substeps out`);
  }
  if (prepared.colliders.some(collider => collider.margin)) {
    throw new TypeError('collider margin: the Jolt adapter has no contact skin; use the Rapier adapter, or leave margin out');
  }
  const controlled = prepared.joints.find(joint => joint.axisControls);
  if (controlled) {
    throw new TypeError(`joint ${controlled.name}: the Jolt adapter does not build per-axis limits, motors or springs (axisControls); use the Rapier adapter, or a prismatic or revolute joint`);
  }
  const jolt = new Jolt.JoltInterface(settings);
  const physicsSystem = jolt.GetPhysicsSystem();
  const bodyInterface = physicsSystem.GetBodyInterface();
  const physicsSettings = physicsSystem.GetPhysicsSettings();
  physicsSettings.mNumVelocitySteps = prepared.solverIterations;
  physicsSystem.SetPhysicsSettings(physicsSettings);
  const scratchVector = own(new Jolt.Vec3());
  const scratchPosition = own(new Jolt.RVec3());
  const scratchRotation = own(new Jolt.Quat());
  scratchVector.Set(...prepared.gravity);
  physicsSystem.SetGravity(scratchVector);

  // Jolt keeps joined bodies colliding unless a group filter says otherwise; Rapier skips them unless contactsEnabled.
  let groupFilter;
  const silencedJoints = prepared.joints.filter(joint => !joint.contactsEnabled);
  if (silencedJoints.length) {
    // Reference counted: the bodies' collision groups hold it, so destroying it here as well would free it twice.
    groupFilter = new Jolt.GroupFilterTable(prepared.bodies.length);
    for (const joint of silencedJoints) groupFilter.DisableCollision(joint.bodyA, joint.bodyB);
  }
  const constraints = [];
  const bodies = [];
  const bodyIds = [];
  const colliderOfBodyIndex = new Map();
  const bodyOfIdIndex = new Map();
  // A compound body lists several colliders; the first one stands for the body in events, rays and overlaps.
  const collidersOfBody = prepared.bodies.map(() => []);
  prepared.colliders.forEach((collider, colliderIndex) => {
    collidersOfBody[collider.body].push(colliderIndex);
  });

  const motionTypes = { dynamic: Jolt.EMotionType_Dynamic, fixed: Jolt.EMotionType_Static, kinematic: Jolt.EMotionType_Kinematic };

  function createShapeSettings(collider) {
    let shapeSettings;
    if (collider.shape === 'ball') {
      shapeSettings = new Jolt.SphereShapeSettings(collider.radius);
    } else if (collider.shape === 'cuboid') {
      const halfExtents = own(new Jolt.Vec3(...collider.halfExtents));
      shapeSettings = new Jolt.BoxShapeSettings(halfExtents, Math.min(MAX_CONVEX_RADIUS, ...collider.halfExtents) * 0.5);
    } else if (collider.shape === 'capsule') {
      shapeSettings = new Jolt.CapsuleShapeSettings(collider.halfHeight, collider.radius);
    } else if (collider.shape === 'cylinder') {
      shapeSettings = new Jolt.CylinderShapeSettings(collider.halfHeight, collider.radius, Math.min(MAX_CONVEX_RADIUS, collider.halfHeight, collider.radius) * 0.5);
    } else if (collider.shape === 'cone') {
      // Rapier's cone has its apex at +Y; Jolt has no cone, so a tapered cylinder with a zero top radius stands in for it.
      shapeSettings = new Jolt.TaperedCylinderShapeSettings(collider.halfHeight, 0, collider.radius, 0);
    } else {
      shapeSettings = new Jolt.ConvexHullShapeSettings();
      for (let index = 0; index < collider.points.length; index += 3) {
        shapeSettings.mPoints.push_back(own(new Jolt.Vec3(collider.points[index], collider.points[index + 1], collider.points[index + 2])));
      }
    }
    if (collider.density !== undefined) shapeSettings.mDensity = collider.density;
    const hasOffset = collider.translation.some(component => component !== 0) || collider.rotation.some((component, axis) => component !== [0, 0, 0, 1][axis]);
    if (!hasOffset) return shapeSettings;
    const offset = new Jolt.Vec3(...collider.translation);
    const rotation = new Jolt.Quat(...collider.rotation);
    own(offset);
    own(rotation);
    return new Jolt.RotatedTranslatedShapeSettings(offset, rotation, shapeSettings);
  }

  function createShape(colliderIndices) {
    const colliders = colliderIndices.map(colliderIndex => prepared.colliders[colliderIndex]);
    let shapeSettings;
    if (colliders.length === 1) {
      shapeSettings = createShapeSettings(colliders[0]);
    } else {
      // Each part carries its own offset inside its settings, so the compound places every part at the origin.
      shapeSettings = new Jolt.StaticCompoundShapeSettings();
      const origin = own(new Jolt.Vec3(0, 0, 0));
      const identity = own(new Jolt.Quat(0, 0, 0, 1));
      for (const collider of colliders) shapeSettings.AddShape(origin, identity, createShapeSettings(collider), 0);
    }
    const shapeResult = shapeSettings.Create();
    if (shapeResult.HasError()) {
      throw new RangeError(`Collider "${colliders[0].name}" could not be built by jolt: ${shapeResult.GetError().c_str()}. Convex hull points must span a volume.`);
    }
    return shapeResult.Get();
  }

  function freeWorld() {
    for (const constraint of constraints) physicsSystem.RemoveConstraint(constraint);
    for (const bodyId of bodyIds) {
      bodyInterface.RemoveBody(bodyId);
      bodyInterface.DestroyBody(bodyId);
    }
    Jolt.destroy(jolt);
    for (const object of owned.reverse()) Jolt.destroy(object);
  }

  function addBody(body, bodyIndex) {
    const colliderIndices = collidersOfBody[bodyIndex];
    const colliderIndex = colliderIndices.length ? colliderIndices[0] : -1;
    const collider = colliderIndex >= 0 ? prepared.colliders[colliderIndex] : undefined;
    let shape;
    if (collider) {
      shape = createShape(colliderIndices);
    } else {
      shape = new Jolt.EmptyShapeSettings().Create().Get();
    }
    const position = new Jolt.RVec3(...body.translation);
    const rotation = new Jolt.Quat(...body.rotation);
    const creation = new Jolt.BodyCreationSettings(shape, position, rotation, motionTypes[body.type], collider ? layerOfCollider[colliderIndex] : 0);
    own(position);
    own(rotation);
    own(creation);
    if (groupFilter) creation.mCollisionGroup = own(new Jolt.CollisionGroup(groupFilter, 0, bodyIndex));
    if (collider) {
      creation.mIsSensor = collider.sensor === true;
      creation.mFriction = collider.friction;
      creation.mRestitution = collider.restitution;
      if (collider.mass !== undefined && body.type === 'dynamic') {
        creation.mOverrideMassProperties = Jolt.EOverrideMassProperties_CalculateInertia;
        creation.mMassPropertiesOverride.mMass = colliderIndices.reduce((total, index) => total + prepared.colliders[index].mass, 0);
      }
    }
    if (body.lockTranslation?.some(Boolean) || body.lockRotation?.some(Boolean)) {
      throw new TypeError(`body ${body.name}: the Jolt adapter does not lock translation or rotation axes; use the Rapier adapter, or a prismatic or revolute joint to a fixed body`);
    }
    if (body.type === 'dynamic') {
      scratchVector.Set(...body.linearVelocity);
      creation.mLinearVelocity = scratchVector;
      scratchVector.Set(...body.angularVelocity);
      creation.mAngularVelocity = scratchVector;
      creation.mLinearDamping = body.linearDamping;
      creation.mAngularDamping = body.angularDamping;
      creation.mGravityFactor = body.gravityScale;
      creation.mAllowSleeping = body.canSleep;
      if (body.ccd) creation.mMotionQuality = Jolt.EMotionQuality_LinearCast;
    }
    const created = bodyInterface.CreateBody(creation);
    bodyInterface.AddBody(created.GetID(), Jolt.EActivation_Activate);
    bodies.push(created);
    bodyIds.push(created.GetID());
    bodyOfIdIndex.set(created.GetID().GetIndex(), created);
    if (collider) colliderOfBodyIndex.set(created.GetID().GetIndex(), colliderIndex);
  }

  // Joints are built from the bodies' start poses: each anchor and axis goes to world space, so it keeps the meaning it
  // has on Rapier, local to its own body.
  function worldPoint(bodyIndex, anchor) {
    const body = prepared.bodies[bodyIndex];
    const rotated = rotateByQuaternion(anchor, body.rotation);
    return rotated.map((component, index) => component + body.translation[index]);
  }

  function worldDirection(bodyIndex, frame, direction) {
    const rotation = multiplyQuaternions(prepared.bodies[bodyIndex].rotation, frame);
    return rotateByQuaternion(direction, rotation);
  }

  function asPoint(vector) {
    scratchPosition.Set(...vector);
    return scratchPosition;
  }

  function asDirection(vector) {
    scratchVector.Set(...vector);
    return scratchVector;
  }

  // Both bodies' anchors and frames, written under the field names each Jolt settings class uses.
  function placeJoint(settings, joint, fieldNames, frame) {
    const [pointA, xA, yA, pointB, xB, yB] = fieldNames;
    const frameA = frame ?? joint.frameA;
    const frameB = frame ?? joint.frameB;
    settings.mSpace = Jolt.EConstraintSpace_WorldSpace;
    settings[pointA] = asPoint(worldPoint(joint.bodyA, joint.anchorA));
    settings[xA] = asDirection(worldDirection(joint.bodyA, frameA, X_AXIS));
    settings[yA] = asDirection(worldDirection(joint.bodyA, frameA, Y_AXIS));
    settings[pointB] = asPoint(worldPoint(joint.bodyB, joint.anchorB));
    settings[xB] = asDirection(worldDirection(joint.bodyB, frameB, X_AXIS));
    settings[yB] = asDirection(worldDirection(joint.bodyB, frameB, Y_AXIS));
  }

  function configureMotorSettings(motorSettings, motor) {
    const spring = motorSettings.mSpringSettings;
    spring.mMode = Jolt.ESpringMode_StiffnessAndDamping;
    spring.mStiffness = motor.stiffness;
    spring.mDamping = motor.damping;
    motorSettings.mMinForceLimit = -motor.maxForce;
    motorSettings.mMaxForceLimit = motor.maxForce;
    motorSettings.mMinTorqueLimit = -motor.maxForce;
    motorSettings.mMaxTorqueLimit = motor.maxForce;
  }

  function createFixed(joint) {
    const settings = own(new Jolt.FixedConstraintSettings());
    settings.mAutoDetectPoint = false;
    placeJoint(settings, joint, ['mPoint1', 'mAxisX1', 'mAxisY1', 'mPoint2', 'mAxisX2', 'mAxisY2']);
    return { settings };
  }

  function createPoint(joint) {
    const settings = own(new Jolt.PointConstraintSettings());
    settings.mSpace = Jolt.EConstraintSpace_WorldSpace;
    settings.mPoint1 = asPoint(worldPoint(joint.bodyA, joint.anchorA));
    settings.mPoint2 = asPoint(worldPoint(joint.bodyB, joint.anchorB));
    return { settings };
  }

  function createHinge(joint) {
    const settings = own(new Jolt.HingeConstraintSettings());
    placeJoint(settings, joint, ['mPoint1', 'mHingeAxis1', 'mNormalAxis1', 'mPoint2', 'mHingeAxis2', 'mNormalAxis2'], axisFrame(joint.axis));
    if (joint.limits) {
      settings.mLimitsMin = joint.limits[0];
      settings.mLimitsMax = joint.limits[1];
    }
    if (joint.motor) configureMotorSettings(settings.mMotorSettings, joint.motor);
    const setup = constraint => {
      if (!joint.motor) return;
      const hinge = Jolt.castObject(constraint, Jolt.HingeConstraint);
      const position = joint.motor.mode === 'position';
      hinge.SetMotorState(position ? Jolt.EMotorState_Position : Jolt.EMotorState_Velocity);
      if (position) hinge.SetTargetAngle(joint.motor.target);
      else hinge.SetTargetAngularVelocity(joint.motor.target);
    };
    return { settings, setup };
  }

  function createSlider(joint) {
    const settings = own(new Jolt.SliderConstraintSettings());
    settings.mAutoDetectPoint = false;
    placeJoint(settings, joint, ['mPoint1', 'mSliderAxis1', 'mNormalAxis1', 'mPoint2', 'mSliderAxis2', 'mNormalAxis2'], axisFrame(joint.axis));
    if (joint.limits) {
      settings.mLimitsMin = joint.limits[0];
      settings.mLimitsMax = joint.limits[1];
    }
    if (joint.motor) configureMotorSettings(settings.mMotorSettings, joint.motor);
    const setup = constraint => {
      if (!joint.motor) return;
      const slider = Jolt.castObject(constraint, Jolt.SliderConstraint);
      const position = joint.motor.mode === 'position';
      slider.SetMotorState(position ? Jolt.EMotorState_Position : Jolt.EMotorState_Velocity);
      if (position) slider.SetTargetPosition(joint.motor.target);
      else slider.SetTargetVelocity(joint.motor.target);
    };
    return { settings, setup };
  }

  // A spring is a distance joint whose minimum and maximum are both the rest length, softened by spring settings.
  function createSpring(joint) {
    const settings = own(new Jolt.DistanceConstraintSettings());
    settings.mSpace = Jolt.EConstraintSpace_WorldSpace;
    settings.mPoint1 = asPoint(worldPoint(joint.bodyA, joint.anchorA));
    settings.mPoint2 = asPoint(worldPoint(joint.bodyB, joint.anchorB));
    settings.mMinDistance = joint.restLength;
    settings.mMaxDistance = joint.restLength;
    const spring = settings.mLimitsSpringSettings;
    spring.mMode = Jolt.ESpringMode_StiffnessAndDamping;
    spring.mStiffness = joint.stiffness;
    spring.mDamping = joint.damping;
    return { settings };
  }

  // Twist about the joint axis is limited to [twistMin, twistMax] and the two swing rotations to +-coneAngle, each as its own
  // Euler angle: a box-shaped cone, close to a true cone for small angles.
  function limitBall(settings, joint, axisIds) {
    const twistIndex = principalAxisIndex(joint.axis);
    for (let index = 0; index < 3; index++) {
      const twist = index === twistIndex;
      settings.SetLimitedAxis(axisIds[3 + index], twist ? joint.twistMin : -joint.coneAngle, twist ? joint.twistMax : joint.coneAngle);
    }
    return settings;
  }

  // A six degree of freedom joint with every axis locked except the free ones. A spherical joint with a motor uses it
  // too: its three rotations are free and the motor drives the one the joint axis names.
  function createSixDegrees(joint) {
    const settings = own(new Jolt.SixDOFConstraintSettings());
    const generic = joint.type === 'generic';
    placeJoint(settings, joint, ['mPosition1', 'mAxisX1', 'mAxisY1', 'mPosition2', 'mAxisX2', 'mAxisY2'], generic ? axisFrame(joint.axis) : IDENTITY_ROTATION);
    const axisIds = [Jolt.SixDOFConstraintSettings_EAxis_TranslationX, Jolt.SixDOFConstraintSettings_EAxis_TranslationY, Jolt.SixDOFConstraintSettings_EAxis_TranslationZ, Jolt.SixDOFConstraintSettings_EAxis_RotationX, Jolt.SixDOFConstraintSettings_EAxis_RotationY, Jolt.SixDOFConstraintSettings_EAxis_RotationZ];
    const freeAxes = generic ? joint.free : ['angX', 'angY', 'angZ'];
    GENERIC_JOINT_AXES.forEach((name, index) => {
      if (freeAxes.includes(name)) settings.MakeFreeAxis(axisIds[index]);
      else settings.MakeFixedAxis(axisIds[index]);
    });
    if (joint.coneAngle !== undefined) return { settings: limitBall(settings, joint, axisIds) };
    if (generic || !joint.motor) return { settings };
    const axisIndex = principalAxisIndex(joint.axis);
    const motorAxis = axisIds[3 + axisIndex];
    configureMotorSettings(settings.get_mMotorSettings(motorAxis), joint.motor);
    const setup = constraint => {
      const sixDegrees = Jolt.castObject(constraint, Jolt.SixDOFConstraint);
      if (joint.motor.mode === 'position') {
        const half = joint.motor.target / 2;
        const orientation = [0, 0, 0, Math.cos(half)];
        orientation[axisIndex] = Math.sin(half);
        scratchRotation.Set(...orientation);
        sixDegrees.SetTargetOrientationCS(scratchRotation);
        sixDegrees.SetMotorState(motorAxis, Jolt.EMotorState_Position);
      } else {
        const velocity = [0, 0, 0];
        velocity[axisIndex] = joint.motor.target;
        sixDegrees.SetTargetAngularVelocityCS(asDirection(velocity));
        sixDegrees.SetMotorState(motorAxis, Jolt.EMotorState_Velocity);
      }
    };
    return { settings, setup };
  }

  // breakImpulse is not built: the live runtime breaks no joint on any engine (docs/physics.md).
  function addJoint(joint) {
    let built;
    if (joint.type === 'fixed') built = createFixed(joint);
    else if (joint.type === 'revolute') built = createHinge(joint);
    else if (joint.type === 'prismatic') built = createSlider(joint);
    else if (joint.type === 'spring') built = createSpring(joint);
    else if (joint.type === 'generic' || joint.motor || joint.coneAngle !== undefined) built = createSixDegrees(joint);
    else built = createPoint(joint);
    const constraint = built.settings.Create(bodies[joint.bodyA], bodies[joint.bodyB]);
    built.setup?.(constraint);
    physicsSystem.AddConstraint(constraint);
    constraints.push(constraint);
  }

  // A throw while building must not leave the Jolt interface, bodies or owned objects alive: no caller holds the world yet.
  try {
    prepared.bodies.forEach(addBody);
    prepared.joints.forEach(addJoint);
  } catch (error) {
    freeWorld();
    throw error;
  }

  // Jolt reports a contact as removed when a body falls asleep; Rapier does not. Track which pairs are touching so a
  // sleeping body neither ends nor restarts its contact, and every adapter reports the same started and stopped pairs.
  const touchingPairs = new Set();
  const pendingEvents = [];
  const pairKey = (first, second) => (first < second ? `${first}:${second}` : `${second}:${first}`);
  const listener = own(new Jolt.ContactListenerJS());
  listener.OnContactValidate = () => Jolt.ValidateResult_AcceptAllContactsForThisBodyPair;
  listener.OnContactAdded = (firstPointer, secondPointer) => {
    const first = colliderOfBodyIndex.get(Jolt.wrapPointer(firstPointer, Jolt.Body).GetID().GetIndex());
    const second = colliderOfBodyIndex.get(Jolt.wrapPointer(secondPointer, Jolt.Body).GetID().GetIndex());
    const key = pairKey(first, second);
    if (touchingPairs.has(key)) return;
    touchingPairs.add(key);
    pendingEvents.push([first, second, true]);
  };
  listener.OnContactPersisted = () => {};
  listener.OnContactRemoved = pairPointer => {
    const pair = Jolt.wrapPointer(pairPointer, Jolt.SubShapeIDPair);
    const firstBody = bodyOfIdIndex.get(pair.GetBody1ID().GetIndex());
    const secondBody = bodyOfIdIndex.get(pair.GetBody2ID().GetIndex());
    const first = colliderOfBodyIndex.get(pair.GetBody1ID().GetIndex());
    const second = colliderOfBodyIndex.get(pair.GetBody2ID().GetIndex());
    const key = pairKey(first, second);
    const bodyFellAsleep = [firstBody, secondBody].some(body => body && !body.IsStatic() && !body.IsActive());
    if (bodyFellAsleep || !touchingPairs.has(key)) return;
    touchingPairs.delete(key);
    pendingEvents.push([first, second, false]);
  };
  physicsSystem.SetContactListener(listener);

  const kinematicTargets = new Map();
  const narrowPhaseQuery = physicsSystem.GetNarrowPhaseQuery();
  const broadPhaseFilter = own(new Jolt.BroadPhaseLayerFilter());
  const shapeFilter = own(new Jolt.ShapeFilter());
  const plainBodyFilter = own(new Jolt.BodyFilter());
  const activeQuery = { mask: 0xffff, includeSensors: false };
  const layerFilter = own(new Jolt.ObjectLayerFilterJS());
  layerFilter.ShouldCollide = layerIndex => {
    const layer = layers[layerIndex];
    return (layer.sensor ? activeQuery.includeSensors : true) && (layer.groups & activeQuery.mask) !== 0 && layer.mask !== 0;
  };
  const rayCollector = own(new Jolt.CastRayClosestHitCollisionCollector());
  const rayCastSettings = own(new Jolt.RayCastSettings());
  const shapeCollector = own(new Jolt.CastShapeClosestHitCollisionCollector());
  const shapeCastSettings = own(new Jolt.ShapeCastSettings());
  const overlapCollector = own(new Jolt.CollideShapeAllHitCollisionCollector());
  const overlapSettings = own(new Jolt.CollideShapeSettings());
  const unitScale = own(new Jolt.Vec3(1, 1, 1));
  const zeroOffset = own(new Jolt.RVec3(0, 0, 0));

  // A query shape is a short-lived reference counted Jolt shape.
  function withQueryShape(shape, action) {
    let joltShape;
    if (shape.type === 'ball') {
      joltShape = new Jolt.SphereShape(shape.radius);
    } else if (shape.type === 'capsule') {
      joltShape = new Jolt.CapsuleShape(shape.halfHeight, shape.radius);
    } else {
      const halfExtents = new Jolt.Vec3(...shape.halfExtents);
      joltShape = new Jolt.BoxShape(halfExtents, Math.min(MAX_CONVEX_RADIUS, ...shape.halfExtents) * 0.5);
      Jolt.destroy(halfExtents);
    }
    joltShape.AddRef();
    try {
      return action(joltShape);
    } finally {
      joltShape.Release();
    }
  }

  function withTransform(translation, rotation, action) {
    scratchPosition.Set(...translation);
    scratchRotation.Set(...rotation);
    const transform = Jolt.RMat44.prototype.sRotationTranslation(scratchRotation, scratchPosition);
    try {
      return action(transform);
    } finally {
      Jolt.destroy(transform);
    }
  }

  function withQueryFilters(filter, action) {
    activeQuery.mask = filter.mask;
    activeQuery.includeSensors = filter.includeSensors;
    const excluded = filter.excludeBody === undefined ? undefined : new Jolt.IgnoreSingleBodyFilter(bodyIds[filter.excludeBody]);
    try {
      return action(excluded ?? plainBodyFilter);
    } finally {
      if (excluded) Jolt.destroy(excluded);
    }
  }

  function reversedUnit(axis) {
    const length = Math.hypot(axis.GetX(), axis.GetY(), axis.GetZ());
    return [-axis.GetX() / length, -axis.GetY() / length, -axis.GetZ() / length];
  }

  return {
    step(stepSeconds, elapsedSeconds) {
      for (const [bodyIndex, target] of kinematicTargets) {
        const body = bodies[bodyIndex];
        const currentPosition = body.GetPosition();
        const currentRotation = body.GetRotation();
        scratchPosition.Set(...(target.translation ?? [currentPosition.GetX(), currentPosition.GetY(), currentPosition.GetZ()]));
        scratchRotation.Set(...(target.rotation ?? [currentRotation.GetX(), currentRotation.GetY(), currentRotation.GetZ(), currentRotation.GetW()]));
        bodyInterface.MoveKinematic(bodyIds[bodyIndex], scratchPosition, scratchRotation, stepSeconds);
      }
      const movedKinematicBodies = [...kinematicTargets.keys()];
      kinematicTargets.clear();
      if (prepared.fields.length) {
        const acceleration = [0, 0, 0];
        prepared.bodies.forEach((description, bodyIndex) => {
          if (description.type !== 'dynamic') return;
          const body = bodies[bodyIndex];
          const position = body.GetPosition();
          const velocity = body.GetLinearVelocity();
          evaluateForceFields(prepared.fields, [position.GetX(), position.GetY(), position.GetZ()], [velocity.GetX(), velocity.GetY(), velocity.GetZ()], elapsedSeconds, acceleration);
          if (!(acceleration[0] || acceleration[1] || acceleration[2])) return;
          const scale = stepSeconds / body.GetMotionProperties().GetInverseMass();
          scratchVector.Set(acceleration[0] * scale, acceleration[1] * scale, acceleration[2] * scale);
          bodyInterface.AddImpulse(bodyIds[bodyIndex], scratchVector);
        });
      }
      jolt.Step(stepSeconds, 1);
      // MoveKinematic leaves the velocity that reached the target; Rapier parks the body there, so stop it.
      scratchVector.Set(0, 0, 0);
      for (const bodyIndex of movedKinematicBodies) bodyInterface.SetLinearAndAngularVelocity(bodyIds[bodyIndex], scratchVector, scratchVector);
    },
    readPose(bodyIndex, output) {
      const position = bodies[bodyIndex].GetPosition();
      const rotation = bodies[bodyIndex].GetRotation();
      output[0] = position.GetX();
      output[1] = position.GetY();
      output[2] = position.GetZ();
      output[3] = rotation.GetX();
      output[4] = rotation.GetY();
      output[5] = rotation.GetZ();
      output[6] = rotation.GetW();
    },
    setKinematicPose(bodyIndex, translation, rotation) {
      const target = kinematicTargets.get(bodyIndex) ?? {};
      if (translation) target.translation = translation;
      if (rotation) target.rotation = rotation;
      kinematicTargets.set(bodyIndex, target);
    },
    setLinearVelocity(bodyIndex, velocity) {
      scratchVector.Set(...velocity);
      bodyInterface.SetLinearVelocity(bodyIds[bodyIndex], scratchVector);
      bodyInterface.ActivateBody(bodyIds[bodyIndex]);
    },
    applyImpulse(bodyIndex, impulse, point) {
      scratchVector.Set(...impulse);
      if (point) {
        scratchPosition.Set(...point);
        bodyInterface.AddImpulse(bodyIds[bodyIndex], scratchVector, scratchPosition);
      } else {
        bodyInterface.AddImpulse(bodyIds[bodyIndex], scratchVector);
      }
    },
    drainEvents(callback) {
      const events = pendingEvents.splice(0);
      for (const [first, second, started] of events) callback(first, second, started);
    },
    raycast(origin, direction, maxDistance, filter) {
      rayCollector.Reset();
      scratchPosition.Set(...origin);
      scratchVector.Set(direction[0] * maxDistance, direction[1] * maxDistance, direction[2] * maxDistance);
      const ray = new Jolt.RRayCast(scratchPosition, scratchVector);
      withQueryFilters(filter, bodyFilter => {
        narrowPhaseQuery.CastRay(ray, rayCastSettings, rayCollector, broadPhaseFilter, layerFilter, bodyFilter, shapeFilter);
      });
      Jolt.destroy(ray);
      if (!rayCollector.HadHit()) return null;
      const hit = rayCollector.mHit;
      const bodyIndex = hit.mBodyID.GetIndex();
      const distance = hit.mFraction * maxDistance;
      scratchPosition.Set(origin[0] + direction[0] * distance, origin[1] + direction[1] * distance, origin[2] + direction[2] * distance);
      const normal = bodyOfIdIndex.get(bodyIndex).GetWorldSpaceSurfaceNormal(hit.mSubShapeID2, scratchPosition);
      const result = { collider: colliderOfBodyIndex.get(bodyIndex), distance, normal: [normal.GetX(), normal.GetY(), normal.GetZ()] };
      Jolt.destroy(normal);
      return result;
    },
    shapeCast(shape, translation, rotation, direction, maxDistance, filter) {
      shapeCollector.Reset();
      withQueryShape(shape, joltShape => withTransform(translation, rotation, transform => {
        scratchVector.Set(direction[0] * maxDistance, direction[1] * maxDistance, direction[2] * maxDistance);
        const cast = new Jolt.RShapeCast(joltShape, unitScale, transform, scratchVector);
        withQueryFilters(filter, bodyFilter => {
          narrowPhaseQuery.CastShape(cast, shapeCastSettings, zeroOffset, shapeCollector, broadPhaseFilter, layerFilter, bodyFilter, shapeFilter);
        });
        Jolt.destroy(cast);
      }));
      if (!shapeCollector.HadHit()) return null;
      const hit = shapeCollector.mHit;
      return { collider: colliderOfBodyIndex.get(hit.mBodyID2.GetIndex()), distance: hit.mFraction * maxDistance, normal: reversedUnit(hit.mPenetrationAxis) };
    },
    overlap(shape, translation, rotation, filter) {
      overlapCollector.Reset();
      withQueryShape(shape, joltShape => withTransform(translation, rotation, transform => {
        withQueryFilters(filter, bodyFilter => {
          narrowPhaseQuery.CollideShape(joltShape, unitScale, transform, overlapSettings, zeroOffset, overlapCollector, broadPhaseFilter, layerFilter, bodyFilter, shapeFilter);
        });
      }));
      const hits = overlapCollector.mHits;
      const found = [];
      for (let hitIndex = 0; hitIndex < hits.size() && found.length < JOLT_ADAPTER_LIMITS.maximumOverlaps; hitIndex++) {
        found.push(colliderOfBodyIndex.get(hits.at(hitIndex).mBodyID2.GetIndex()));
      }
      return found;
    },
    free: freeWorld,
  };
}

/** The Jolt adapter for createPhysicsSystem: bodies, one collider each, sensors, groups, kinematic control, force fields and queries. */
export const joltAdapter = Object.freeze({
  name: 'jolt',
  load: loadJoltEngine,
  createWorld: createJoltWorld,
});
