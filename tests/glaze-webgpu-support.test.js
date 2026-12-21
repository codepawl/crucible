import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { RENDER_PASS_NAMES } from '../src/agent-scene-capabilities.js';
import { createCascadedShadows } from '../src/cascaded-shadows.js';
import { ENVIRONMENT_FIELDS } from '../src/agent-look.js';
import { flushOrderOf, setFlushOrder } from '../src/depth-layer.js';
import { clayPartsFor } from '../src/clay-look.js';
import { describeCompressedImage } from '../src/compressed-texture.js';
import { acquireWebGpuDevice, resetSharedWebGpuDevice } from '../src/webgpu-device.js';

import {
  WEBGPU_ENVIRONMENT_RULES,
  WEBGPU_FRAME_RULES,
  WEBGPU_MATERIAL_RULES,
  WEBGPU_OPTION_RULES,
  WEBGPU_PART_RULES,
  supportsWebGpuGlazeFrame,
  supportsWebGpuGlazeScene,
} from '../src/glaze-webgpu-support.js';

const read = file => readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8');
const rendererSource = read('renderer.js');
const unique = names => [...new Set(names)].sort();

function identifiers(text) {
  return [...text.matchAll(/(\w+)\s*(?:=|,|$)/g)].map(match => match[1]);
}

function rendererOptionNames() {
  const constructorLine = rendererSource.split('\n').find(line => line.includes('constructor(canvas, parts, {'));
  const destructure = constructorLine.slice(constructorLine.indexOf('{ batching'), constructorLine.lastIndexOf('} = {}'));
  return unique(identifiers(destructure).filter(name => /^[a-z]\w*$/.test(name) && !['null', 'true', 'false'].includes(name)));
}

function fieldNames(source, pattern) {
  return unique([...source.matchAll(pattern)].map(match => match[1]));
}

function frameFieldNames() {
  const renderFrame = rendererSource.slice(rendererSource.indexOf('  renderFrame(frame) {'));
  const destructured = renderFrame.match(/const \{([^}]*)\} = frame;/)[1];
  return unique([
    ...identifiers(destructured).filter(name => /^[a-z]\w*$/.test(name) && name !== 'false'),
    ...fieldNames(rendererSource, /\bframe\??\.([A-Za-z_]\w*)/g),
    ...fieldNames(read('camera.js'), /\bframe\??\.([A-Za-z_]\w*)/g),
    ...fieldNames(read('seamless-loop.js'), /\bframe\??\.([A-Za-z_]\w*)/g),
  ]);
}

function assertClassified(kind, names, rules) {
  const unclassified = names.filter(name => !(name in rules));
  assert.deepEqual(unclassified, [], `${kind} not classified in src/glaze-webgpu-support.js: add each as drawn, ignored or refused with the issue that will port it`);
}

test('every CrucibleRenderer option is allowed or refused with a reason', () => {
  const names = rendererOptionNames();
  assert.ok(names.length > 25 && names.includes('clipPlanes') && names.includes('exactFrames'));
  assertClassified('renderer options', names, WEBGPU_OPTION_RULES);
});

test('every frame field the WebGL2 render path reads is allowed or refused with a reason', () => {
  const names = frameFieldNames();
  assert.ok(names.includes('effects') && names.includes('outputFramebuffer') && names.includes('eye'));
  assertClassified('frame fields', names, WEBGPU_FRAME_RULES);
});

test('every material and part field the WebGL2 renderer reads is classified', () => {
  const materials = fieldNames(rendererSource, /\b[mM]aterial\??\.([A-Za-z_]\w*)/g);
  const parts = fieldNames(rendererSource, /\b(?:part|parts\[0\])\??\.([A-Za-z_]\w*)/g);
  assertClassified('material fields', materials, WEBGPU_MATERIAL_RULES);
  assertClassified('part fields', parts, WEBGPU_PART_RULES);
});

function environmentKeyNames() {
  const sources = ['renderer.js', 'lighting.js', 'wetness.js', 'agent-look.js'].map(read);
  const readKeys = sources.flatMap(source => fieldNames(source, /\benvironment\??\.([A-Za-z_]\w*)/g));
  return unique([...readKeys, ...ENVIRONMENT_FIELDS]).filter(name => name !== 'length' && name !== 'js');
}

test('every environment key the renderer, the lighting state and the recipe resolver read is classified', () => {
  const names = environmentKeyNames();
  assert.ok(names.includes('fogDensity') && names.includes('wetness') && names.includes('skyTop') && names.includes('sky') && names.includes('rain'));
  assertClassified('environment keys', names, WEBGPU_ENVIRONMENT_RULES);
});

test('environments carrying puddles and frameOverlay draw on WebGPU', () => {
  for (const environment of [{ wetness: 0.5, puddles: { coverage: 0.3 } }, { puddles: { coverage: 0.3, from: 'height' } }, { wetness: 0.8, puddles: { coverage: 0.5, from: 'cavity' } }, { wetness: 0.8, puddles: { coverage: 0.5, from: 'mask', mask: 'a'.repeat(64) } }]) {
    const verdict = supportsWebGpuGlazeScene([plainPart], { environment });
    assert.equal(verdict.supported, true, JSON.stringify(environment));
  }
  assert.equal(supportsWebGpuGlazeScene([plainPart], { environment: { frameOverlay: { text: [{ text: 'TITLE' }] } } }).supported, true);
  assert.equal(supportsWebGpuGlazeScene([plainPart], { environment: { fogDensity: 0.02, fogColor: [0.4, 0.5, 0.6], wetness: 0, sky: {} } }).supported, true);
});

test('wet ground and standing-water puddles draw on WebGPU (#4363)', () => {
  for (const wetness of [0.2, 0.5, 1]) {
    assert.equal(supportsWebGpuGlazeScene([plainPart], { environment: { wetness } }).supported, true, String(wetness));
    assert.equal(supportsWebGpuGlazeFrame({ environment: { wetness } }).supported, true, String(wetness));
  }
  const puddled = supportsWebGpuGlazeFrame({ environment: { wetness: 0.8, puddles: { coverage: 0.5 } } });
  assert.equal(puddled.supported, true);
});

test('a rainy frame draws streaks, splashes and paired wetness on WebGPU (#4363)', () => {
  for (const rain of [{}, { intensity: 0.6, wetness: 0.8 }, { intensity: 0.4, wetness: null }, undefined, null, false]) {
    assert.equal(supportsWebGpuGlazeFrame({ environment: { rain } }, { hdr: true }).supported, true, JSON.stringify(rain));
    assert.equal(supportsWebGpuGlazeFrame({ rain }, { hdr: true }).supported, true, JSON.stringify(rain));
    assert.equal(supportsWebGpuGlazeScene([plainPart], { environment: { rain } }).supported, true, JSON.stringify(rain));
  }
});

test('cascaded sun shadows draw on WebGPU (#4362)', () => {
  const cascades = createCascadedShadows({ count: 3 });
  assert.equal(supportsWebGpuGlazeScene([plainPart], { shadowCascades: cascades }).supported, true);
  // The environment count only picks the renderer option upstream (effectiveShadowCascades), so it is not refused either.
  assert.equal(supportsWebGpuGlazeScene([plainPart], { shadowCascades: cascades, environment: { shadowCascades: 3, sunAngularRadius: 0.02 } }).supported, true);
});

test('each render pass has a WebGPU decision, including the composed wireframe pass', () => {
  const passes = [
    'albedo', 'normal', 'emission', 'depth', 'objectId', 'diffuse', 'glossy', 'shadow', 'ao', 'mist', 'position',
    'velocity', 'uv', 'transmission', 'volume', 'environment', 'cryptomatte', 'aov', 'roughness', 'metallic', 'lighting', 'wireframe',
  ];
  assert.deepEqual([...RENDER_PASS_NAMES].sort(), passes.sort(), 'Classify each new render pass on WebGPU or link its open issue');
  for (const pass of passes) {
    const verdict = supportsWebGpuGlazeFrame({ eye: [0, 1, 3], pass });
    assert.equal(verdict.supported, true, pass);
  }
  assert.equal(supportsWebGpuGlazeFrame({ eye: [0, 1, 3], pass: 'depth', passDepthRange: 50 }).supported, true);
  assert.equal(supportsWebGpuGlazeFrame({ eye: [0, 1, 3], pass: 'emission', emissionMaskPass: true }).supported, true);
  assert.equal(supportsWebGpuGlazeScene([{ ...plainPart, material: { ...plainPart.material, aov: [0.2, 0.4, 0.8] } }]).supported, true);
});

test('renderer tuning refusals carry a permanent WebGPU limit tag', () => {
  for (const name of ['samples', 'denseSamples', 'maxAnisotropy', 'shading']) {
    assert.match(WEBGPU_OPTION_RULES[name].reason, /\(WebGPU limit\)$/, name);
  }
});

test('nonmetallic specular strength, tint and index of refraction can use WebGPU', () => {
  for (const specular of [0, 0.5, 1, 2, 4]) {
    const material = { ...plainPart.material, specular, specularColor: [0.8, 0.4, 0.2], ior: 1.8 };
    assert.equal(supportsWebGpuGlazeScene([{ ...plainPart, material }]).supported, true);
  }
});

test('every refused entry carries a permanent WebGPU limit or WebGL2 only tag', () => {
  const tables = { environment: WEBGPU_ENVIRONMENT_RULES, option: WEBGPU_OPTION_RULES, material: WEBGPU_MATERIAL_RULES, part: WEBGPU_PART_RULES, frame: WEBGPU_FRAME_RULES };
  for (const [kind, rules] of Object.entries(tables)) {
    for (const [name, rule] of Object.entries(rules)) {
      if (rule.reason) assert.match(rule.reason, /\((?:WebGPU limit|WebGL2 only)\)$/, `${kind} "${name}" needs a (WebGPU limit) or (WebGL2 only) tag at the end of its reason`);
    }
  }
});

const plainPart = {
  geometry: { positions: new Float32Array(9), normals: new Float32Array(9), indices: new Uint32Array([0, 1, 2]) },
  matrix: Float32Array.from([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]),
  material: { color: [0.8, 0.2, 0.2], roughness: 0.4, metallic: 0.1 },
};

test('WebGPU supports automatic coplanar ranks and clay views retain the current order', () => {
  const part = { ...plainPart };
  const clay = clayPartsFor([part], true)[0];
  setFlushOrder(part, { indices: part.geometry.indices, ranges: [{ start: 0, count: 3, rank: 1 }] });
  assert.equal(supportsWebGpuGlazeScene([part], { environment: { resolveCoplanar: 'offset' } }).supported, true);
  assert.equal(flushOrderOf(clayPartsFor([part], true)[0]), flushOrderOf(part));
  setFlushOrder(part, null);
  assert.equal(clayPartsFor([part], true)[0], clay);
  assert.equal(flushOrderOf(clay), null);
  assert.equal(supportsWebGpuGlazeScene([clay]).supported, true);
});

test('a plain PBR scene stays supported', () => {
  assert.deepEqual(supportsWebGpuGlazeScene([plainPart]), { supported: true, reasons: [], reason: null });
  const richPart = { ...plainPart, name: 'a', castShadow: true, skin: {}, material: { ...plainPart.material, alphaMode: 'blend', opacity: 0.5, tag: 'gltf', doubleSided: true } };
  const richOptions = { hdr: true, samples: 4, ground: false, depth: false, clipPlanes: null };
  assert.equal(supportsWebGpuGlazeScene([richPart], richOptions).supported, true);
  const frame = { eye: [0, 1, 3], target: [0, 0, 0], fov: 45, exposure: 1, time: 2, effects: { bloom: { strength: 0 }, saturation: 1 } };
  assert.equal(supportsWebGpuGlazeFrame(frame).supported, true);
  const sceneFrame = { ...frame, effects: { ...frame.effects, exposure: 1.4 }, exposure: 1.4 };
  assert.equal(supportsWebGpuGlazeFrame(sceneFrame).supported, true, 'effects.exposure is a copy of frame.exposure, not a post effect');
});

test('clip planes on the renderer and on a part are drawn (#4362)', () => {
  const planes = [{ normal: [0, 1, 0], constant: 0 }];
  assert.equal(supportsWebGpuGlazeScene([plainPart], { clipPlanes: planes }).supported, true);
  assert.equal(supportsWebGpuGlazeScene([{ ...plainPart, clipPlanes: planes }], {}).supported, true);
  assert.equal(supportsWebGpuGlazeScene([{ ...plainPart, clipPlanes: [] }], { clipPlanes: [] }).supported, true);
});

test('options outside the allowlist are refused with a permanent limit tag', () => {
  const refusedOptions = { denseSamples: 2, shading: 'flat', samples: 8, passes: [() => {}] };
  for (const [name, value] of Object.entries(refusedOptions)) {
    const verdict = supportsWebGpuGlazeScene([plainPart], { [name]: value });
    assert.equal(verdict.supported, false, name);
    assert.match(verdict.reason, /\((?:WebGPU limit|WebGL2 only)\)$/, name);
  }
  assert.equal(supportsWebGpuGlazeScene([plainPart], { depth: true }).supported, true);
  assert.equal(supportsWebGpuGlazeScene([plainPart], { hdr: true, look: 'warm' }).supported, true);
  assert.equal(supportsWebGpuGlazeScene([plainPart], { hdr: true, environment: { look: 'warm' } }).supported, true);
  assert.match(supportsWebGpuGlazeScene([plainPart], { hdr: false, look: 'warm' }).reason, /hdr: true.*\(WebGPU limit\)$/);
  assert.match(supportsWebGpuGlazeScene([plainPart], { hdr: false, environment: { look: 'warm' } }).reason, /hdr: true.*\(WebGPU limit\)$/);
  const declared = Object.assign(() => {}, { backends: ['webgl2', 'webgpu'] });
  const webgl2Only = Object.assign(() => {}, { backends: ['webgl2'] });
  const objectPass = { install() {}, backends: ['webgpu'] };
  assert.equal(supportsWebGpuGlazeScene([plainPart], { passes: [declared] }).supported, true, 'passes declaring webgpu run on WebGPU');
  assert.equal(supportsWebGpuGlazeScene([plainPart], { passes: [objectPass] }).supported, true, 'object passes declaring webgpu run on WebGPU');
  assert.equal(supportsWebGpuGlazeScene([plainPart], { passes: [webgl2Only] }).supported, false, 'WebGL2-only passes stay on WebGL2');
  assert.match(supportsWebGpuGlazeScene([plainPart], { passes: [webgl2Only] }).reason, /\(WebGL2 only\)$/);
  assert.equal(supportsWebGpuGlazeScene([plainPart], { passes: [declared, webgl2Only] }).supported, false, 'mixed pass list fails closed');
  assert.equal(supportsWebGpuGlazeScene([plainPart], { passes: [] }).supported, true);
  assert.equal(supportsWebGpuGlazeScene([{ ...plainPart, blend: { radius: 0.2 } }]).supported, true, 'part.blend draws on WebGPU');
  assert.equal(supportsWebGpuGlazeFrame({ eye: [0, 1, 3], lines: { width: 1.5 } }).supported, true, 'frame.lines draws on WebGPU');
  assert.equal(supportsWebGpuGlazeFrame({ eye: [0, 1, 3], outputFramebuffer: {} }).supported, false, 'raw WebGLFramebuffer outputFramebuffer stays on WebGL2');
  assert.equal(supportsWebGpuGlazeScene([plainPart], { exactFrames: true }).supported, true, 'WebGPU builds its pipelines synchronously, so every frame is exact');
  const unknown = supportsWebGpuGlazeScene([plainPart], { surprise: 1 });
  assert.equal(unknown.supported, false);
  assert.match(unknown.reason, /\(WebGPU limit\)$/);
});

test('GLB placement ownership leaves the renderer choice to the geometry and material', () => {
  const placed = { ...plainPart, name: 'model/0', group: 'model' };
  assert.equal(supportsWebGpuGlazeScene([placed]).supported, true);
  assert.equal(supportsWebGpuGlazeScene([{ ...placed, material: { ...placed.material, specular: 0.4 } }]).supported, true);
  assert.equal(supportsWebGpuGlazeScene([{ ...placed, material: { ...placed.material, anisotropy: 0.4 } }]).supported, true);
  assert.match(supportsWebGpuGlazeScene([{ ...placed, material: { ...placed.material, toon: 3 } }]).reason, /toon/);
  assert.equal(supportsWebGpuGlazeScene([{ ...placed, unknownFeature: true }]).supported, false);
});

test('materials, parts and environments outside the allowlist are refused', () => {
  for (const field of ['baseMap', 'lightMap', 'irradianceGrid', 'snippet']) {
    const material = { ...plainPart.material, [field]: {} };
    assert.equal(supportsWebGpuGlazeScene([{ ...plainPart, material }]).supported, false, field);
  }
  assert.equal(supportsWebGpuGlazeScene([{ ...plainPart, material: { ...plainPart.material, tag: 'glitter' } }]).supported, false);
  assert.equal(supportsWebGpuGlazeScene([{ ...plainPart, crowd: {} }]).supported, false);
  assert.equal(supportsWebGpuGlazeScene([plainPart], { hdr: true, depth: true, environment: { volumeFog: { density: 0.02 } } }).supported, true);
  assert.equal(supportsWebGpuGlazeScene([plainPart], { hdr: true, depth: true, environment: { localVolumes: [{ shape: 'box', center: [0, 1, 0], size: [2, 2, 2], density: 0.5 }] } }).supported, true);
  assert.equal(supportsWebGpuGlazeScene([plainPart], { hdr: false, environment: { volumeFog: { density: 0.02 } } }).supported, false);
  assert.equal(supportsWebGpuGlazeScene([plainPart], { hdr: false, environment: { localVolumes: [{ shape: 'box', center: [0, 1, 0], size: [2, 2, 2], density: 0.5 }] } }).supported, false);
  assert.equal(supportsWebGpuGlazeFrame({ eye: [0, 1, 3], volumeExplosion: true, explosionProgress: 0.5 }, { hdr: true }).supported, true);
  assert.equal(supportsWebGpuGlazeFrame({ eye: [0, 1, 3], volumeExplosion: true, explosionProgress: 0.5 }, { hdr: false }).supported, false);
  assert.equal(supportsWebGpuGlazeScene('nope').supported, false);
  assert.equal(supportsWebGpuGlazeFrame({ eye: [0, 1, 3], liquid: { thickness: 0.8, ior: 1.33 } }).supported, true);
});

test('opaque water, blended refractive water, contact foam and planar water reflections draw on WebGPU (#4364)', () => {
  const water = { ...plainPart.material, tag: 'water', waterPreset: 'sea', absorption: [0.4, 0.06, 0.02], turbidity: 0.4, ripples: { strength: 0.6 }, foamEdge: 'hard', foamWidth: 1.2, foamColor: [1, 0.9, 0.8], foamVeins: { amount: 0.5 }, waterRamp: { colors: ['#000000', '#ffffff'] }, waterGlint: { sparkle: { density: 0.3 } } };
  assert.deepEqual(supportsWebGpuGlazeScene([{ ...plainPart, material: water }]), { supported: true, reasons: [], reason: null });
  assert.equal(supportsWebGpuGlazeFrame({ eye: [0, 1, 3], target: [0, 0, 0], time: 2, waterRipple: [1, 0, 2], rippleTime: 1.5 }).supported, true);
  const litWater = { ...water, caustics: { intensity: 2, speed: 1, scale: 0.5, depthFade: 0.25 } };
  assert.equal(supportsWebGpuGlazeScene([{ ...plainPart, material: litWater }]).supported, true);
  for (const extra of [{ contactFoam: { width: 10 } }, { waterReflection: true }, { alphaMode: 'blend', opacity: 0.6 }]) {
    const verdict = supportsWebGpuGlazeScene([{ ...plainPart, material: { ...water, ...extra } }]);
    assert.equal(verdict.supported, true, Object.keys(extra)[0]);
  }
  assert.equal(supportsWebGpuGlazeFrame({ reflectionTarget: {} }).supported, true);
});

test('the ported texture maps are allowed and a descriptor WebGPU cannot match is refused with #4360', () => {
  const image = { width: 4, height: 4 };
  const material = { ...plainPart.material, map: { image }, normalMap: { image, colorSpace: 'linear' }, metallicRoughnessMap: { image, colorSpace: 'linear' }, occlusionMap: { image, colorSpace: 'linear' }, emissiveMap: { image }, normalScale: [0.5, 0.5], occlusionStrength: 0.5 };
  assert.deepEqual(supportsWebGpuGlazeScene([{ ...plainPart, material }]), { supported: true, reasons: [], reason: null });
  const refusedDescriptors = [{ image: { ...image, compressed: {} } }, { image, uvChannel: 1 }, { image, minFilter: 9985 }, { image, wrapS: 1 }];
  for (const descriptor of refusedDescriptors) {
    const verdict = supportsWebGpuGlazeScene([{ ...plainPart, material: { ...plainPart.material, map: descriptor } }]);
    assert.equal(verdict.supported, false);
    assert.match(verdict.reason, /\(WebGPU limit\)$/);
  }
  const tangentGeometry = { ...plainPart.geometry, tangents: new Float32Array(4) };
  const tangentPart = { ...plainPart, geometry: tangentGeometry, material: { ...plainPart.material, normalMap: { image } } };
  assert.equal(supportsWebGpuGlazeScene([tangentPart]).supported, true, 'a normal map on glTF tangents is drawn with the supplied frame');
});

test('aovMap, transmissionMap and valid KTX2 compressed textures are allowed on WebGPU while baseMap stays refused (#4360, #4364)', async (testContext) => {
  const image = { width: 4, height: 4 };
  const auxMaterial = { ...plainPart.material, aov: [1, 0.5, 0.25], aovMap: { image, colorSpace: 'linear' }, transmissionMap: { image, colorSpace: 'linear' } };
  assert.deepEqual(supportsWebGpuGlazeScene([{ ...plainPart, material: auxMaterial }]), { supported: true, reasons: [], reason: null });
  assert.equal(supportsWebGpuGlazeFrame({ pass: 'aov' }).supported, true);
  assert.equal(supportsWebGpuGlazeFrame({ pass: 'transmission' }).supported, true);
  assert.equal(supportsWebGpuGlazeScene([{ ...plainPart, material: { ...plainPart.material, baseMap: { image } } }]).supported, false);

  const bc7Image = describeCompressedImage(0x8e8c, [{ width: 4, height: 4, data: new Uint8Array(16) }], 'map', 'srgb');
  const bc7Part = { ...plainPart, material: { ...plainPart.material, map: { image: bc7Image, colorSpace: 'srgb' } } };
  assert.deepEqual(supportsWebGpuGlazeScene([bc7Part]), { supported: true, reasons: [], reason: null });

  const previousDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  testContext.after(() => {
    resetSharedWebGpuDevice();
    if (previousDescriptor) Object.defineProperty(globalThis, 'navigator', previousDescriptor);
    else delete globalThis.navigator;
  });
  const limits = { maxStorageBuffersPerShaderStage: 10, maxStorageBufferBindingSize: 1 << 30, maxBufferSize: 1 << 30 };
  const fakeDevice = features => ({ features: new Set(features), limits, lost: new Promise(() => {}) });
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      gpu: {
        requestAdapter: async () => ({ info: { vendor: 'test' }, features: new Set(), limits, requestDevice: async () => fakeDevice([]) }),
      },
    },
  });
  resetSharedWebGpuDevice();
  await acquireWebGpuDevice();
  const lackingFeature = supportsWebGpuGlazeScene([bc7Part]);
  assert.equal(lackingFeature.supported, false);
  assert.match(lackingFeature.reason, /\(WebGPU limit\)$/);
});

test('a height-mapped material draws parallax on WebGPU, with the cases WebGL2 throws on refused (#4360)', () => {
  const image = { width: 4, height: 4 };
  const heightMap = { image, colorSpace: 'linear' };
  const relief = { ...plainPart.material, map: { image }, normalMap: { image, colorSpace: 'linear' }, heightMap, heightScale: 0.05 };
  const verdictFor = material => supportsWebGpuGlazeScene([{ ...plainPart, material }]);
  assert.deepEqual(verdictFor({ ...relief, heightFade: 20, heightSteps: 24 }), { supported: true, reasons: [], reason: null });
  assert.equal(verdictFor({ ...relief, heightScale: 0 }).supported, true, 'a heightMap without a depth is ignored by WebGL2');
  assert.equal(verdictFor({ ...plainPart.material, heightMap: {} }).supported, true);
  const refused = [
    { heightScale: 0.9 },
    { heightFade: 0 },
    { heightSteps: 3 },
    { heightSteps: 8.5 },
    { boxMapScale: 1 },
    { tag: 'water' },
    { tag: 'unlit' },
    { alphaMode: 'mask' },
    { heightMap: { image } },
    { heightMap: { image, colorSpace: 'linear', uvChannel: 1 } },
  ];
  for (const change of refused) {
    const verdict = verdictFor({ ...relief, ...change });
    assert.equal(verdict.supported, false, JSON.stringify(change));
    assert.match(verdict.reason, /\(WebGPU limit\)$/, JSON.stringify(change));
  }
});

test('a box-mapped pattern material draws on WebGPU, with the cases WebGPU cannot match refused (#4360)', () => {
  const image = { width: 4, height: 4 };
  const pattern = { type: 'bricks', scale: 1 };
  const material = { ...plainPart.material, pattern, map: { image }, normalMap: { image, colorSpace: 'linear' }, metallicRoughnessMap: { image, colorSpace: 'linear' }, boxMapScale: 1.25, boxMapAxis: 1 };
  assert.deepEqual(supportsWebGpuGlazeScene([{ ...plainPart, material }]), { supported: true, reasons: [], reason: null });
  for (const boxMapAxis of [0, 2]) {
    assert.equal(supportsWebGpuGlazeScene([{ ...plainPart, material: { ...material, boxMapAxis } }]).supported, true, `axis ${boxMapAxis}`);
  }
  const badAxis = supportsWebGpuGlazeScene([{ ...plainPart, material: { ...material, boxMapAxis: 3 } }]);
  assert.match(badAxis.reason, /boxMapAxis.*\(WebGPU limit\)$/);
  for (const alphaMode of ['mask', 'blend', 'add']) {
    const verdict = supportsWebGpuGlazeScene([{ ...plainPart, material: { ...material, alphaMode } }]);
    assert.equal(verdict.supported, true, `a box-mapped ${alphaMode} material`);
  }
  const layered = supportsWebGpuGlazeScene([{ ...plainPart, material: { ...material, layerMaps: [{}] } }]);
  assert.equal(layered.supported, false, 'a layered pattern still bakes layer maps WebGPU does not draw');
});

test('a reflection probe draws on WebGPU and a malformed one is refused with #4363', () => {
  const probe = { kind: 'environment-map', width: 4, height: 2, channels: 3, data: new Float32Array(4 * 2 * 3), intensity: 1, rotation: 0, parallax: [0, 1, 0, 0] };
  const probed = material => supportsWebGpuGlazeScene([{ ...plainPart, material: { ...plainPart.material, environmentProbe: material } }]);
  assert.deepEqual(probed(probe), { supported: true, reasons: [], reason: null });
  const malformed = [{ ...probe, kind: 'cube' }, { ...probe, width: 0 }, { ...probe, channels: 2 }, { ...probe, data: new Float32Array(3) }, { ...probe, data: [1, 2, 3] }];
  for (const broken of malformed) {
    const verdict = probed(broken);
    assert.equal(verdict.supported, false);
    assert.match(verdict.reason, /reflection probe.*\(WebGPU limit\)$/);
  }
});

test('frames carrying fields the WebGPU renderer does not read are refused', () => {
  for (const field of ['wind', 'outputFramebuffer']) {
    const verdict = supportsWebGpuGlazeFrame({ eye: [0, 1, 3], [field]: {} });
    assert.equal(verdict.supported, false, field);
    assert.match(verdict.reason, /\((?:WebGPU limit|WebGL2 only)\)$/, field);
  }
});

test('frame colour controls, linearOutput and look need HDR except for a flat clear colour (#4361)', () => {
  for (const frame of [{ fade: 0.5 }, { monochrome: 0.25 }, { cinematic: true }, { linearOutput: true }, { environment: { look: 'warm' } }, { effects: { bloom: { strength: 1, keepHue: true } } }]) {
    assert.equal(supportsWebGpuGlazeFrame(frame, { hdr: true }).supported, true);
    assert.match(supportsWebGpuGlazeFrame(frame, { hdr: false }).reason, /hdr: true.*\(WebGPU limit\)$/);
  }
  const neutral = { fade: 0, monochrome: 0, cinematic: false, linearOutput: false, flatBackground: [0, 0.2, 1] };
  assert.equal(supportsWebGpuGlazeFrame(neutral, { hdr: false }).supported, true);
});

test('bloom, the colour grade, vignette, grain and dither are drawn by the WebGPU post pass (#4361)', () => {
  const drawn = { bloom: { strength: 0.12, threshold: 1, radius: 1 }, saturation: 0.88, contrast: 1.08, temperature: 0.08, vignette: 0.16, grain: 0.012, dither: true };
  for (const [effect, value] of Object.entries(drawn)) {
    assert.equal(supportsWebGpuGlazeFrame({ eye: [0, 1, 3], effects: { [effect]: value } }, { hdr: true }).supported, true, effect);
    assert.equal(supportsWebGpuGlazeFrame({ eye: [0, 1, 3], effects: { [effect]: value } }).supported, true, `${effect} without options`);
  }
  const everything = supportsWebGpuGlazeFrame({ eye: [0, 1, 3], effects: drawn }, { hdr: true });
  assert.deepEqual(everything, { supported: true, reasons: [], reason: null });
});

test('depth of field is drawn on WebGPU, with the thin lens fields the preview copies onto the frame (#4361)', () => {
  const blur = { blur: 0.8, focusDistance: 4.5 };
  assert.deepEqual(supportsWebGpuGlazeFrame({ eye: [0, 1, 3], effects: { depthOfField: blur } }, { hdr: true }), { supported: true, reasons: [], reason: null });
  const lensFrame = { eye: [0, 1, 3], fStop: 2, focusDistance: 4.5, apertureBlades: 6, apertureRotation: 15, effects: { depthOfField: blur } };
  assert.equal(supportsWebGpuGlazeFrame(lensFrame, { hdr: true }).supported, true);
  assert.equal(supportsWebGpuGlazeFrame({ eye: [0, 1, 3], effects: { depthOfField: { blur: 0, focusDistance: 5 } } }, { hdr: false }).supported, true, 'a lens that is off needs no HDR target');
});

test('ambient occlusion is drawn on WebGPU and needs an hdr renderer like the other post effects (#4361)', () => {
  const occluded = { eye: [0, 1, 3], effects: { ambientOcclusion: 0.8, ambientOcclusionRadius: 1.4 } };
  assert.deepEqual(supportsWebGpuGlazeFrame(occluded, { hdr: true }), { supported: true, reasons: [], reason: null });
  assert.equal(supportsWebGpuGlazeFrame(occluded, { hdr: false }).supported, false);
  assert.match(supportsWebGpuGlazeFrame(occluded, { hdr: false }).reason, /hdr/);
  assert.equal(supportsWebGpuGlazeFrame({ eye: [0, 1, 3], effects: { ambientOcclusion: 0, ambientOcclusionRadius: 2 } }, { hdr: false }).supported, true, 'an occlusion that is off needs no HDR target');
});

test('camera and per-object motion blur are drawn on WebGPU with hdr: true (#4361, #4364)', () => {
  const previousCamera = { eye: [0.2, 1, 3] };
  const blurred = { eye: [0, 1, 3], previousCamera, effects: { motionBlur: { shutter: 0.2 } } };
  assert.deepEqual(supportsWebGpuGlazeFrame(blurred, { hdr: true }), { supported: true, reasons: [], reason: null });
  assert.equal(supportsWebGpuGlazeFrame({ eye: [0, 1, 3], effects: { motionBlur: { shutter: 0.2 } } }, { hdr: true }).supported, true, 'a shutter with no earlier camera passes through');
  assert.equal(supportsWebGpuGlazeFrame({ eye: [0, 1, 3], effects: { motionBlur: { shutter: 0 } } }, { hdr: false }).supported, true, 'a shutter that is off needs no HDR target');
  const hdrless = supportsWebGpuGlazeFrame(blurred, { hdr: false });
  assert.equal(hdrless.supported, false);
  assert.match(hdrless.reason, /effects\.motionBlur is drawn by the WebGPU post pass, which needs hdr: true \(WebGPU limit\)$/);
  const objects = supportsWebGpuGlazeFrame({ eye: [0, 1, 3], effects: { motionBlur: { shutter: 0.2, objects: 1 } } }, { hdr: true });
  assert.deepEqual(objects, { supported: true, reasons: [], reason: null });
  const objectsHdrless = supportsWebGpuGlazeFrame({ eye: [0, 1, 3], effects: { motionBlur: { shutter: 0.2, objects: 1 } } }, { hdr: false });
  assert.equal(objectsHdrless.supported, false);
  assert.match(objectsHdrless.reason, /hdr: true/);
  const motion = supportsWebGpuGlazeFrame({ eye: [0, 1, 3], previousCamera, objectMotion: { matrices: new Float32Array(16), rows: 1, count: 1 }, effects: { motionBlur: { shutter: 0.2, objects: 1 } } }, { hdr: true });
  assert.deepEqual(motion, { supported: true, reasons: [], reason: null });
});

test('depth of field needs an hdr renderer like the other post effects (#4361)', () => {
  const verdict = supportsWebGpuGlazeFrame({ eye: [0, 1, 3], effects: { depthOfField: { blur: 0.5 } } }, { hdr: false });
  assert.equal(verdict.supported, false);
  assert.match(verdict.reason, /effects\.depthOfField is drawn by the WebGPU post pass, which needs hdr: true \(WebGPU limit\)$/);
});

test('auto exposure is drawn by the WebGPU post pass and needs an hdr renderer (#4361)', () => {
  for (const autoExposure of [{}, { metering: 'centre-weighted', key: 0.2, minimum: 0.5, maximum: 2, speed: 3 }]) {
    assert.deepEqual(supportsWebGpuGlazeFrame({ eye: [0, 1, 3], effects: { autoExposure } }, { hdr: true }), { supported: true, reasons: [], reason: null });
  }
  const verdict = supportsWebGpuGlazeFrame({ eye: [0, 1, 3], effects: { autoExposure: {} } }, { hdr: false });
  assert.equal(verdict.supported, false);
  assert.match(verdict.reason, /effects\.autoExposure is drawn by the WebGPU post pass, which needs hdr: true \(WebGPU limit\)$/);
});

test('a drawn post effect needs an hdr renderer', () => {
  const verdict = supportsWebGpuGlazeFrame({ eye: [0, 1, 3], effects: { bloom: { strength: 0.12 } } }, { hdr: false });
  assert.equal(verdict.supported, false);
  assert.match(verdict.reason, /hdr: true \(WebGPU limit\)$/);
  assert.equal(supportsWebGpuGlazeFrame({ eye: [0, 1, 3], effects: { bloom: { strength: 0 }, saturation: 1 } }, { hdr: false }).supported, true);
});

test('nearest mip selection can run on WebGPU when the sampler needs no anisotropy', () => {
  const image = { width: 4, height: 4 };
  const map = { image, minFilter: 9985, colorSpace: 'linear' };
  for (const field of ['map', 'normalMap', 'metallicRoughnessMap', 'occlusionMap', 'emissiveMap', 'detailNormalMap']) {
    const parts = [{ ...plainPart, material: { ...plainPart.material, [field]: map } }];
    assert.equal(supportsWebGpuGlazeScene(parts, { maxAnisotropy: 1 }).supported, true, field);
    assert.match(supportsWebGpuGlazeScene(parts, { maxAnisotropy: 2 }).reason, /LINEAR_MIPMAP_NEAREST/);
    parts[0].material[field] = { ...map, magFilter: 9728 };
    assert.equal(supportsWebGpuGlazeScene(parts).supported, true, field);
  }
  for (const maxAnisotropy of [0, 1.5, 17, null, '2']) {
    assert.match(supportsWebGpuGlazeScene([plainPart], { maxAnisotropy }).reason, /maxAnisotropy/);
  }
});

test('UV1 needs one pair per vertex on every geometry that the material draws', () => {
  const geometry = { ...plainPart.geometry, lightUvs: new Float32Array(6) };
  const descriptor = { image: { width: 2, height: 2 }, uvChannel: 1 };
  for (const field of ['map', 'normalMap', 'metallicRoughnessMap', 'occlusionMap', 'emissiveMap']) {
    const material = { ...plainPart.material, [field]: descriptor };
    const part = { ...plainPart, geometry, material };
    assert.equal(supportsWebGpuGlazeScene([part]).supported, true, field);
    assert.equal(supportsWebGpuGlazeScene([{ ...part, lods: [{ geometry }] }]).supported, true, field);
    for (const patch of [
      { geometry: { ...geometry, lightUvs: new Float32Array(4) } },
      { lods: [{ geometry: plainPart.geometry }] },
      { material: { ...material, [field]: { ...descriptor, uvChannel: 2 } } },
      { material: { ...material, boxMapScale: 1 } },
    ]) {
      assert.match(supportsWebGpuGlazeScene([{ ...part, ...patch }]).reason, /\(WebGPU limit\)$/);
    }
  }
});
