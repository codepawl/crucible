import './support/load-agent-scene-modules.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createAgentScene } from '../src/agent-scene.js';

function floorRecipe(extraGeometries = [], extraNodes = []) {
  return {
    format: 'crucible.scene', schemaVersion: 1,
    geometries: [{ id: 'slab', type: 'box' }, ...extraGeometries],
    materials: [{ id: 'stone', color: [0.5, 0.5, 0.5] }],
    nodes: [{ id: 'floor', geometry: 'slab', material: 'stone', scale: [20, 0.2, 20] }, ...extraNodes],
  };
}

function terrainWithHoles(holes) {
  return () => createAgentScene(floorRecipe([{ id: 'hills', type: 'terrain', size: 10, holes }], [{ id: 'land', geometry: 'hills', material: 'stone' }]));
}

test('a terrain hole without a radius or centre names its list position and field', () => {
  assert.throws(terrainWithHoles([{ center: [0, 0], radius: 1 }, { center: [0, 0] }]), /terrain\.holes\[1\]\.radius: got undefined/);
  assert.throws(terrainWithHoles([{ center: [0, 0], radius: -1 }]), /terrain\.holes\[0\]\.radius/);
  assert.throws(terrainWithHoles([{ center: [0], radius: 1 }]), /terrain\.holes\[0\]\.center/);
  assert.throws(terrainWithHoles([null]), /terrain\.holes\[0\]\.center/);
});
