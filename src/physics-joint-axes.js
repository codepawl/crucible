/** Axis names a generic joint may leave free, in the order Rapier's axes mask uses. */
export const GENERIC_JOINT_AXES = Object.freeze(['linX', 'linY', 'linZ', 'angX', 'angY', 'angZ']);

/** Index 0-2 of the body A axis a spherical joint motor drives. */
export function principalAxisIndex(axis) {
  return axis.findIndex(component => component === 1);
}

const MAX_AXIS_DISTANCE = 1e6;
const MAX_AXIS_ANGLE = Math.fround(Math.PI);
const MAX_AXIS_SPEED = 1e4;
const MAX_AXIS_GAIN = 1e6;
const MAX_AXIS_FORCE = 1e8;
const AXIS_CONTROL_FIELDS = ['limits', 'motor', 'spring'];

function boundedNumber(value, label, min, max, hint) {
  const rounded = Math.fround(value);
  if (typeof value !== 'number' || !Number.isFinite(rounded) || rounded < min || rounded > max) {
    throw new RangeError(`${label} must be a number from ${min} to ${max}, got ${String(value)}; ${hint}`);
  }
  return rounded;
}

function onlyFields(value, allowed, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError(`${label} must be an object, got ${JSON.stringify(value)}`);
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) throw new TypeError(`${label}.${key} is unsupported; use ${allowed.join(', ')}`);
  }
}

function axisLimits(value, name, maximum) {
  const label = `axisControls.${name}.limits`;
  if (!Array.isArray(value) || value.length !== 2) throw new TypeError(`${label} must be [min, max], got ${JSON.stringify(value)}; pass limits: [-0.5, 0.5]`);
  const bounds = value.map(bound => boundedNumber(bound, `${label} bound`, -maximum, maximum, 'pass radians for an angular axis and meters for a linear one'));
  if (bounds[0] >= bounds[1]) throw new RangeError(`${label} must have min below max in Float32, got ${JSON.stringify(value)}; pass limits: [-0.5, 0.5]`);
  return bounds;
}

function axisMotor(value, name, maximum) {
  const label = `axisControls.${name}.motor`;
  onlyFields(value, ['mode', 'target', 'stiffness', 'damping', 'maxForce'], label);
  if (value.mode !== 'position' && value.mode !== 'velocity') throw new TypeError(`${label}.mode must be "position" or "velocity", got ${JSON.stringify(value.mode)}`);
  if (value.mode === 'velocity' && value.stiffness !== undefined) throw new TypeError(`${label}: a velocity motor takes no stiffness; drop it or use mode: "position"`);
  const range = value.mode === 'velocity' ? MAX_AXIS_SPEED : maximum;
  const target = boundedNumber(value.target, `${label}.target`, -range, range, 'pass a target velocity (radians or meters per second) or a position');
  const stiffness = value.mode === 'position' ? boundedNumber(value.stiffness, `${label}.stiffness`, 1e-6, MAX_AXIS_GAIN, 'pass stiffness: 40') : 0;
  const damping = boundedNumber(value.damping, `${label}.damping`, value.mode === 'velocity' ? 1e-6 : 0, MAX_AXIS_GAIN, 'pass damping: 8');
  const maxForce = boundedNumber(value.maxForce, `${label}.maxForce`, 1e-6, MAX_AXIS_FORCE, 'pass the largest force or torque the motor may use, maxForce: 10');
  return { mode: value.mode, target, stiffness, damping, maxForce };
}

function axisSpring(value, name, maximum) {
  const label = `axisControls.${name}.spring`;
  onlyFields(value, ['rest', 'stiffness', 'damping'], label);
  const rest = boundedNumber(value.rest ?? 0, `${label}.rest`, -maximum, maximum, 'pass the value the axis settles at, rest: 0');
  const stiffness = boundedNumber(value.stiffness, `${label}.stiffness`, 1e-6, MAX_AXIS_GAIN, 'pass stiffness: 40');
  const damping = boundedNumber(value.damping ?? 0, `${label}.damping`, 0, MAX_AXIS_GAIN, 'pass damping: 8');
  return { rest, stiffness, damping };
}

/**
 * Validate the per-axis limits, motors and springs of a generic joint. Every named axis must be one the joint leaves
 * free, so a limit never fights a lock. Returns a list in axis order of { axis, limits?, motor?, spring? }, or undefined.
 */
export function normalizeAxisControls(value, joint) {
  if (value === undefined) return undefined;
  if (joint.type !== 'generic') throw new TypeError(`joint ${joint.name}: axisControls requires a generic joint; use limits and motor on a revolute or prismatic joint`);
  onlyFields(value, GENERIC_JOINT_AXES, `joint ${joint.name} axisControls`);
  const controls = [];
  for (const axis of GENERIC_JOINT_AXES) {
    if (value[axis] === undefined) continue;
    if (!joint.free.includes(axis)) throw new TypeError(`joint ${joint.name}: axisControls.${axis} is locked; add "${axis}" to free or drop the control`);
    const entry = value[axis];
    onlyFields(entry, AXIS_CONTROL_FIELDS, `axisControls.${axis}`);
    if (entry.motor !== undefined && entry.spring !== undefined) throw new TypeError(`axisControls.${axis} takes a motor or a spring, not both; a spring is a position motor with a rest value`);
    const maximum = axis.startsWith('lin') ? MAX_AXIS_DISTANCE : MAX_AXIS_ANGLE;
    const control = { axis };
    if (entry.limits !== undefined) control.limits = axisLimits(entry.limits, axis, maximum);
    if (entry.motor !== undefined) control.motor = axisMotor(entry.motor, axis, maximum);
    if (entry.spring !== undefined) control.spring = axisSpring(entry.spring, axis, maximum);
    controls.push(control);
  }
  return controls.length ? controls : undefined;
}

/** Apply the controls of one generic joint to the Rapier solver; the raw calls take the same axis index as the mask. */
export function applyAxisControls(rapier, joint, controls) {
  const driven = new rapier.SphericalImpulseJoint(joint.rawSet, joint.bodySet, joint.handle);
  for (const { axis, limits, motor, spring } of controls) {
    const rapierAxis = rapier.JointAxis.LinX + GENERIC_JOINT_AXES.indexOf(axis);
    if (limits) joint.rawSet.jointSetLimits(joint.handle, rapierAxis, limits[0], limits[1]);
    const drive = motor ?? (spring && { mode: 'position', target: spring.rest, stiffness: spring.stiffness, damping: spring.damping, maxForce: MAX_AXIS_FORCE });
    if (!drive) continue;
    driven.configureMotorModel(rapierAxis, rapier.MotorModel.ForceBased);
    driven.setMotorMaxForce(rapierAxis, drive.maxForce);
    if (drive.mode === 'position') driven.configureMotorPosition(rapierAxis, drive.target, drive.stiffness, drive.damping);
    else driven.configureMotorVelocity(rapierAxis, drive.target, drive.damping);
  }
  joint.body1().wakeUp();
  joint.body2().wakeUp();
}
