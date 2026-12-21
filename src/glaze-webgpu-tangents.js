// Vertex tangents on WebGPU (#4360): a glTF normal map on a geometry that carries `tangents` is shaded with the supplied tangent frame
// instead of the screen-derivative one, as WebGL2 does (src/shaders.js, src/tangent-encoding.js). The tangent travels as one float
// per vertex, the same code WebGL2 packs into the fourth float of its normal, so both backends decode the same angle.
import { TANGENT_CODE_MINIMUM, encodeTangentCode } from './tangent-encoding.js';

/** Vertex input and inter-stage location of the tangent: 0 to 5 are the lit shader's, 6 the water sky visibility. */
export const TANGENT_LOCATION = 7;
/** The tangent code stream follows the UVs and water sky visibility. */
export const TANGENT_VERTEX_LAYOUT = {
  arrayStride: 4,
  attributes: [{ shaderLocation: TANGENT_LOCATION, offset: 0, format: 'float32' }],
};

const TANGENT_CODE_OFFSET = 2 + Math.PI;

function geometriesOf(part) {
  return [part.geometry, ...(part.lods ?? []).map(level => level?.geometry)].filter(Boolean);
}

/** True when WebGL2 shades this part with supplied tangents: a normal map, no box mapping, and tangents on any level of detail. */
export function drawsSuppliedTangents(part) {
  const material = part?.material;
  return Boolean(material?.normalMap || material?.detailNormalMap) && !material.boxMapScale && geometriesOf(part).some(geometry => Boolean(geometry.tangents));
}

/** One tangent code per vertex; a geometry without tangents gets zeros, which select the derivative frame like WebGL2. */
export function packTangentCodes(geometry) {
  const vertexCount = Math.floor(geometry.positions.length / 3);
  const codes = new Float32Array(vertexCount);
  if (!geometry.tangents) return codes;
  for (let vertex = 0; vertex < vertexCount; vertex++) {
    const normal = [geometry.normals[vertex * 3], geometry.normals[vertex * 3 + 1], geometry.normals[vertex * 3 + 2]];
    const tangent = [geometry.tangents[vertex * 4], geometry.tangents[vertex * 4 + 1], geometry.tangents[vertex * 4 + 2]];
    codes[vertex] = encodeTangentCode(normal, tangent, geometry.tangents[vertex * 4 + 3]);
  }
  return codes;
}

/** Uploads the tangent codes of each level of a batch that draws supplied tangents (`levels` are the cached GPU geometries of `geometries`) and returns the bytes added. */
export function attachTangentCodes(renderer, geometries, levels, createBuffer, vertexUsage) {
  let bytes = 0;
  geometries.forEach((geometry, index) => {
    if (levels[index].tangentBuffer) return;
    const codes = packTangentCodes(geometry);
    levels[index].tangentBuffer = createBuffer(renderer.device, codes, vertexUsage, 'glaze-webgpu-tangent-codes');
    renderer.gpuBuffers.push(levels[index].tangentBuffer);
    bytes += codes.byteLength;
  });
  return bytes;
}

/** The vertex streams a lit batch draws with: the one list the opaque, culled and blended draws share. */
export function litVertexStreams(batch) {
  return { withNormal: true, withUv: batch.hasBaseMap || batch.canopy > 0 || Boolean(batch.snippet?.hasMaterialHook), withSkyVisibility: batch.water?.surface === true, withTangent: batch.hasTangents === true, withColor: batch.hasVertexColors === true, groundVisibility: batch.groundVisibility === true, withWear: Boolean(batch.wear), withLightMap: batch.hasLightMap === true };
}

export const TANGENT_VERTEX_INPUT_WGSL = `\n  @location(${TANGENT_LOCATION}) tangentCode: f32,`;
export const TANGENT_VERTEX_OUTPUT_WGSL = `\n  @location(${TANGENT_LOCATION}) @interpolate(perspective, centroid) worldTangent: vec4<f32>,`;

// The vertex shader of src/shaders.js decodes the angle around the normal and takes the direction through the model and joint
// matrices, not the normal matrix. Its handedness flips with a mirrored model. A vertex without a tangent leaves it zero.
export function tangentVertexAssignWgsl(deformed) {
  const deformationMatrix = deformed ? 'mat3x3<f32>(deformation[0].xyz, deformation[1].xyz, deformation[2].xyz)' : 'mat3x3<f32>(vec3<f32>(1.0, 0.0, 0.0), vec3<f32>(0.0, 1.0, 0.0), vec3<f32>(0.0, 0.0, 1.0))';
  return `
  output.worldTangent = vec4<f32>(0.0);
  if (abs(tangentCode) > ${TANGENT_CODE_MINIMUM}) {
    let unitNormal = normalize(normal);
    let helper = select(vec3<f32>(1.0, 0.0, 0.0), vec3<f32>(0.0, 1.0, 0.0), abs(unitNormal.y) < 0.9);
    let referenceFirst = normalize(cross(helper, unitNormal));
    let referenceSecond = cross(unitNormal, referenceFirst);
    let tangentAngle = abs(tangentCode) - ${TANGENT_CODE_OFFSET};
    let localTangent = cos(tangentAngle) * referenceFirst + sin(tangentAngle) * referenceSecond;
    let modelDirections = mat3x3<f32>(instance.modelMatrix[0].xyz, instance.modelMatrix[1].xyz, instance.modelMatrix[2].xyz);
    let directionMatrix = modelDirections * ${deformationMatrix};
    let mirror = select(1.0, -1.0, determinant(directionMatrix) < 0.0);
    output.worldTangent = vec4<f32>(directionMatrix * localTangent, select(1.0, -1.0, tangentCode < 0.0) * mirror);
  }`;
}

// A glTF frame: bitangent = cross(normal, tangent) * handedness. The back face of a double-sided surface flips the tangent with the
// normal. A vertex tangent that has no length across the normal, or no tangent at all, keeps the screen-derivative frame.
export const TANGENT_FRAGMENT_WGSL = `
fn suppliedFrame(normal: vec3<f32>, interpolatedNormal: vec3<f32>, suppliedTangent: vec4<f32>) -> TangentFrame {
  if (suppliedTangent.w != 0.0) {
    let acrossNormal = suppliedTangent.xyz - normal * dot(normal, suppliedTangent.xyz);
    let acrossLength = length(acrossNormal);
    if (acrossLength >= 1e-6) {
      let side = select(1.0, -1.0, dot(normal, interpolatedNormal) < 0.0);
      let bitangent = normalize(cross(normal, suppliedTangent.xyz)) * suppliedTangent.w;
      let tangent = acrossNormal / acrossLength * side;
      return TangentFrame(tangent, bitangent, true);
    }
  }
  return TangentFrame(vec3<f32>(0.0), vec3<f32>(0.0), false);
}

fn suppliedOrDerivedNormal(normal: vec3<f32>, interpolatedNormal: vec3<f32>, suppliedTangent: vec4<f32>, texel: vec4<f32>, positionX: vec3<f32>, positionY: vec3<f32>, uvDeltaX: vec2<f32>, uvDeltaY: vec2<f32>, scale: vec2<f32>) -> MappedNormal {
  let frame = suppliedFrame(normal, interpolatedNormal, suppliedTangent);
  if (frame.valid) {
    let stored = texel.xyz * 2.0 - 1.0;
    let sampled = vec3<f32>(stored.xy * scale, stored.z);
    let mapped = frame.tangent * sampled.x + frame.bitangent * sampled.y + normal * sampled.z;
    let usable = dot(mapped, mapped) > 1e-12;
    return MappedNormal(select(normal, normalize(mapped), usable), normalTexelVariance(texel), normalTexelSpread(texel));
  }
  return mappedNormal(normal, texel, positionX, positionY, uvDeltaX, uvDeltaY, scale);
}
`;

const DERIVED_CALL = 'mapped = mappedNormal(normal, normalSample, positionDeltaX, positionDeltaY, uvDeltaX, uvDeltaY, mapParameters.scales.xy);';
const SUPPLIED_CALL = 'mapped = suppliedOrDerivedNormal(normal, input.worldNormal, input.worldTangent, normalSample, positionDeltaX, positionDeltaY, uvDeltaX, uvDeltaY, mapParameters.scales.xy);';

/** The normal block of the textured shader with the supplied tangent frame in place of the derivative frame (box mapping keeps its own branch). */
export function withSuppliedTangents(normalBlock) {
  if (!normalBlock.includes(DERIVED_CALL)) throw new Error('The normal block no longer calls mappedNormal as the tangent port expects. Fix: update DERIVED_CALL in src/glaze-webgpu-tangents.js.');
  return normalBlock.replace(DERIVED_CALL, () => SUPPLIED_CALL);
}
