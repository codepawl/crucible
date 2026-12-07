/** Axis names a generic joint may leave free, in the order Rapier's axes mask uses. */
export const GENERIC_JOINT_AXES = Object.freeze(['linX', 'linY', 'linZ', 'angX', 'angY', 'angZ']);

/** Index 0-2 of the body A axis a spherical joint motor drives. */
export function principalAxisIndex(axis) {
  return axis.findIndex(component => component === 1);
}
