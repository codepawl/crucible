const PISTON_FIELDS = ['name', 'type', 'bodyA', 'bodyB', 'anchorA', 'anchorB', 'axis', 'contactsEnabled', 'linearLimits', 'angularLimits', 'linearMotor', 'angularMotor'];
const AXIS_TOLERANCE = 1e-4;

function requireUnitAxis(joint) {
  const axis = joint.axis;
  const isVector = Array.isArray(axis) && axis.length === 3 && axis.every(component => typeof component === 'number' && Number.isFinite(component));
  if (!isVector || Math.abs(Math.hypot(...axis) - 1) > AXIS_TOLERANCE) {
    throw new RangeError(`joint ${joint.name}: a piston axis must be a unit vector, got ${JSON.stringify(axis)}; pass axis: [0, 1, 0] for body-local Y`);
  }
}

function requireOrderedLimits(joint, field) {
  const limits = joint[field];
  // Indexed reads, because every() skips the empty slots of new Array(2).
  if (!Array.isArray(limits) || limits.length !== 2 || ![limits[0], limits[1]].every(bound => typeof bound === 'number' && Number.isFinite(bound))) {
    throw new TypeError(`joint ${joint.name}: ${field} must be [lower, upper], got ${JSON.stringify(limits)}; pass ${field}: [-0.5, 0.5]`);
  }
  if (limits[0] >= limits[1]) {
    throw new RangeError(`joint ${joint.name}: ${field} lower must be below upper, got ${JSON.stringify(limits)}; pass ${field}: [-0.5, 0.5]`);
  }
}

function axisControl(joint, limitsField, motorField) {
  const control = {};
  if (joint[limitsField] !== undefined) {
    requireOrderedLimits(joint, limitsField);
    control.limits = joint[limitsField];
  }
  if (joint[motorField] !== undefined) control.motor = joint[motorField];
  return Object.keys(control).length ? control : undefined;
}

/**
 * Turn a piston joint into the generic joint it is: free along its axis and about it, locked everywhere else.
 * Any other joint comes back unchanged, so scenes without a piston bake the same bytes as before.
 */
export function expandPistonJoint(joint) {
  if (!joint || joint.type !== 'piston') return joint;
  for (const key of Object.keys(joint)) {
    if (key === 'breakForce' || key === 'breakImpulse') {
      throw new TypeError(`joint ${joint.name}.${key} is unsupported on a piston: only fixed joints can break, so leave ${key} out or use a fixed joint`);
    }
    if (!PISTON_FIELDS.includes(key)) throw new TypeError(`joint ${joint.name}.${key} is unsupported on a piston; use ${PISTON_FIELDS.slice(2).join(', ')}`);
  }
  requireUnitAxis(joint);
  const axisControls = {};
  const linear = axisControl(joint, 'linearLimits', 'linearMotor');
  const angular = axisControl(joint, 'angularLimits', 'angularMotor');
  if (linear) axisControls.linX = linear;
  if (angular) axisControls.angX = angular;
  const expanded = {
    name: joint.name,
    type: 'generic',
    bodyA: joint.bodyA,
    bodyB: joint.bodyB,
    anchorA: joint.anchorA,
    anchorB: joint.anchorB,
    axis: joint.axis,
    contactsEnabled: joint.contactsEnabled,
    free: ['linX', 'angX'],
  };
  if (Object.keys(axisControls).length) expanded.axisControls = axisControls;
  return expanded;
}
