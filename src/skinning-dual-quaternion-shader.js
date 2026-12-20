// Live GPU dual quaternion skinning (WebGL2 vertex shader transform + pose helper).
// Loaded lazily when a recipe uses `node.skin.preserveVolume: true` or imported directly for custom `createDualQuaternionSkinPose` scenes.
import { deformationSupport, shaderTransforms } from './shader-registry.js';
import { createSkinPose } from './skinning.js';
export { skinPositionsDualQuaternion } from './skinning-dual-quaternion.js';

/** Uniform value of `skinEnabled` that selects dual quaternion skinning on the GPU vertex path. */
export const DUAL_QUATERNION_SKIN_MODE = 2;

const SKIN_TRANSFORM_ANCHOR = 'mat4 skinTransform() {';
const SKIN_LINEAR_ANCHOR = '  return jointMatrix(joints.x) * weights.x';

const DUAL_QUATERNION_GLSL = `vec4 skinMatrixToQuaternion(mat4 m) {
  float m00 = m[0].x, m10 = m[0].y, m20 = m[0].z;
  float m01 = m[1].x, m11 = m[1].y, m21 = m[1].z;
  float m02 = m[2].x, m12 = m[2].y, m22 = m[2].z;
  float trace = m00 + m11 + m22;
  vec4 q;
  if (trace > 0.0) {
    float s = sqrt(trace + 1.0) * 2.0;
    q = vec4((m21 - m12) / s, (m02 - m20) / s, (m10 - m01) / s, 0.25 * s);
  } else if (m00 > m11 && m00 > m22) {
    float s = sqrt(max(1.0 + m00 - m11 - m22, 1e-12)) * 2.0;
    q = vec4(0.25 * s, (m01 + m10) / s, (m02 + m20) / s, (m21 - m12) / s);
  } else if (m11 > m22) {
    float s = sqrt(max(1.0 + m11 - m00 - m22, 1e-12)) * 2.0;
    q = vec4((m01 + m10) / s, 0.25 * s, (m12 + m21) / s, (m02 - m20) / s);
  } else {
    float s = sqrt(max(1.0 + m22 - m00 - m11, 1e-12)) * 2.0;
    q = vec4((m02 + m20) / s, (m12 + m21) / s, 0.25 * s, (m10 - m01) / s);
  }
  return normalize(q);
}
vec4 skinTranslationToDual(vec3 t, vec4 r) {
  return 0.5 * vec4(
    t.x * r.w + t.y * r.z - t.z * r.y,
    -t.x * r.z + t.y * r.w + t.z * r.x,
    t.x * r.y - t.y * r.x + t.z * r.w,
    -t.x * r.x - t.y * r.y - t.z * r.z
  );
}
mat4 dualQuaternionSkinTransform(ivec4 joints, vec4 weights) {
  mat4 m0 = jointMatrix(joints.x);
  mat4 m1 = jointMatrix(joints.y);
  mat4 m2 = jointMatrix(joints.z);
  mat4 m3 = jointMatrix(joints.w);
  vec4 r0 = skinMatrixToQuaternion(m0);
  vec4 r1 = skinMatrixToQuaternion(m1);
  vec4 r2 = skinMatrixToQuaternion(m2);
  vec4 r3 = skinMatrixToQuaternion(m3);
  vec4 anchor = r0;
  float bestWeight = weights.x;
  if (weights.y > bestWeight) { bestWeight = weights.y; anchor = r1; }
  if (weights.z > bestWeight) { bestWeight = weights.z; anchor = r2; }
  if (weights.w > bestWeight) { anchor = r3; }
  float w0 = weights.x * (dot(anchor, r0) < 0.0 ? -1.0 : 1.0);
  float w1 = weights.y * (dot(anchor, r1) < 0.0 ? -1.0 : 1.0);
  float w2 = weights.z * (dot(anchor, r2) < 0.0 ? -1.0 : 1.0);
  float w3 = weights.w * (dot(anchor, r3) < 0.0 ? -1.0 : 1.0);
  vec4 r = r0 * w0 + r1 * w1 + r2 * w2 + r3 * w3;
  vec4 d = skinTranslationToDual(m0[3].xyz, r0) * w0
    + skinTranslationToDual(m1[3].xyz, r1) * w1
    + skinTranslationToDual(m2[3].xyz, r2) * w2
    + skinTranslationToDual(m3[3].xyz, r3) * w3;
  float invLength = 1.0 / max(length(r), 1e-8);
  r *= invLength;
  d *= invLength;
  float xx = r.x * r.x, yy = r.y * r.y, zz = r.z * r.z;
  float xy = r.x * r.y, xz = r.x * r.z, yz = r.y * r.z;
  float wx = r.w * r.x, wy = r.w * r.y, wz = r.w * r.z;
  vec3 t = 2.0 * (-d.w * r.xyz + d.xyz * r.w + cross(r.xyz, d.xyz));
  return mat4(
    vec4(1.0 - 2.0 * (yy + zz), 2.0 * (xy + wz), 2.0 * (xz - wy), 0.0),
    vec4(2.0 * (xy - wz), 1.0 - 2.0 * (xx + zz), 2.0 * (yz + wx), 0.0),
    vec4(2.0 * (xz + wy), 2.0 * (yz - wx), 1.0 - 2.0 * (xx + yy), 0.0),
    vec4(t, 1.0)
  );
}
`;

/** Splices live GPU dual quaternion blending into skinned vertex shaders (activated when `skinEnabled > 1.5`). */
export function addDualQuaternionSkinning(source) {
  if (!source.includes(SKIN_TRANSFORM_ANCHOR) || !source.includes(SKIN_LINEAR_ANCHOR) || source.includes('dualQuaternionSkinTransform(')) {
    return source;
  }
  return source
    .replace(SKIN_TRANSFORM_ANCHOR, () => `${DUAL_QUATERNION_GLSL}${SKIN_TRANSFORM_ANCHOR}`)
    .replace(SKIN_LINEAR_ANCHOR, () => `  if (skinEnabled > 1.5) return dualQuaternionSkinTransform(joints, weights);\n${SKIN_LINEAR_ANCHOR}`);
}

/** Marks a skin pose from `createSkinPose` to blend joints with dual quaternions on the live GPU path. */
export function enableDualQuaternionSkinning(pose) {
  if (!pose || !(pose.jointMatrices instanceof Float32Array)) {
    throw new TypeError('enableDualQuaternionSkinning requires a skin pose from createSkinPose().');
  }
  pose.preserveVolume = true;
  pose.mode = DUAL_QUATERNION_SKIN_MODE;
  return pose;
}

/** Creates a retained skin pose configured for live GPU dual quaternion skinning. */
export function createDualQuaternionSkinPose(jointCount) {
  return enableDualQuaternionSkinning(createSkinPose(jointCount));
}

function identityPoseFor(jointCount) {
  const jointMatrices = new Float32Array(jointCount * 16);
  for (let joint = 0; joint < jointCount; joint++) {
    const offset = joint * 16;
    jointMatrices[offset] = 1;
    jointMatrices[offset + 5] = 1;
    jointMatrices[offset + 10] = 1;
    jointMatrices[offset + 15] = 1;
  }
  return { jointMatrices };
}

shaderTransforms.push(addDualQuaternionSkinning);
if (deformationSupport.validateSkinPose && !deformationSupport.validateSkinPose.supportsDualQuaternion) {
  const linearValidate = deformationSupport.validateSkinPose;
  const wrappedValidate = (pose, geometry, worldMatrix) => {
    if (pose?.preserveVolume || pose?.mode === DUAL_QUATERNION_SKIN_MODE) {
      linearValidate(pose);
      return;
    }
    linearValidate(pose, geometry, worldMatrix);
  };
  wrappedValidate.supportsDualQuaternion = true;
  deformationSupport.validateSkinPose = wrappedValidate;
}
if (deformationSupport.validateSkinGeometry && !deformationSupport.validateSkinGeometry.supportsDualQuaternion) {
  const linearValidateGeometry = deformationSupport.validateSkinGeometry;
  const wrappedValidateGeometry = (geometry, pose) => {
    if (pose?.preserveVolume || pose?.mode === DUAL_QUATERNION_SKIN_MODE) {
      const jointCount = pose.jointMatrices?.length / 16;
      if (!Number.isInteger(jointCount) || jointCount < 1 || jointCount > 65536 || !(pose.jointMatrices instanceof Float32Array)) {
        linearValidateGeometry(geometry, pose);
        return;
      }
      deformationSupport.validateSkinPose(pose);
      linearValidateGeometry(geometry, identityPoseFor(jointCount));
      return;
    }
    linearValidateGeometry(geometry, pose);
  };
  wrappedValidateGeometry.supportsDualQuaternion = true;
  deformationSupport.validateSkinGeometry = wrappedValidateGeometry;
}
