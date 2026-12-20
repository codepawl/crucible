// One palette transform for the colour, shadow, contact and picking paths.
export function crowdTransform(spec) {
  const { joint = 0, stride = 0, velocity = [0, 0, 0], spacing = [0, 0, 0] } = spec ?? {};
  if (!spec || typeof spec !== 'object' || Array.isArray(spec) ||
      Object.keys(spec).some(key => !['joint', 'stride', 'velocity', 'spacing'].includes(key)) ||
      ![joint, stride].every(value => Number.isInteger(value) && value >= 0 && value <= 65535) ||
      ![velocity, spacing].every(vector => Array.isArray(vector) && vector.length === 3 &&
        Array.from(vector).every(value => Number.isFinite(value) && Math.abs(value) <= 1000000))) {
    throw new TypeError('Pass a crowd transform with non-negative joint and stride up to 65535 and finite XYZ velocity and spacing up to 1000000.');
  }
  const xyz = vector => vector.map(value => value.toExponential(8)).join(', ');
  const offset = (type, time, slot) => type + '(' + xyz(velocity) + ') * ' + time + ' + ' + type + '(' + xyz(spacing) + ') * ' + slot;
  return {
    joint, stride, velocity: [...velocity], spacing: [...spacing],
    glsl: `uniform float crowdEnabled;
mat4 crowdTransform() {
  mat4 pose = jointMatrix(${joint} + ${stride} * gl_InstanceID);
  pose[3].xyz += ${offset('vec3', 'time', 'float(gl_InstanceID)')};
  return pose;
}`,
    wgsl: `var pose = palette[${joint}u + ${stride}u * u32(actor.y)];
  pose[3] += vec4<f32>(${offset('vec3<f32>', 'actor.x', 'actor.y')}, 0.0);`,
  };
}
