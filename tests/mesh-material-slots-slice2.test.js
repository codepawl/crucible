import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createAgentScene } from '../src/agent-scene.js';
import { meshEditSourceOf } from '../src/agent-mesh.js';
import { exportGlb } from '../src/export.js';
import { parseGltf } from '../src/gltf.js';
import { MAX_MATERIAL_SLOTS } from '../src/mesh-operations.js';
import { FOLDED_APPLY_OPERATION_NOTES, FOLDED_APPLY_OPERATION_TYPES } from '../src/apply-operation-notes.js';

globalThis.GPUBufferUsage ??= { STORAGE: 128, COPY_DST: 8 };

const CAMERA = { eye: [0, 1.5, 5], target: [0, 0, 0], up: [0, 1, 0], fov: 45, near: 0.1, far: 100 };

function redBlueRecipe() {
  return {
    format: 'crucible.scene',
    schemaVersion: 1,
    materials: [
      { id: 'red', color: [1, 0, 0] },
      { id: 'blue', color: [0, 0, 1] },
      { id: 'gold', color: [1, 0.8, 0.1] },
    ],
    geometries: [
      { id: 'boxMesh', type: 'mesh', base: { type: 'box', bevel: 0 } },
    ],
    nodes: [
      { id: 'leftBox', geometry: 'boxMesh', material: 'red', translation: [-1.2, 0, 0] },
      { id: 'rightBox', geometry: 'boxMesh', material: 'blue', translation: [1.2, 0, 0] },
    ],
    camera: CAMERA,
    environment: { keyColor: [1, 1, 1], keyIntensity: 2, lightDirection: [0.2, 0.8, 0.6] },
  };
}

function recordingDevice() {
  const written = new Map();
  return {
    written,
    limits: { maxStorageBufferBindingSize: 1 << 30 },
    createBuffer: ({ label }) => ({ label }),
    pushErrorScope() {},
    popErrorScope: async () => null,
    queue: {
      writeBuffer: (buffer, _offset, bytes) => {
        written.set(buffer.label, new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)));
      },
    },
  };
}

function pixelColor(rgba, width, pixelX, pixelY) {
  const offset = (pixelY * width + pixelX) * 4;
  return [rgba[offset], rgba[offset + 1], rgba[offset + 2]];
}

test('joining red and blue objects preserves both materials across raster and glTF round-trip', async () => {
  const scene = createAgentScene(redBlueRecipe());
  scene.apply([{ type: 'join-meshes', node: 'leftBox', nodes: ['rightBox'] }], { expectedRevision: scene.revision });

  const rasterParts = scene.parts.filter(part => part.name === 'leftBox');
  assert.equal(rasterParts.length, 2);
  assert.deepEqual(rasterParts.map(part => Array.from(part.material.color)), [[1, 0, 0], [0, 0, 1]]);
  assert.deepEqual(rasterParts.map(part => part.geometry.indices.length / 3), [12, 12]);

  // glTF round-trip preserves both materials.
  const glb = exportGlb(scene.parts);
  const parsed = await parseGltf(glb);
  assert.equal(parsed.parts.length, 2);
  const parsedColors = parsed.parts.map(part => Array.from(part.material.color).map(channel => Math.round(channel)).join());
  assert.deepEqual(parsedColors.sort(), ['0,0,1', '1,0,0']);
});

test('joining meshes that already carry overlapping slot lists deduplicates and remaps slots cleanly', () => {
  const recipe = {
    format: 'crucible.scene',
    schemaVersion: 1,
    materials: [
      { id: 'red', color: [1, 0, 0] },
      { id: 'blue', color: [0, 0, 1] },
      { id: 'gold', color: [1, 0.8, 0.1] },
    ],
    geometries: [
      { id: 'first', type: 'mesh', base: { type: 'box', bevel: 0 }, slots: ['red', 'blue'], edits: [{ op: 'material_slot', select: { tag: 'top' }, slot: 1 }] },
      { id: 'second', type: 'mesh', base: { type: 'box', bevel: 0 }, slots: ['gold', 'red'], edits: [{ op: 'material_slot', select: { tag: 'top' }, slot: 1 }] },
    ],
    nodes: [
      { id: 'firstNode', geometry: 'first', material: 'red', translation: [-2, 0, 0] },
      { id: 'secondNode', geometry: 'second', material: 'gold', translation: [2, 0, 0] },
    ],
  };
  const scene = createAgentScene(recipe);
  scene.apply([{ type: 'join-meshes', node: 'firstNode', nodes: ['secondNode'] }], { expectedRevision: scene.revision });
  const exported = scene.exportRecipe();
  const mergedGeometry = exported.geometries.find(geometry => geometry.id === exported.nodes[0].geometry);
  assert.deepEqual(mergedGeometry.slots, ['red', 'blue', 'gold']);
  const parts = scene.parts.filter(part => part.name === 'firstNode');
  assert.deepEqual(parts.map(part => part.geometry.indices.length / 3), [12, 2, 10]);
});

test('scene_apply assign-face-material assigns by slot index or material ID and validates boundaries', () => {
  assert.ok(FOLDED_APPLY_OPERATION_TYPES.includes('assign-face-material'));
  assert.match(FOLDED_APPLY_OPERATION_NOTES['assign-face-material'], /slot\? \| material\?/);

  const recipe = redBlueRecipe();
  recipe.nodes.push({ id: 'sharedUser', geometry: 'boxMesh', material: 'red', translation: [0, 3, 0] });
  const scene = createAgentScene(recipe);

  // Assign face 0 of leftBox to "blue" (creates a copy of shared geometry and adds slots ['red', 'blue']).
  scene.apply([{ type: 'assign-face-material', node: 'leftBox', faces: [0], material: 'blue' }], { expectedRevision: scene.revision });
  const leftParts = scene.parts.filter(part => part.name === 'leftBox');
  assert.equal(leftParts.length, 2);
  assert.deepEqual(leftParts.map(part => part.geometry.indices.length / 3), [10, 2]);
  assert.equal(scene.parts.filter(part => part.name === 'sharedUser').length, 1, 'shared geometry on unselected node stays untouched');

  // Assign face 1 to "gold" (adds slot 2) and face 2 back to slot 0 by index.
  scene.apply([{ type: 'assign-face-material', node: 'leftBox', faces: [1], material: 'gold' }], { expectedRevision: scene.revision });
  scene.apply([{ type: 'assign-face-material', node: 'leftBox', faces: [1], slot: 0 }], { expectedRevision: scene.revision });
  assert.deepEqual(scene.parts.filter(part => part.name === 'leftBox').map(part => part.geometry.indices.length / 3), [10, 2]);

  // Validation errors name the bad field and what to pass.
  const bad = (operation, pattern) => assert.throws(() => scene.apply([operation], { expectedRevision: scene.revision }), pattern);
  bad({ type: 'assign-face-material', node: 'missing', faces: [0], material: 'blue' }, /existing node/);
  bad({ type: 'assign-face-material', node: 'leftBox', faces: [], material: 'blue' }, /nonempty array/);
  bad({ type: 'assign-face-material', node: 'leftBox', faces: [99], material: 'blue' }, /whole face numbers from 0 to 5/);
  bad({ type: 'assign-face-material', node: 'leftBox', faces: [0, 0], material: 'blue' }, /each face number once/);
  bad({ type: 'assign-face-material', node: 'leftBox', faces: [0] }, /either slot.*or material/);
  bad({ type: 'assign-face-material', node: 'leftBox', faces: [0], slot: 0, material: 'blue' }, /not both/);
  bad({ type: 'assign-face-material', node: 'leftBox', faces: [0], slot: 9 }, /whole number from 0 to 2/);
  bad({ type: 'assign-face-material', node: 'leftBox', faces: [0], material: 'emerald' }, /ID of a material in materials/);

  // Slot limit of 16 enforced cleanly.
  const manyMaterials = Array.from({ length: MAX_MATERIAL_SLOTS + 1 }, (_, index) => ({ id: `mat${index}`, color: [0.5, 0.5, 0.5] }));
  const fullScene = createAgentScene({
    format: 'crucible.scene',
    schemaVersion: 1,
    materials: manyMaterials,
    geometries: [{ id: 'box', type: 'mesh', base: { type: 'box', bevel: 0 }, slots: manyMaterials.slice(0, MAX_MATERIAL_SLOTS).map(material => material.id) }],
    nodes: [{ id: 'box', geometry: 'box', material: 'mat0' }],
  });
  assert.throws(
    () => fullScene.apply([{ type: 'assign-face-material', node: 'box', faces: [0], material: `mat${MAX_MATERIAL_SLOTS}` }], { expectedRevision: fullScene.revision }),
    /at most 16 slots/,
  );
});

test('slotless recipes remain byte-identical when joined with matching materials', () => {
  const makeSameMaterialRecipe = () => ({
    format: 'crucible.scene',
    schemaVersion: 1,
    materials: [{ id: 'stone', color: [0.5, 0.5, 0.5] }],
    geometries: [
      { id: 'first', type: 'mesh', base: { type: 'box', bevel: 0 } },
      { id: 'second', type: 'mesh', base: { type: 'box', bevel: 0 } },
    ],
    nodes: [
      { id: 'a', geometry: 'first', material: 'stone', translation: [0, 0, 0] },
      { id: 'b', geometry: 'second', material: 'stone', translation: [2, 0, 0] },
    ],
  });
  const firstScene = createAgentScene(makeSameMaterialRecipe());
  firstScene.apply([{ type: 'join-meshes', node: 'a', nodes: ['b'] }], { expectedRevision: firstScene.revision });
  const secondScene = createAgentScene(makeSameMaterialRecipe());
  secondScene.apply([{ type: 'join-meshes', node: 'a', nodes: ['b'] }], { expectedRevision: secondScene.revision });

  assert.equal(firstScene.parts.length, 1);
  assert.equal(firstScene.parts[0].materialSlot, undefined);
  assert.equal(firstScene.parts[0].geometry.materialGroups, undefined);
  assert.equal(firstScene.parts[0].geometry.materialSlots, undefined);
  assert.deepEqual(Array.from(firstScene.parts[0].geometry.positions), Array.from(secondScene.parts[0].geometry.positions));
  assert.deepEqual(Array.from(firstScene.parts[0].geometry.indices), Array.from(secondScene.parts[0].geometry.indices));
});
