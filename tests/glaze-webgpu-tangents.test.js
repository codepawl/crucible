import assert from 'node:assert/strict';
import test from 'node:test';
import { decodeTangentCode } from '../src/tangent-encoding.js';
import { drawIndexedGeometry } from '../src/glaze-webgpu-draw.js';
import { getOrCreateWebGpuLitPipeline, litPipelineKey } from '../src/glaze-webgpu-pipelines.js';
import { createWebGpuOpaqueShader } from '../src/glaze-webgpu-shaders.js';
import { supportsWebGpuGlazeScene } from '../src/glaze-webgpu-support.js';
import {
  TANGENT_LOCATION,
  attachTangentCodes,
  drawsSuppliedTangents,
  litVertexStreams,
  packTangentCodes,
  withSuppliedTangents,
} from '../src/glaze-webgpu-tangents.js';

const rounded = value => Number(value.toFixed(4)) + 0;
const image = { width: 4, height: 4 };
const normalMap = { image, colorSpace: 'linear' };
const baseGeometry = { positions: new Float32Array(9), normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]), indices: new Uint32Array([0, 1, 2]) };
const tangentGeometry = { ...baseGeometry, tangents: new Float32Array([1, 0, 0, 1, 0, 1, 0, -1, 0, 0, 0, 1]) };
const surface = { color: [1, 1, 1], metallic: 0, roughness: 0.5, tag: 'surface', normalMap };
const part = (overrides = {}) => ({ geometry: tangentGeometry, matrix: new Float32Array(16), material: surface, ...overrides });

test('a part draws supplied tangents for a normal map on geometry with tangents, as WebGL2 does', () => {
  assert.equal(drawsSuppliedTangents(part()), true);
  assert.equal(drawsSuppliedTangents(part({ geometry: baseGeometry })), false, 'no tangents');
  assert.equal(drawsSuppliedTangents(part({ material: { ...surface, normalMap: undefined } })), false, 'no normal map');
  const detailOnly = { ...surface, normalMap: undefined, detailNormalMap: normalMap };
  assert.equal(drawsSuppliedTangents(part({ material: detailOnly })), true);
  assert.equal(drawsSuppliedTangents(part({ material: detailOnly, geometry: baseGeometry })), false);
  assert.equal(drawsSuppliedTangents(part({ material: { ...surface, boxMapScale: 1 } })), false, 'box mapping projects its map and has no UV frame');
  assert.equal(drawsSuppliedTangents(part({ geometry: baseGeometry, lods: [{ geometry: tangentGeometry }] })), true, 'tangents on a level of detail');
});

test('the tangent codes decode to the glTF tangent, and a vertex without one is zero', () => {
  const codes = packTangentCodes(tangentGeometry);
  assert.equal(codes.length, 3);
  const normal = [0, 0, 1];
  const first = decodeTangentCode(normal, codes[0]);
  assert.deepEqual(first.tangent.map(rounded), [1, 0, 0]);
  assert.equal(first.handedness, 1);
  const second = decodeTangentCode(normal, codes[1]);
  assert.deepEqual(second.tangent.map(rounded), [0, 1, 0]);
  assert.equal(second.handedness, -1);
  assert.equal(codes[2], 0, 'a tangent of zero length has no direction');
  assert.deepEqual([...packTangentCodes(baseGeometry)], [0, 0, 0], 'a geometry without tangents selects the derivative frame');
});

test('every level of a batch gets a tangent buffer, and a level without tangents gets zeros', () => {
  const created = [];
  const renderer = { device: {}, gpuBuffers: [] };
  const levels = [{}, {}];
  const bytes = attachTangentCodes(renderer, [tangentGeometry, baseGeometry], levels, (device, data) => {
    created.push(data);
    return { data };
  }, 32);
  assert.equal(bytes, 24);
  assert.equal(renderer.gpuBuffers.length, 2);
  assert.notDeepEqual([...created[0]], [0, 0, 0]);
  assert.deepEqual([...created[1]], [0, 0, 0]);
  attachTangentCodes(renderer, [tangentGeometry, baseGeometry], levels, () => assert.fail('a level keeps its buffer'), 32);
});

test('the shader holds the tangent code only in the variant that draws supplied tangents', () => {
  const plain = createWebGpuOpaqueShader({ hasBaseMap: true });
  const tangents = createWebGpuOpaqueShader({ hasBaseMap: true, tangents: true });
  assert.ok(!plain.includes('worldTangent') && !plain.includes('tangentCode') && !plain.includes('suppliedOrDerivedNormal'));
  assert.match(tangents, new RegExp(`@location\\(${TANGENT_LOCATION}\\) tangentCode: f32`));
  assert.match(tangents, new RegExp(`@location\\(${TANGENT_LOCATION}\\) @interpolate\\(perspective, centroid\\) worldTangent: vec4<f32>`));
  assert.match(tangents, /mapped = suppliedOrDerivedNormal\(normal, input\.worldNormal, input\.worldTangent, normalSample/);
  assert.ok(!tangents.includes('mapped = mappedNormal('), 'the derivative frame is only the fallback');
  assert.match(tangents, /abs\(tangentCode\) > 1\.5/, 'the minimum of src/tangent-encoding.js');
  assert.match(tangents, /determinant\(directionMatrix\) < 0\.0/, 'a mirrored model flips the handedness');
  assert.match(tangents, /instance\.modelMatrix\[0\]\.xyz/);
});

test('a skinned variant takes the tangent through the joint matrix, a rigid one does not', () => {
  const rigid = createWebGpuOpaqueShader({ hasBaseMap: true, tangents: true });
  const deformed = createWebGpuOpaqueShader({ hasBaseMap: true, tangents: true, deformed: true });
  assert.ok(!/let directionMatrix = modelDirections \* mat3x3<f32>\(deformation/.test(rigid));
  assert.match(deformed, /let directionMatrix = modelDirections \* mat3x3<f32>\(deformation\[0\]\.xyz, deformation\[1\]\.xyz, deformation\[2\]\.xyz\)/);
});

test('supplied tangents need the textured shader and share their frame with detail normals', () => {
  assert.throws(() => createWebGpuOpaqueShader({ hasBaseMap: false, tangents: true }), /hasBaseMap: true/);
  const detailed = createWebGpuOpaqueShader({ hasBaseMap: true, detail: true, tangents: true });
  assert.match(detailed, /var frame = suppliedFrame\(normal, input\.worldNormal, input\.worldTangent\)/);
  assert.match(detailed, /if \(!frame\.valid\) \{\s*frame = tangentFrame\(normal, positionDeltaX/);
  assert.match(detailed, /detailMappedNormal\(normal, normalSample, hasPrimaryNormal, hasDetailNormal, detailSample, frame,/);
  assert.throws(() => withSuppliedTangents('no call here'), /no longer calls mappedNormal/);
});

test('a lit pipeline gets the tangent stream last, after the UVs and the water sky visibility', () => {
  const created = [];
  const device = {
    createShaderModule: () => ({}),
    createPipelineLayout: () => ({}),
    createRenderPipeline: descriptor => {
      created.push(descriptor);
      return {};
    },
  };
  const pipelines = { litPipelines: new Map(), opaqueModules: new Map() };
  const layouts = { frameBindGroupLayout: {}, instanceBindGroupLayout: {}, materialBindGroupLayout: {}, waterInstanceBindGroupLayout: {} };
  const base = { frontFace: 'ccw', cullMode: 'back', blendMode: 'opaque', colorFormat: 'rgba16float', depthFormat: 'depth24plus', samples: 1, viewTransform: 'aces' };
  getOrCreateWebGpuLitPipeline(device, pipelines, layouts, base);
  getOrCreateWebGpuLitPipeline(device, pipelines, layouts, { ...base, tangents: true });
  assert.equal(created[0].vertex.buffers.length, 3);
  assert.equal(created[1].vertex.buffers.length, 4);
  assert.deepEqual(created[1].vertex.buffers[3], { arrayStride: 4, attributes: [{ shaderLocation: TANGENT_LOCATION, offset: 0, format: 'float32' }] });
  assert.equal(pipelines.litPipelines.size, 2);
  assert.notEqual(litPipelineKey({ frontFace: 'ccw', cullMode: 'back', blendMode: 'opaque', tangents: true }), litPipelineKey({ frontFace: 'ccw', cullMode: 'back', blendMode: 'opaque' }));
});

test('the draw binds the tangent buffer in the slot after the other streams', () => {
  const bound = [];
  const pass = { setVertexBuffer: (slot, buffer) => bound.push([slot, buffer]), setIndexBuffer: () => {}, drawIndexed: () => {} };
  const geometry = { positionBuffer: 'p', normalBuffer: 'n', uvBuffer: 'u', skyVisibilityBuffer: 's', tangentBuffer: 't', indexBuffer: 'i', indexCount: 3 };
  drawIndexedGeometry(pass, geometry, 1, 0, { withNormal: true, withUv: true, withTangent: true });
  assert.deepEqual(bound, [[0, 'p'], [1, 'n'], [2, 'u'], [3, 't']]);
  bound.length = 0;
  drawIndexedGeometry(pass, geometry, 1, 0, { withNormal: true, withUv: true, withSkyVisibility: true, withTangent: true });
  assert.deepEqual(bound, [[0, 'p'], [1, 'n'], [2, 'u'], [3, 's'], [4, 't']]);
  bound.length = 0;
  drawIndexedGeometry(pass, { ...geometry, lightUvBuffer: 'l' }, 1, 0, { withNormal: true, withUv: true, withTangent: true, withLightMap: true });
  assert.deepEqual(bound, [[0, 'p'], [1, 'n'], [2, 'u'], [3, 'l'], [4, 't']], 'the tangent codes follow the light UVs');
  bound.length = 0;
  drawIndexedGeometry(pass, geometry, 1, 0, { withNormal: true, withUv: true });
  assert.deepEqual(bound.map(([slot]) => slot), [0, 1, 2]);
});

test('the lit streams of a batch come from one place', () => {
  assert.deepEqual(litVertexStreams({ hasBaseMap: true, hasTangents: true, water: { surface: true } }), { withNormal: true, withUv: true, withSkyVisibility: true, withTangent: true, withColor: false, groundVisibility: false, withWear: false, withLightMap: false });
  assert.deepEqual(litVertexStreams({ hasBaseMap: true, hasTangents: true, hasLightMap: true }), { withNormal: true, withUv: true, withSkyVisibility: false, withTangent: true, withColor: false, groundVisibility: false, withWear: false, withLightMap: true });
  assert.deepEqual(litVertexStreams({ hasBaseMap: false }), { withNormal: true, withUv: false, withSkyVisibility: false, withTangent: false, withColor: false, groundVisibility: false, withWear: false, withLightMap: false });
});

test('a primary normal and a detail map share glTF tangents (#4360)', () => {
  assert.deepEqual(supportsWebGpuGlazeScene([part()]), { supported: true, reasons: [], reason: null });
  const detailed = supportsWebGpuGlazeScene([part({ material: { ...surface, detailNormalMap: normalMap } })]);
  assert.deepEqual(detailed, { supported: true, reasons: [], reason: null });
});

test('a shader with tangents and a light map keeps each stream in its own location (#4360)', () => {
  const both = createWebGpuOpaqueShader({ hasBaseMap: true, tangents: true, lightMap: true });
  assert.match(both, /@location\(3\) lightUv: vec2<f32>/);
  assert.match(both, /@location\(7\) tangentCode: f32/);
  assert.match(both, /@location\(7\) @interpolate\(perspective, centroid\) worldTangent: vec4<f32>/);
  assert.match(both, /@location\(10\) lightUv: vec2<f32>/);
});
