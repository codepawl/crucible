import test from 'node:test';
import assert from 'node:assert/strict';
import { mat3, mat4 } from 'gl-matrix';
import { CrucibleRenderer } from '../src/renderer.js';
import { MATERIAL_LAYER_FIELDS, materialLayerState } from '../src/material-layers.js';
import { SNAPSHOT_REFERENCE_FIELDS, SNAPSHOT_VALUE_FIELDS, MaterialSnapshot } from '../src/material-snapshot.js';

const GEOMETRY = {};

function createPart(name, material = {}) {
  return { name, geometry: GEOMETRY, matrix: mat4.create(), material: { color: [0.1, 0.2, 0.3], metallic: 0.5, roughness: 0.3, emission: 0, ...material } };
}

function createRenderer(parts) {
  const renderer = Object.create(CrucibleRenderer.prototype);
  const batch = { instanceBuffer: {}, instanceData: new Float32Array(parts.length * 42), castShadow: true, receivesShadow: true, compositeMode: 0, alphaMode: 'opaque', alphaCutoff: 0, opacity: 1, doubleSided: false, pass: 'opaque' };
  renderer.context = { ARRAY_BUFFER: 34962, bindBuffer() {}, bufferSubData() {} };
  renderer.partLocations = new Map(parts.map((part, index) => [part, {
    batch, index, geometry: GEOMETRY, map: null, normalMatrix: mat3.create(), layerState: materialLayerState({}), skin: null,
    mapState: [null, null, null, null, null, 1, 1, 1, 0, 0.05, 0.085, 0.02],
  }]));
  renderer.updateBatches = new Set();
  renderer.updateSkins = new Set();
  renderer.shadowsDirty = false;
  return { renderer, batch };
}

test('the snapshot lists cover every material map and layer field the batch compares', () => {
  const covered = new Set(['normalScale', ...SNAPSHOT_VALUE_FIELDS, ...SNAPSHOT_REFERENCE_FIELDS]);
  for (const field of ['map', 'normalMap', 'metallicRoughnessMap', 'occlusionMap', 'emissiveMap', 'alphaMode', 'alphaCutoff', 'opacity', 'doubleSided', 'tag', 'lightMask', 'emissionFresnel', 'emissionMask', ...MATERIAL_LAYER_FIELDS]) {
    assert.ok(covered.has(field), `${field} is missing from the material snapshot`);
  }
});

test('a snapshot matches only a material whose compared fields are unchanged', () => {
  const material = { color: [1, 1, 1], metallic: 0, roughness: 1 };
  const snapshot = MaterialSnapshot.of(material);
  material.color = [0, 0, 0];
  material.roughness = 0.2;
  assert.equal(snapshot.matches(material), true);
  for (const field of SNAPSHOT_VALUE_FIELDS) {
    const changed = { ...material, [field]: {} };
    assert.equal(snapshot.matches(changed), false, `${field} change went unnoticed`);
  }
  for (const field of SNAPSHOT_REFERENCE_FIELDS) {
    assert.equal(MaterialSnapshot.of({ ...material, [field]: [1, 1] }), null, `${field} must not be snapshotted`);
  }
});

test('normal scale snapshots check both numbers and the length, including edits in place', () => {
  const parts = [createPart('first', { normalScale: [1, 1] })];
  const { renderer } = createRenderer(parts);
  renderer.updateParts(parts);
  const { material } = parts[0];
  const snapshot = renderer.partLocations.get(parts[0]).materialSnapshot;
  assert.ok(snapshot.matches(material));
  for (const scale of [[2, 1], [1, 2], [1, 1, 0], [1], [1, NaN]]) {
    material.normalScale.splice(0, material.normalScale.length, ...scale);
    assert.equal(snapshot.matches(material), false);
    assert.throws(() => renderer.updateParts(parts), /Material map or scale|normalScale/);
  }
  delete material.normalScale;
  assert.ok(snapshot.matches(material));
  assert.equal(MaterialSnapshot.of({ normalScale: [2, 1] }).matches(material), false);
});

test('unchanged batches avoid uploads while edits to packed fields still reach the GPU', () => {
  const parts = [createPart('first'), createPart('second')];
  const { renderer, batch } = createRenderer(parts);
  let writes = 0;
  renderer.context.bufferSubData = () => writes++;
  renderer.updateParts(parts);
  assert.equal(renderer.updateParts(parts), 2);
  assert.equal(writes, 1);
  parts[1].material.color[1] = 1;
  renderer.updateParts(parts);
  assert.equal(batch.instanceData[42 + 26], 1);
  parts[1].visibility = { visible: false };
  renderer.updateParts(parts);
  assert.equal(batch.instanceData[42], 0);
  parts[0].assembly = { offset: [1, 2, 3] };
  renderer.updateParts(parts);
  assert.equal(batch.instanceData[34], 3);
  renderer.updateParts(parts);
  assert.equal(writes, 4);
  parts[1].visibility.visible = true;
  parts[1].matrix[12] = 3;
  parts[0].matrix[0] = NaN;
  assert.throws(() => renderer.updateParts(parts.toReversed()), /Invalid transform/);
  assert.equal(batch.instanceData[42 + 12], 0);
  assert.equal(writes, 4);
  parts[0].matrix[0] = 1;
  renderer.updateParts(parts);
  assert.equal(writes, 5);
  assert.equal(batch.instanceData[42 + 12], 3);
});

test('matrix, colour, emission and roughness changes update through the fast path', () => {
  const parts = [createPart('first'), createPart('second')];
  const { renderer, batch } = createRenderer(parts);
  assert.equal(renderer.updateParts(parts), 2);
  parts[1].matrix[12] = 5;
  parts[1].material.color = [0.9, 0.8, 0.7];
  parts[1].material.roughness = 0.6;
  parts[1].material.emission = 2;
  assert.equal(renderer.updateParts(parts), 2);
  assert.equal(batch.instanceData[42 + 12], 5);
  assert.deepEqual(Array.from(batch.instanceData.subarray(42 + 25, 42 + 28)).map(value => Math.round(value * 10)), [9, 8, 7]);
  assert.equal(Math.round(batch.instanceData[42 + 29] * 10), 6);
  assert.equal(batch.instanceData[42 + 30], 2);
});

test('rejections still throw after the fast path has been taken', () => {
  const rejected = [
    [material => { material.alphaMode = 'blend'; }, /Shadow casting|Alpha mode/],
    [material => { material.alphaMode = 'mask'; }, /Alpha mode/],
    [material => { material.doubleSided = true; }, /double-sided/],
    [material => { material.retro = Object.freeze({ affineUV: true }); }, /retro and mask opacity changes require a new renderer: set them when the part is made/],
    [material => { material.waterGlint = Object.freeze({ edge: Object.freeze({ threshold: 0.4, intensity: 1 }) }); }, /changes require a new renderer: set them when the part is made/],
    [material => { material.map = { name: 'other' }; }, /Texture map/],
    [material => { material.normalMap = {}; }, /new renderer|standard PBR/],
    [material => { material.transmission = 0.5; }, /liquid or foam pass/],
    [material => { material.tag = 'liquid'; }, /liquid or foam pass/],
    [material => { material.clearcoat = 0.5; }, /Material map or scale/],
    [material => { material.moss = 0.5; }, /Material map or scale/],
    [material => { material.normalScale = [2, 2]; }, /Material map or scale/],
    [material => { material.lightMask = 1; }, /Material map or scale/],
    [material => { material.emissionFresnel = 1.5; }, /Material map or scale/],
    [material => { material.emissionMask = { axis: 'y', from: 0, to: 0.5 }; }, /Material map or scale/],
  ];
  for (const [change, expected] of rejected) {
    const parts = [createPart('mover')];
    const { renderer } = createRenderer(parts);
    renderer.updateParts(parts);
    renderer.updateParts(parts);
    change(parts[0].material);
    assert.throws(() => renderer.updateParts(parts), expected);
  }
});

test('geometry changes and bad numbers still throw after the fast path has been taken', () => {
  const parts = [createPart('mover')];
  const { renderer } = createRenderer(parts);
  renderer.updateParts(parts);
  parts[0].geometry = {};
  assert.throws(() => renderer.updateParts(parts), /Geometry changes/);
  parts[0].geometry = GEOMETRY;
  parts[0].matrix[0] = NaN;
  assert.throws(() => renderer.updateParts(parts), /Invalid transform/);
  parts[0].matrix[0] = 1;
  parts[0].material.color = [0, NaN, 0];
  assert.throws(() => renderer.updateParts(parts), /Invalid instance vector/);
  parts[0].material.color = [0, 0, 0];
  parts[0].material.emissiveColor = [0, Infinity, 0];
  assert.throws(() => renderer.updateParts(parts), /Invalid instance vector/);
  delete parts[0].material.emissiveColor;
  parts[0].material.roughness = 1e39;
  assert.throws(() => renderer.updateParts(parts), /Invalid material/);
});

test('a zero-scale matrix is refused with the way to hide a part', () => {
  const parts = [createPart('first')];
  const { renderer } = createRenderer(parts);
  parts[0].matrix.fill(0);
  assert.throws(() => renderer.updateParts(parts), /Singular transform: first. .*part\.visible = false/);
});

test('a hidden part may carry a zero or non-finite matrix, packs zeros and draws again once shown', () => {
  const parts = [createPart('first'), createPart('second')];
  const { renderer, batch } = createRenderer(parts);
  parts[0].visible = false;
  parts[0].matrix.fill(0);
  parts[1].visible = false;
  parts[1].matrix[0] = Number.NaN;
  assert.equal(renderer.updateParts(parts), 2);
  assert.ok(batch.instanceData.subarray(0, 25).every(value => value === 0));
  assert.ok(batch.instanceData.subarray(42, 42 + 25).every(value => value === 0));
  parts[0].visible = true;
  parts[0].matrix = mat4.fromTranslation(mat4.create(), [3, 0, 0]);
  renderer.updateParts([parts[0]]);
  assert.equal(batch.instanceData[12], 3);
});

test('a hidden part still has its material checked', () => {
  const parts = [createPart('first')];
  const { renderer } = createRenderer(parts);
  parts[0].visible = false;
  parts[0].material.color = [Number.NaN, 0, 0];
  assert.throws(() => renderer.updateParts(parts), /Invalid instance vector: first/);
});
